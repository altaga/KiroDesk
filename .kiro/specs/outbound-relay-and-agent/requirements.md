# Requirements — Outbound Relay, Board Agent, and Node Emulator

## Overview

This specification covers the relay transport between the cloud and an edge board: the outbound WebSocket agent (`apps/board-agent/desk_agent.py`, run as `kirodesk-agent.service`), the Cloud Relay routes that accept the agent and proxy operator requests (`apps/cloud/src/index.ts`), the `DeviceRelay` (`apps/cloud/src/relay/DeviceRelay.ts`), and the Docker node emulator (`apps/board-emu`).

Out of scope, owned by `.kiro/specs/board-lifecycle/` (see board-lifecycle): USB setup mode, Pair ID and pairing claim, the cockpit onboarding and removal flows, and the Kiro factory reset route itself. This spec keeps the relay and agent mechanics those flows depend on (R7).

Status tags: requirements without a tag are implemented and checked against the code. **[open]** means the code does not do this yet; each has an open task in `tasks.md`.

Error codes use the standard envelope `{ ok, error: { code, message, field, retryable }, meta }`. For frames sent by the agent, the same envelope is carried in the frame `body`.

Frame protocol: see `design.md`.

## Requirements

### R1. Agent safety toward the local edge API
**User story:** As a board owner, I want the agent to reach only my own edge API on loopback, so the relay cannot be used to attack the board's network.

- R1.1 WHEN the agent loop starts, THE SYSTEM SHALL accept `LOCAL_API_URL` only if its scheme is `http` or `https` and its host is `127.0.0.1`, `localhost` or `::1`. IF it is not, THEN THE SYSTEM SHALL raise an error and open no connection.
- R1.2 IF `CLOUD_RELAY_URL` does not use `ws://` or `wss://`, or `DEVICE_TOKEN` is empty, THEN THE SYSTEM SHALL raise an error before connecting.
- R1.3 WHEN a frame names a path, THE SYSTEM SHALL forward it only if it is `/health` or starts with `/api/`. IF the path has control characters (NUL, CR, LF), starts with `//`, contains `://`, or has a `.` or `..` segment, or is outside the two allowed prefixes, THEN THE SYSTEM SHALL answer with a `403 FORBIDDEN_PROXY_PATH` frame and make no local request.
- R1.4 IF a frame method is not one of `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, THEN THE SYSTEM SHALL answer with a `405 METHOD_NOT_ALLOWED` frame and make no local request.
- R1.5 WHEN forwarding a frame, THE SYSTEM SHALL pass only the request headers `accept`, `content-type` and `x-request-id`. WHERE `KIRODESK_OPERATOR_TOKEN` is configured, THE SYSTEM SHALL set `Authorization: Bearer <token>` itself, replacing any `authorization` value in the frame.
- R1.6 WHEN returning the local response, THE SYSTEM SHALL pass only the response headers `content-type`, `x-request-id` and `cache-control`.
- R1.7 IF the local API request fails (connection error or timeout), THEN THE SYSTEM SHALL answer with a `502 LOCAL_API_UNREACHABLE` frame, marked retryable.
- R1.8 WHEN the agent receives a frame, THE SYSTEM SHALL serve it in its own task, so one long request does not block others. IF a handler raises, THEN THE SYSTEM SHALL log it and keep the connection. IF a received message is not text, is not valid JSON, or is not a JSON object, THEN THE SYSTEM SHALL ignore it.
- R1.9 WHEN the WebSocket closes, THE SYSTEM SHALL cancel the tasks still serving frames for it.
- R1.10 THE SYSTEM SHALL NOT log `DEVICE_TOKEN` or the operator token.

### R2. Agent connection loop
**User story:** As an operator, I want boards behind NAT or a home firewall to stay reachable without any inbound port, and to come back by themselves after a network fault.

- R2.1 WHEN the agent runs with credentials, THE SYSTEM SHALL open an outbound WebSocket to `CLOUD_RELAY_URL` (path `/v1/agent/connect`) with the header `X-Device-Token`, `ping_interval = 20 s`, `ping_timeout = 10 s` and `close_timeout = 3 s`.
- R2.2 WHEN the connection fails, is refused or drops, THE SYSTEM SHALL wait and reconnect with exponential backoff that starts at 1 s, doubles on each failure and stops at 30 s. WHEN a connection is established, THE SYSTEM SHALL reset the backoff to 1 s.
- R2.3 IF the relay refuses the connection with any status other than a `410` carrying the board-removed signal (for example `401`, `403`, `503`), or a network error occurs, THEN THE SYSTEM SHALL keep its pairing and retry. It SHALL NOT reset the board (see R7.3).
- R2.4 WHERE the agent runs under systemd, THE SYSTEM SHALL read its settings from `/etc/kiro-desk/agent.env`, start after `network-online.target`, and restart on any exit after 3 s (`Restart=always`, `RestartSec=3`).
- R2.5 THE SYSTEM SHALL open no listening port while paired. The only listening ports the agent opens are the setup-mode ports used while unpaired (see board-lifecycle).

### R3. Response streaming
**User story:** As an operator, I want live run progress to reach the cockpit as it happens, not after the run ends.

- R3.1 WHEN a frame's `accept` header contains `text/event-stream`, THE SYSTEM SHALL answer with a header frame `{ id, status, headers, stream: true }`, then `{ id, chunk }` frames of at most 32 KiB of text each, then `{ id, end: true }`.
- R3.2 IF the local stream fails after it started, THEN THE SYSTEM SHALL send `{ id, end: true, error: "LOCAL_API_STREAM_FAILED" }`.
- R3.3 WHEN the relay receives a header frame with `stream: true`, THE SYSTEM SHALL return the HTTP response at once with a readable body, `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, and write each `chunk` to it in order.
- R3.4 WHEN the relay receives `end` it SHALL close the body, or abort it if the frame carries `error`.
- R3.5 WHEN a frame is not a streaming request, THE SYSTEM SHALL answer with one frame `{ id, status, headers, body }`.

### R4. Agent admission (Cloud Relay `GET /v1/agent/connect`)
**User story:** As a board owner, I want only my paired boards to be able to hold a relay socket, and a removed board to be told so.

- R4.1 IF the request has no `X-Device-Token` header, THEN THE SYSTEM SHALL return `401 DEVICE_UNAUTHORIZED`.
- R4.2 WHEN a token is presented, THE SYSTEM SHALL look the board up by the SHA-256 hash of the token (only hashes are stored) and compare the hashes in constant time.
- R4.3 IF no board matches AND the hash is not in `revoked_devices`, THEN THE SYSTEM SHALL return `401 DEVICE_UNAUTHORIZED`.
- R4.4 IF the hash is in `revoked_devices` (table from migration `0010_revoked_devices.sql`), THEN THE SYSTEM SHALL return `410 BOARD_REMOVED` with the header `X-KD-Board-Removed: 1`. No other response SHALL carry that status or header.
- R4.5 WHEN the token matches a board, THE SYSTEM SHALL set `devices.last_seen_at` to now and `devices.status` to `online`, then forward the upgrade to the `DeviceRelay` named by the board id.
- R4.6 IF the request is not a WebSocket upgrade, THEN THE `DeviceRelay` SHALL return `426 UPGRADE_REQUIRED`.
- R4.7 THE SYSTEM SHALL admit the agent on the device token alone. It SHALL NOT require the operator token or a user session on this route.

### R5. `DeviceRelay`
**User story:** As an operator, I want each board to have one relay that carries requests to its agent and fails clearly when the board is unreachable.

- R5.1 THE SYSTEM SHALL use one `DeviceRelay` per board (`idFromName(board id)`) and hold the agent socket with the WebSocket Hibernation API, so an idle board keeps no object running.
- R5.2 WHEN a new agent socket connects while others exist, THE SYSTEM SHALL close the older sockets with code `1000` "Replaced by newer agent connection" and reject the requests pending on them. The newest socket SHALL win.
- R5.3 WHEN `POST /proxy` arrives and no agent socket is open, THE SYSTEM SHALL return `503 DEVICE_OFFLINE`, retryable.
- R5.4 IF the `/proxy` payload is not valid JSON, THEN THE SYSTEM SHALL return `400 INVALID_JSON`.
- R5.5 WHEN a request is proxied, THE SYSTEM SHALL send the frame `{ id, method, path, headers, body }` over the newest open socket and match the reply by `id`. It SHALL ignore reply frames with a missing or unknown `id` and non-text messages.
- R5.6 IF the agent sends no reply headers within 90 s (`HEADERS_TIMEOUT_MS`), THEN THE SYSTEM SHALL return `504 DEVICE_TIMEOUT`, retryable.
- R5.7 IF a streamed response is silent for 120 s (`STREAM_IDLE_TIMEOUT_MS`), THEN THE SYSTEM SHALL abort the stream.
- R5.8 WHEN the last open agent socket closes or errors, THE SYSTEM SHALL reject pending requests, and the caller SHALL get `503 DEVICE_OFFLINE`. WHEN a replaced socket closes while a newer one is open, THE SYSTEM SHALL keep the requests pending.
- R5.9 WHEN `GET /status` arrives, THE SYSTEM SHALL return `{ connected }`, true when at least one agent socket is in the open state.
- R5.10 WHEN `POST /disconnect` arrives, THE SYSTEM SHALL close every agent socket with code `4410` and reason "Board removed", and reject pending requests.
- R5.11 IF any other relay path is requested, THEN THE SYSTEM SHALL return `404 NOT_FOUND`.
- R5.12 THE SYSTEM SHALL keep the relay endpoints (`/connect`, `/proxy`, `/status`, `/disconnect`) reachable only from the Cloud Relay through the Relay binding, never from a public route.

### R6. Operator proxy route (Cloud Relay `/v1/devices/:id/proxy/*`)
**User story:** As an operator, I want the cockpit to reach my board through the relay, and nobody else to.

- R6.1 WHEN a proxy request arrives, THE SYSTEM SHALL authenticate the BFF with the operator bearer token (`401` on a missing or wrong token, before the body is read), then resolve the user from the session (`401 UNAUTHORIZED` when there is none), then check board access.
- R6.2 IF the user may not use the board (not an owner, not an assigned member, or no such board), THEN THE SYSTEM SHALL return `404 DEVICE_NOT_FOUND`.
- R6.3 WHEN forwarding, THE SYSTEM SHALL send the relay only the headers `x-request-id`, `content-type` and `accept`, the method, the sub-path with its query string (default `/health`) and the body text (empty for `GET` and `HEAD`). It SHALL NOT forward cookies, authorization or session headers.
- R6.4 WHEN the relay answers, THE SYSTEM SHALL return its status and body with the CORS headers added.
- R6.5 WHEN emitting CORS headers, THE SYSTEM SHALL allow only exact origins listed in `ALLOWED_ORIGINS`, always send `Vary: Origin`, never emit `*`, and send `Access-Control-Allow-Credentials` only for an allowed origin.
- R6.6 THE SYSTEM SHALL NOT expose an unscoped device list route (see security-hardening R4.4).

### R7. Reset and unpair mechanics
**User story:** As an owner who removed a board in KiroDesk, I want that board to sign out of Kiro and forget its pairing, and I never want a network fault to wipe a working board.

The removal and onboarding flows themselves are described in board-lifecycle. This section covers only what the relay and the agent do.

- R7.1 WHEN an owner removes a board, THE SYSTEM SHALL record the SHA-256 of the board's token in `revoked_devices` with `device_id` and `revoked_at`, delete the board's `devices` row, and call the relay `/disconnect`. IF `/disconnect` fails, THEN the removal SHALL still stand, and the board SHALL learn of it on its next connection (R4.4).
- R7.2 WHEN the relay closes the agent socket with code `4410`, THE SYSTEM SHALL treat it as an ordinary disconnect: the agent reconnects by R2.2 and learns `BOARD_REMOVED` from the `410` answer. The agent SHALL NOT reset on the close code.
- R7.3 THE SYSTEM SHALL reset the board in exactly two cases: (a) a relayed `POST /api/kiro/auth/factory-reset` (query string ignored) was answered with status `200` as a single non-streamed reply, or (b) the relay refused a connection with `410` AND the response has `X-KD-Board-Removed: 1` or a body whose `error.code` is `BOARD_REMOVED`. IF the status is `401`, `403` or `503`, a network error occurs, a `410` has no signal, or a `401` carries only the code, THEN THE SYSTEM SHALL NOT reset.
- R7.4 WHEN case (a) occurs, THE SYSTEM SHALL send the reply first, then close the socket about 1 s later. WHEN the connection then ends, whether cleanly or with an error because the relay dropped the socket without answering the close, THE SYSTEM SHALL unpair and return from the loop without reconnecting.
- R7.5 WHEN case (b) occurs, THE SYSTEM SHALL call the local `POST /api/kiro/auth/factory-reset` with body `{"confirm":"RESET"}` and the operator token, on the validated loopback URL. IF that returns `200`, THEN THE SYSTEM SHALL unpair and return. IF it fails or returns another status, THEN THE SYSTEM SHALL keep its pairing, wait by R2.2 and try again on the next connection.
- R7.6 WHEN unpairing, THE SYSTEM SHALL remove `DEVICE_TOKEN` and `CLOUD_RELAY_URL` from the env file (keeping other keys, setting mode `0600`) and from the process environment. WHEN the loop returns, THE SYSTEM SHALL go back to setup mode in the same process, without a service restart (see board-lifecycle for setup mode).

### R8. Connection liveness **[open]**
**User story:** As an operator, I want the "online" pill and my requests to reflect whether the board is really reachable, not whether an old socket is still open.

Today the relay trusts the socket state. A board that loses its network can keep an open-looking socket until the runtime notices, and during that time `/status` reports `connected` and each proxied request waits the full 90 s (R5.6).

The UI "online" flag comes from `POST /v1/boards/list`, which asks the relay `/status` for every board (`isConnected`). `devices.status` is set to `online` on connect (R4.5), is never set back, and `list` does not read it.

- R8.1 **[open]** WHEN the relay has seen no frame or ping response from an agent socket for longer than a liveness window, THE SYSTEM SHALL treat the socket as dead, report `connected = false` on `/status`, and close it. The window and the signal (last frame, protocol ping reply, or an application heartbeat) are an open design decision.
- R8.2 **[open]** IF the agent socket is dead by R8.1, THEN `POST /proxy` SHALL return `503 DEVICE_OFFLINE` at once instead of waiting 90 s, and pending requests SHALL be rejected when the socket is declared dead.
- R8.3 **[open]** WHEN the liveness state changes, THE SYSTEM SHALL keep `devices.last_seen_at` current and SHALL either update `devices.status` to match or stop writing it, so that no column claims `online` for a board that is not connected.
- R8.4 **[open]** THE SYSTEM SHALL derive the cockpit "online" flag only from the liveness-aware `/status`.
- R8.5 **[open]** WHEN the agent opens a connection, THE SYSTEM SHALL NOT drop a healthy socket because of a quiet period alone: the window SHALL be longer than the agent's 20 s ping interval plus its 10 s ping timeout.

### R9. Revoked token retention **[open]**
- R9.1 **[open]** THE SYSTEM SHALL define how long a `revoked_devices` row is kept, and delete rows older than that. Today rows never expire. The retention period is an open decision: a longer period tells a board that was offline for a long time that it was removed, while a shorter one makes a late board see a plain `401` and keep its pairing.
- R9.2 **[open]** WHEN a revoked row has expired and its board connects, THE SYSTEM SHALL answer `401 DEVICE_UNAUTHORIZED`, and the agent SHALL keep retrying without a reset (R2.3).

### R10. Node emulator (`apps/board-emu`)
**User story:** As a developer, I want a Docker `x86_64` node that runs the edge API and the agent, so the relay can be verified without hardware.

- R10.1 WHEN the emulator starts, THE SYSTEM SHALL run `apps/api` with `KIRO_ENGINE_MODE` defaulting to `local` on port `8000` inside the container.
- R10.2 THE SYSTEM SHALL publish the API only on `127.0.0.1:8000` of the host and SHALL ship no default operator token. IF `KIRODESK_OPERATOR_TOKEN` is not set, THEN Docker Compose SHALL refuse to start the service.
- R10.3 WHEN both `CLOUD_RELAY_URL` and `DEVICE_TOKEN` are set, THE SYSTEM SHALL start `desk_agent.py` with `LOCAL_API_URL=http://127.0.0.1:8000`. IF either is empty, THEN THE SYSTEM SHALL start no agent, so the emulator never enters setup mode.
- R10.4 WHEN the container receives `INT` or `TERM`, THE SYSTEM SHALL stop the agent (if running) and the API.
- R10.5 THE SYSTEM SHALL NOT include `kiro-cli` or Ollama in the emulator image.

### R11. Test coverage **[open]**
- R11.1 **[open]** THE SYSTEM SHALL have automated Cloud Relay tests (Vitest with a local relay emulator) for `GET /v1/agent/connect`: `401` without a token, `401` with an unknown token, `410` with the header for a revoked token, and `101` for a valid token.
- R11.2 **[open]** THE SYSTEM SHALL have a Cloud Relay test for relay `/disconnect` (close code `4410`, pending requests rejected), for `/status`, and for the `503`, `504` and replaced-socket paths of `/proxy`.
- R11.3 **[open]** THE SYSTEM SHALL have a Cloud Relay test of a streamed proxy response (header, chunk, end, and the idle abort).
- R11.4 **[open]** THE SYSTEM SHALL have agent tests for the backoff sequence (1, 2, 4, 8, 16, 30, 30 s and the reset to 1 s), the ping settings, streaming frames (R3.1, R3.2), header filtering (R1.5, R1.6), concurrent serving (R1.8), and the `405` method guard (R1.4).

## Open questions

- Q1. File explorer chunks (128 KB of data, about 175 KB as base64 in a JSON body, `workspace-files-and-preview` R4) and app preview screenshots (one JPEG, quality 72, in one reply) cross the relay as single frames, and the agent reads each local response whole (`handle_proxy_frame`). What frame or message size limit applies on the Cloud Relay and on `DeviceRelay`, and should this spec carry a frame-size requirement (a maximum body size for the agent, the relay and the BFF, and the error code when it is exceeded)? Task 23.
- Q2. Which liveness signal and window should R8 use: an agent application heartbeat, the protocol ping reply, or a runtime auto-response timestamp? (R8.1, task 18)
- Q3. How long should `revoked_devices` rows be kept? Owned by `board-lifecycle` task 17 (R9.1, task 20 here).
- Q4. Should the relay reject `HEAD`, or the agent allow it? (R1.4, R6.3, task 21)

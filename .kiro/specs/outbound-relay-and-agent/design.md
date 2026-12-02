# Design — Outbound Relay, Board Agent, and Node Emulator

Scope: relay transport and the agent connection loop. Board onboarding (USB setup mode, Pair ID) and board removal flows are in board-lifecycle (`.kiro/specs/board-lifecycle/`). This design keeps the mechanics those flows depend on.

## Architecture

```mermaid
flowchart LR
  B[Browser] --> BFF[Next BFF /api/desk/*]
  BFF -->|operator bearer + X-KD-Session| W[Cloud Relay index.ts]
  W -->|stub.fetch /proxy| DO[DeviceRelay DO, one per board]
  A[Agent desk_agent.py] -->|outbound WebSocket, X-Device-Token| W
  W -->|/connect upgrade| DO
  DO <-->|JSON frames| A
  A -->|loopback HTTP + operator token| API[Edge API :8000]
```

No inbound port is opened on the board while it is paired.

## Frame protocol

JSON text frames over the agent WebSocket. Frames are matched by `id` (the request id, or the Cloud Relay request id).

```json
// Relay -> Agent
{ "id": "req-id", "method": "GET", "path": "/api/edge/metrics?x=1",
  "headers": { "content-type": "application/json", "accept": "...", "x-request-id": "..." },
  "body": "" }

// Agent -> Relay, single response
{ "id": "req-id", "status": 200, "headers": { "content-type": "application/json" }, "body": "..." }

// Agent -> Relay, streamed response (accept contains text/event-stream)
{ "id": "req-id", "status": 200, "headers": { "content-type": "text/event-stream" }, "stream": true }
{ "id": "req-id", "chunk": "data: ...\n\n" }        // 0..n, at most 32 KiB each
{ "id": "req-id", "end": true }                      // or { "end": true, "error": "LOCAL_API_STREAM_FAILED" }
```

Notes from the code:
- If the local stream fails before the header frame, the agent sends only `{ id, end: true, error }`. The relay has no stream writer yet and resolves it as a reply without a status, so the caller gets `502` with an empty body.
- The relay copies only `content-type` and `x-request-id` from the reply headers. The agent also forwards `cache-control`, which the relay ignores (streams get fixed `no-cache, no-transform`).
- `HEAD` is passed by the Cloud Relay but is not in the agent's allowed methods, so it is answered `405`.

## Agent (`apps/board-agent/desk_agent.py`)

### Request handling (R1, R3)
- `validate_local_api_url` accepts `http` or `https` on `127.0.0.1`, `localhost`, `::1` only. `run_agent_loop` also checks the relay scheme (`ws` or `wss`) and a non-empty token.
- `_prepare_request` (shared by both paths): method allow-list (`405`), `validate_proxy_path` (`403 FORBIDDEN_PROXY_PATH`: control characters, `//`, `://`, `.` or `..` segments, anything outside `/health` and `/api/*`, normalised with `posixpath`), request header allow-list (`accept`, `content-type`, `x-request-id`), then `Authorization: Bearer <operator token>` set by the agent.
- `handle_proxy_frame`: one `httpx` call, response filtered by `_safe_response_headers`. `httpx.HTTPError` becomes `502 LOCAL_API_UNREACHABLE`.
- `stream_proxy_frame`: `client.stream`, header frame, text chunks of 32 KiB, end frame. `httpx.HTTPError` becomes an `end` frame with `error`.
- `wants_stream` is true when the `accept` header contains `text/event-stream`.
- The shared `httpx.AsyncClient` uses a 90 s timeout with no read timeout, so long runs and streams are not cut by the agent.

### Connection loop (R2, R7)
`run_agent_loop` wraps `websockets.connect(relay_url, additional_headers={"X-Device-Token": ...}, ping_interval=20, ping_timeout=10, close_timeout=3)` in a `while True`.

| Event | Action |
|---|---|
| Connected | `backoff = 1.0`; each text frame that parses to an object runs in its own task via `_serve_frame`; a per-connection send lock serialises writes; leftover tasks are cancelled when the socket ends |
| `InvalidStatus` and `is_board_removed` | Call `reset_local_kiro`. OK: `unpair`, return. Failed: log, sleep `backoff`, double (cap 30 s), try again; pairing kept |
| `InvalidStatus`, anything else | Log the status, sleep, double (cap 30 s). No reset |
| Other exception | If `reset_done`: `unpair`, return. Otherwise log the exception type, sleep, double (cap 30 s) |
| Socket ends normally | If `reset_done`: `unpair`, return. Otherwise loop (reconnect) |
| `CancelledError` | Re-raised |

`is_board_removed(exc)` requires status `410` and then either header `X-KD-Board-Removed: 1` or a JSON body with `error.code == "BOARD_REMOVED"`.

`_serve_frame` replies first, then calls `on_reset` only when the reply is a non-streamed `200` for `POST` on `/api/kiro/auth/factory-reset` (`is_factory_reset` ignores the query string). `on_reset` sets `reset_done` and schedules `ws.close()` after 1 s so the reply reaches the relay. The relay does not always answer the close, which makes the socket end with `ConnectionClosedError`; the loop therefore checks `reset_done` in both the clean and the exception exits. This was a real bug found on a board and is covered by `test_reset_unpairs_even_when_the_relay_drops_the_socket`.

`unpair(env_file)` calls `remove_env_values` (drops `DEVICE_TOKEN` and `CLOUD_RELAY_URL`, keeps the other lines, writes mode `0600`) and removes both keys from `os.environ`.

`main()` loops: if credentials are missing it runs `setup_and_wait` (setup mode, see board-lifecycle), then `asyncio.run(run_agent_loop(...))`. Because `run_agent_loop` returns only after an unpair, the process goes back to setup mode without a service restart.

### systemd unit (`kirodesk-agent.service`)
`After=network-online.target`, `Wants=network-online.target`, `EnvironmentFile=/etc/kiro-desk/agent.env`, `ExecStart` runs `desk_agent.py` from the project virtualenv, `Restart=always`, `RestartSec=3`, `WantedBy=multi-user.target`. The env file holds `CLOUD_RELAY_URL`, `DEVICE_TOKEN` and the operator token; values are never logged.

## Cloud Relay (`apps/cloud/src/index.ts`)

### `GET /v1/agent/connect` (R4)
Handled before `requireOperator`, because the agent has no operator token.

1. No `X-Device-Token`: `401 DEVICE_UNAUTHORIZED`.
2. `sha256Hex(token)`, then `SELECT id, token_hash FROM devices WHERE token_hash = ?` and a constant-time compare.
3. No match: look in `revoked_devices` by hash. Found: `410 BOARD_REMOVED` with header `X-KD-Board-Removed: 1`. Not found: `401 DEVICE_UNAUTHORIZED`.
4. Match: `UPDATE devices SET status = 'online', last_seen_at = datetime('now')`, then `stub.fetch(Request(.../connect))` on the relay named by the board id. The relay answers `426` when the request is not an upgrade.

Newly created boards hold a placeholder hash that matches no real token until pairing is claimed (see board-lifecycle).

### `/v1/devices/:id/proxy/*` (R6)
Order: `requireOperator` (bearer, constant time) then `resolveActor` (`X-KD-Session`) then `canUseBoard`. No actor: `401`. Not allowed or unknown board: `404 DEVICE_NOT_FOUND`. Then the body is read, a frame payload is built with `x-request-id`, `content-type` and `accept` only, and posted to the relay `/proxy`. CORS headers are merged into the relay response. The `GET /v1/devices` list route no longer exists.

### CORS (`http.ts`)
`parseAllowedOrigins` drops `*`; `corsHeaders` always sets `Vary: Origin` and adds the allow headers and `Allow-Credentials: true` only when the request `Origin` is in the list.

## `DeviceRelay` (`apps/cloud/src/relay/DeviceRelay.ts`)

| Endpoint | Behaviour |
|---|---|
| `/connect` | Needs `Upgrade: websocket` (else `426`). Closes older sockets (`1000`, "Replaced by newer agent connection") and rejects pending requests, then `acceptWebSocket(server)`; returns `101` |
| `GET /status` | `{ connected: agentSocket() !== null }`, where `agentSocket()` is the newest socket in `OPEN` state |
| `POST /proxy` | See below |
| `POST /disconnect` | Close every socket with `4410` "Board removed", reject all pending requests, return `{ disconnected: true }` |
| other | `404 NOT_FOUND` |

`/proxy`: no open socket gives `503 DEVICE_OFFLINE`; bad JSON gives `400 INVALID_JSON`. A `pending` map entry is created with a 90 s timer (`HEADERS_TIMEOUT_MS`) and the frame is sent. A single reply resolves the entry. A `stream: true` header frame creates a `TransformStream`, returns the readable immediately and re-arms the timer at 120 s (`STREAM_IDLE_TIMEOUT_MS`) on each chunk. `end` closes the writer, or aborts it when `error` is set. Timer expiry rejects with `DEVICE_TIMEOUT` (`504`) or aborts the stream. Any other rejection (socket closed, replaced, board removed) gives `503 DEVICE_OFFLINE`. All error responses are retryable.

Hibernation: the object uses `ctx.acceptWebSocket`, `webSocketMessage`, `webSocketClose` and `webSocketError`, and finds the socket again with `ctx.getWebSockets()` after a wake. `pending` is in memory; entries exist only while a request is in flight, and the armed timer keeps the object awake until it finishes. `onAgentGone` rejects pending requests only when no other open socket remains, so a replaced socket closing does not fail requests of the new one.

### Liveness gap (R8)
`/status` and `proxy` trust `readyState === OPEN`. A board that loses its network, without a TCP close, leaves a half-open socket until the runtime's own checks fail. During that window the board counts as online and each proxied request waits 90 s.

Online state today:
- The cockpit "online" pill comes from `boards.ts` `list`, which calls the relay `/status` per board and does not select `devices.status`.
- `devices.status` and `last_seen_at` are written once, at connect (R4.5). `status` is never set back to `offline`.

Proposed direction (decision open, task 18):
- Record the time of the last frame from the agent socket in the relay, using relay storage or the socket attachment (`serializeAttachment`) so it survives hibernation.
- Have the agent send a small application heartbeat on a fixed interval (for example 15 s), because protocol pings are answered by the runtime and do not wake or inform the object. A runtime auto-response (`setWebSocketAutoResponse`) with its last-response timestamp is the alternative that costs no wake-ups; its availability must be checked first.
- `/status` and `/proxy` call `isAlive()`: open socket and last signal newer than the window. The window must exceed the heartbeat interval with margin (R8.5). A dead socket is closed and its pending requests rejected, so callers see `503 DEVICE_OFFLINE` at once.
- Either update `devices.status` and `last_seen_at` from the same signal, or stop writing `status` and keep only `last_seen_at`.

### Revoked token retention (R9)
`revoked_devices (token_hash PRIMARY KEY, device_id, revoked_at)` is filled when an owner removes a board (`boards.ts` `remove`, in a Cloud DB batch with the device delete) and read on agent connect. Rows are never deleted. Options for task 20: a fixed retention (for example 90 days) removed by a scheduled Cloud Relay cron or opportunistically on connect; or keep forever (small rows, one per removed board). The trade-off is in R9.1.

## Docker emulator (`apps/board-emu`)
- `Dockerfile`: `python:3.12-slim`, installs the API and agent requirements, copies `.kiro`, `apps/api/app`, `apps/board-agent` and the entrypoint; sets `KIRO_ENGINE_MODE=local`. No `kiro-cli` or Ollama.
- `docker-compose.yml`: publishes `127.0.0.1:8000:8000`; `KIRODESK_OPERATOR_TOKEN` is required (`:?` fails the start when unset); `LOCAL_API_URL=http://127.0.0.1:8000`; `CLOUD_RELAY_URL` and `DEVICE_TOKEN` default to empty.
- `entrypoint.sh`: starts uvicorn on `0.0.0.0:8000` in the container; starts `desk_agent.py` only when both relay variables are set; traps `INT` and `TERM` to stop both; waits on the API process.

## Requirement coverage

| Requirement | Component / flow | Test today |
|---|---|---|
| R1.1, R1.2 | `validate_local_api_url`, `run_agent_loop` start checks | `test_board_agent.py` (URL only) |
| R1.3 | `validate_proxy_path`, `_prepare_request` | `test_board_agent.py` |
| R1.4 | `_prepare_request` method check | none |
| R1.5, R1.6 | `_prepare_request`, `_safe_response_headers` | `test_board_agent.py` (authorization replaced) |
| R1.7 | `handle_proxy_frame` | none |
| R1.8, R1.9 | `run_agent_loop` task set, `_serve_frame` | none |
| R1.10 | log calls in `desk_agent.py` (code review only) | none |
| R2.1 | `websockets.connect` arguments | `test_board_reset.py` (only `close_timeout`) |
| R2.2, R2.3 | backoff in `run_agent_loop` | `test_board_reset.py` (retries; delays not asserted) |
| R2.4, R2.5 | `kirodesk-agent.service`, agent design | none |
| R3.1, R3.2 | `stream_proxy_frame`, `wants_stream` | none |
| R3.3, R3.4, R3.5 | `DeviceRelay.handleAgentFrame`, `handleProxy` | none |
| R4.1 to R4.5, R4.7 | `index.ts` `handleAgentConnect` | none |
| R4.6 | `DeviceRelay.handleAgentConnect` | none |
| R5.1, R5.2 | `DeviceRelay` hibernation, `/connect` | none |
| R5.3 to R5.8 | `DeviceRelay.handleProxy`, `armTimer`, `onAgentGone` | none |
| R5.9, R5.10, R5.11 | `DeviceRelay.fetch` | none |
| R5.12 | Relay binding (`wrangler.toml`); no route maps to relay paths | none |
| R6.1 to R6.4 | `index.ts` `handleDeviceProxy` | none |
| R6.5 | `http.ts` `corsHeaders` | none |
| R6.6 | route table in `index.ts` | none |
| R7.1 | `boards.ts` `remove`, `DeviceRelay /disconnect`, `revoked_devices` | none |
| R7.2 | `run_agent_loop` generic exception path | none |
| R7.3 | `is_board_removed`, `is_factory_reset`, `_serve_frame` | `test_board_reset.py` |
| R7.4 | `on_reset`, `reset_done` checks | `test_board_reset.py` (including dropped socket) |
| R7.5 | `reset_local_kiro`, `InvalidStatus` branch | `test_board_reset.py` |
| R7.6 | `unpair`, `remove_env_values`, `main` | `test_board_reset.py` (unpair; `main` not tested) |
| R8.1 to R8.5 | Liveness gap section (planned) | none |
| R9.1, R9.2 | Revoked token retention (planned) | none |
| R10.1 to R10.5 | `Dockerfile`, `docker-compose.yml`, `entrypoint.sh` | none |
| R11.1 to R11.4 | Test plan (planned) | n/a |

## Not in scope here
Setup mode (`SetupServer`, `BoardPairing`, `/v1/pair/*`, `/v1/pairing/claim`), the cockpit onboarding wizard and the board removal UI, and the `factory-reset` edge route (see board-lifecycle and the board-kiro-signin spec).

# Board lifecycle: design

## States

```mermaid
stateDiagram-v2
  [*] --> Unpaired: agent starts without DEVICE_TOKEN / CLOUD_RELAY_URL
  Unpaired --> Announced: POST /v1/pair/start (every 5 s while idle or expired)
  Announced --> Claimed: owner confirms Pair ID (boards/claim), name applied
  Claimed --> Paired: board polls, receives its device token once
  Paired --> Online: agent dials the relay
  Online --> Offline: socket drops
  Offline --> Online: agent reconnects
  Online --> Unpaired: remove (board answers factory-reset)
  Offline --> Removed: remove with force=true
  Removed --> Unpaired: board connects, gets 410 BOARD_REMOVED, resets
```

Kiro sign-in (`board-kiro-login`) happens between Online and removal and does not change these states.

## Components

| Component | Where | Role in the lifecycle |
|---|---|---|
| `SetupServer`, `BoardPairing` | `desk_agent.py` | Serve `/setup` on the USB link and loopback, announce, poll, save credentials |
| `board_model`, `board_tag`, `_setup_hostname` | `desk_agent.py` | Label `<model> · <tag>` shown while unpaired |
| `pair_main`, `claim_pairing` | `desk_agent.py` | Command fallback `--pair KD-XXXX-XXXX` |
| `run_agent_loop`, `_serve_frame` | `desk_agent.py` | Relay connection, backoff, reset on `BOARD_REMOVED` and on a 200 factory-reset frame |
| `is_board_removed`, `is_factory_reset`, `reset_local_kiro`, `unpair`, `remove_env_values` | `desk_agent.py` | Removal on the board |
| `handlePairStart`, `handlePairPoll` | `apps/cloud/src/boards.ts` | Public, called by the board. Pair request with a poll token, rate limited |
| `claimRequest`, `nearby`, `create`, `regenerate`, `remove` | `boards.ts` | Owner routes |
| `handlePairingClaim` | `boards.ts` | Public claim of a `KD-XXXX-XXXX` code (fallback) |
| `handleAgentConnect` | `apps/cloud/src/index.ts` | Device token check, `BOARD_REMOVED` for revoked tokens |
| `DeviceRelay` | `apps/cloud/src/relay/DeviceRelay.ts` | One relay instance per board: `/connect`, `/status`, `/proxy`, `/disconnect` |
| Cloud DB `pair_requests`, `pairing_codes`, `devices`, `revoked_devices` | migrations 0008, 0009, 0010 and earlier | Pair requests with `net_key`, fallback codes, boards, removed-token record |
| `DELETE /api/boards/[id]` and `resetBoard` | `apps/web/src/app/api/boards/[id]/route.ts`, `lib/bff.ts` | Reset first, then Cloud Relay remove; offline handling |
| `GET /api/boards/nearby`, `POST /api/boards/claim` | `apps/web/src/app/api/boards` | BFF for discovery and confirmation (owner session) |
| `BoardWizard`, `localBoard.ts` | `features/boards` | Discover, Name, Pair ID, Pair (command), Connect Kiro, Ready |
| `removeBoard.ts`, `BoardsPanel`, `Inspector` | `features/boards`, `features/desk` | Remove dialogs and the two entry points |
| `kiro_factory_reset` | `apps/api/app/kiro/kiro_login.py` | Sign out, verify, delete `~/.kiro/identities` |

## Onboarding: USB and network announce

The board needs no input. It announces itself; the owner finds it by network, by USB, or both, names it and confirms the Pair ID.

```mermaid
sequenceDiagram
  actor Owner
  participant UI as Wizard (BoardWizard)
  participant BFF as BFF /api/boards/*
  participant W as Cloud Relay (boards.ts)
  participant A as Board agent (SetupServer)
  Note over A: no DEVICE_TOKEN: setup mode<br/>/setup on 192.168.55.1 and 127.0.0.1 only
  loop every 5 s while idle or expired
    A->>W: POST /v1/pair/start {name: label, hostname: label, arch}
    W-->>A: 201 {code, poll_token, expires_in: 600}
    Note over W: stores poll_hash, net_key (hash of public IP or IPv6 /64)
  end
  A->>W: POST /v1/pair/poll {poll_token} every 2 s (pending)
  Owner->>UI: open Add board (Discover)
  loop every 5 s
    UI->>BFF: GET /api/boards/nearby
    BFF->>W: boards/nearby {client_ip} (owner session)
    W-->>UI: unclaimed requests of the same network
    UI->>A: GET /setup (browser, USB targets, CORS allow-listed)
  end
  Owner->>UI: pick board, name it (suggested model, tag removed)
  alt only reachable on USB
    UI->>A: POST /setup {name}
    A-->>UI: current code
  else announced to KiroDesk
    Note over UI: uses the code from nearby
  end
  Owner->>UI: Confirm Pair ID
  UI->>BFF: POST /api/boards/claim {code, name}
  BFF->>W: boards/claim (owner session)
  Note over W: one batch: mark request claimed, insert device (placeholder token hash)
  W-->>UI: 201 {board}
  A->>W: poll
  W-->>A: {paired, device_id, device_token} once, request deleted
  Note over A: write CLOUD_RELAY_URL + DEVICE_TOKEN (0600), stop /setup after 4 s
  A->>W: GET /v1/agent/connect (X-Device-Token)
  W-->>A: 101, DeviceRelay holds the socket
  UI->>BFF: GET /api/boards every 2.5 s, sees online
  UI->>UI: after 1.2 s: Connect Kiro (board-kiro-login)
```

Decisions:

- The label is `<model> · <tag>`. The tag (4 hex of SHA-256 of a seeded machine id) tells identical boards apart and survives resets, so a re-announced board looks the same. The hostname never leaves the board while unpaired.
- Network discovery uses a key, not an IP: SHA-256 of the IPv4 address or the IPv6 /64. The Cloud Relay stores the key only.
- `POST /setup` reads its body before any rejection because closing a socket with unread data resets the connection, and the browser would see a network error instead of 403, 404 or 409.
- The device token leaves the Cloud Relay once, in the poll answer. The Cloud Relay keeps only its SHA-256.

## Remote command fallback

For a board that is not on the owner's network or USB cable.

```mermaid
sequenceDiagram
  actor Owner
  participant UI as Wizard (manual mode)
  participant BFF as BFF
  participant W as Cloud Relay
  participant A as Board (shell)
  Owner->>UI: "Pair it with a command", enter name
  UI->>BFF: POST /api/boards {name}
  BFF->>W: boards/create (owner session)
  W-->>UI: board + code KD-XXXX-XXXX (15 min, single use)
  UI-->>Owner: shows code and the command
  Owner->>A: desk_agent.py --pair KD-XXXX-XXXX --cloud-url ... --name ... --env-file ...
  Note over A: validates code format and https URL before any network call
  A->>W: POST /v1/pairing/claim {code, arch, name}
  Note over W: 10 failures / 15 min per IP, atomic consume, store SHA-256 of token
  W-->>A: 201 {device_id, device_token}
  A->>A: write env file (0600), print board id, never the token
  Owner->>A: restart kirodesk-agent
  A->>W: connect, online
  UI->>UI: sees online, continues to Connect Kiro
```

If the code expires, "New code" calls `POST /api/boards/{id}/code`, which deletes the unclaimed code and issues a new one.

## Removal: online

The board is reset before KiroDesk forgets it. If the reset fails, nothing is deleted, so a board is never left signed in to Kiro without KiroDesk knowing.

```mermaid
sequenceDiagram
  actor Owner
  participant UI as removeBoard.ts
  participant BFF as DELETE /api/boards/{id}
  participant W as Cloud Relay (relay proxy)
  participant R as DeviceRelay
  participant A as Board agent
  participant E as Edge API (kiro_login.py)
  Owner->>UI: Remove completely, confirm
  UI->>BFF: DELETE (owner session)
  BFF->>W: POST /v1/devices/{id}/proxy/api/kiro/auth/factory-reset {"confirm":"RESET"} (15 s timeout)
  W->>W: canUseBoard(actor, id)
  W->>R: /proxy
  R->>A: frame
  A->>E: POST factory-reset (loopback, operator token)
  E->>E: cancel login, kiro-cli logout, re-check whoami, delete ~/.kiro/identities
  E-->>A: 200 {kiro_signed_out, identities_removed, api_key_configured}
  A-->>R: reply frame
  R-->>BFF: 200
  Note over A: after the reply: close socket (1 s), unpair, back to setup mode
  BFF->>W: POST /v1/boards/remove {device_id}
  Note over W: batch: revoked_devices, pairing_codes, usage_ledger, board_members, devices
  W->>R: /disconnect (close 4410)
  W-->>BFF: {removed: true}
  BFF-->>UI: {removed, reset: true, api_key_configured}
  UI-->>Owner: warn if KIRO_API_KEY is set on the board
```

Failure branches:

| Reset outcome | BFF result | Deleted in KiroDesk |
|---|---|---|
| 200 | proceeds to Cloud Relay remove | yes |
| Edge answers 502 `KIRO_RESET_FAILED` (still signed in) | 502 `BOARD_RESET_FAILED` | nothing |
| 404 without `DEVICE_NOT_FOUND` (older edge API) | 502 `BOARD_RESET_FAILED`, "older version" message | nothing |
| 404 `DEVICE_NOT_FOUND` | 404 `NOT_FOUND` | nothing |
| Operator token missing or URL invalid | 502 `BOARD_RESET_FAILED` | nothing |
| Offline cases (below) | 409 `BOARD_OFFLINE`, or proceeds with `force=true` | none, or yes with `force` |

## Removal: offline

```mermaid
sequenceDiagram
  actor Owner
  participant UI as removeBoard.ts
  participant BFF as DELETE /api/boards/{id}
  participant W as Cloud Relay
  participant A as Board agent
  participant E as Edge API
  Owner->>UI: Remove completely, confirm
  UI->>BFF: DELETE
  BFF->>W: factory-reset via relay
  W-->>BFF: timeout, DEVICE_OFFLINE, DEVICE_TIMEOUT, 503 or 504
  BFF-->>UI: 409 BOARD_OFFLINE
  UI-->>Owner: "Remove anyway?" (resets itself on next connection)
  Owner->>UI: yes
  UI->>BFF: DELETE ?force=true
  BFF->>W: factory-reset via relay (tried again first)
  W-->>BFF: offline again
  BFF->>W: POST /v1/boards/remove
  Note over W: token hash goes to revoked_devices, device deleted
  W-->>UI: removed, reset: false
  Note over A: later, the board connects
  A->>W: GET /v1/agent/connect (old token)
  W-->>A: 410 BOARD_REMOVED + X-KD-Board-Removed: 1
  A->>E: POST factory-reset (loopback)
  alt 200
    A->>A: unpair, setup mode, announce again
  else sign-out failed
    A->>A: keep pairing, back off 1 s to 30 s, retry
  end
```

Only the 410 answer resets a board. A 401, a closed socket or any fault leaves the pairing alone (`is_board_removed` checks the status and then the header or the body code).

A board that never reconnects keeps its Kiro sign-in on its disk. KiroDesk cannot reach it. The owner must revoke the session in IAM Identity Center (open, R12.3).

## Error codes

| Code | Status | Where |
|---|---|---|
| `RATE_LIMITED` | 429 | `pair/start`, `pairing/claim` |
| `PAIRING_UNKNOWN`, `PAIRING_EXPIRED` | 404, 410 | `pair/poll` |
| `PAIRING_INVALID` | 404 | `boards/claim`, `pairing/claim` |
| `BOARD_LIMIT` | 409 | `boards/create`, `boards/claim` (50 boards) |
| `BOARD_OFFLINE` | 409 | `DELETE /api/boards/{id}` without `force` |
| `BOARD_RESET_FAILED` | 502 | `DELETE /api/boards/{id}` |
| `BOARD_REMOVE_FAILED` | 502 | Cloud Relay remove returned neither 200 nor 404 |
| `BOARD_REMOVED` | 410 | `agent/connect` for a revoked token |
| `KIRO_RESET_FAILED` | 502 | Edge factory reset, still signed in |

## Requirement coverage

| Requirement | Component / file |
|---|---|
| R1.1 to R1.3 | `desk_agent.py` `main`, `setup_and_wait` |
| R2.1, R2.2 | `SetupServer.start`, `_serve_host`, `setup_and_wait` env defaults |
| R2.3 to R2.7 | `SetupServer` handler (`do_GET`, `do_POST`, `_cors`), `_SETUP_NAME_RE`, `BoardPairing.start` |
| R3.1 | `SetupServer._announce_loop` |
| R3.2 to R3.4, R3.8 | `board_model`, `board_tag`, `_setup_hostname`, `BoardPairing.start` |
| R3.5 to R3.7 | `boards.ts` `handlePairStart`, migration 0008 |
| R4.1, R4.2 | `boards.ts` `nearby`, `networkOf`, `netKey`, migration 0009 |
| R4.3 | `apps/web/src/app/api/boards/nearby/route.ts` |
| R4.4 to R4.6 | `BoardWizard.tsx` `scan`, `localBoard.ts` `findLocalBoards`, `SETUP_TARGETS` |
| R5.1, R5.2 | `BoardWizard.tsx` Discover and Name steps, `nameBoard` |
| R5.3 | `boards.ts` `claimRequest`, `app/api/boards/claim/route.ts` |
| R5.4 | `boards.ts` `handlePairPoll` |
| R5.5, R5.6 | `BoardPairing._poll`, `setup_and_wait`, `write_env_values` |
| R5.7, R5.8 | `BoardWizard.tsx` online poll and expiry probe |
| R6.1, R6.2 | `BoardWizard.tsx` manual steps, `boards.ts` `create`, `regenerate`, `issueCode` |
| R6.3 | `pair_main`, `claim_pairing`, `validate_cloud_url` |
| R6.4 | `boards.ts` `handlePairingClaim` |
| R6.5 | `BoardWizard.tsx` |
| R7.1 | `index.ts` `handleAgentConnect`, `DeviceRelay` `/connect` |
| R7.2, R7.3 | `boards.ts` `list`, `handleBoardRoute` |
| R8.1 | `removeBoard.ts`, `BoardsPanel.tsx`, `Inspector.tsx` |
| R8.2 to R8.4, R8.6, R8.7 | `app/api/boards/[id]/route.ts`, `bff.ts` `resetBoard` |
| R8.5 | `kiro_login.py` `kiro_factory_reset`, `_remove_identities` |
| R8.8 | `removeBoard.ts` |
| R8.9, R8.10 | `desk_agent.py` `is_factory_reset`, `_serve_frame`, `run_agent_loop`, `unpair` |
| R9.1, R9.2, R9.4, R9.5 | `[id]/route.ts`, `bff.ts` `resetBoard` |
| R9.3 | `removeBoard.ts` |
| R10.1, R10.2 | `boards.ts` `remove`, migration 0010 |
| R10.3 | `boards.ts` `remove`, `DeviceRelay` `/disconnect` |
| R10.4 | `index.ts` `handleAgentConnect` |
| R11.1 to R11.3 | `desk_agent.py` `is_board_removed`, `reset_local_kiro`, `run_agent_loop` |
| R11.4 | `main` loop, `SetupServer` |
| R12.1 | Open: `boards.ts` `remove` |
| R12.2 | Open: migration and cleanup for `revoked_devices` |
| R12.3 | Open: boards list, cockpit, `docs/EDGE_SETUP.md` |
| R12.4, R12.5 | Open: `removeBoard.ts`, `[id]/route.ts` |
| R12.6 | Open: `boards.ts` `nearby` or `handlePairStart` |
| R12.7 | Open: `apps/board-emu` |
| R13.1 | `boards.ts`, `index.ts` hashing; `sha256Hex` |
| R13.2 | `pair_main` output, agent log lines |
| R13.3 | `bff.ts`, `index.ts` proxy, agent path allow-list |
| R13.4 | `bff.ts` `resetBoard` |

## Test coverage today

- `apps/api/tests/test_board_setup.py`: discovery and pairing after confirmation, CORS and name rules, self-announcement without a browser, rejected cloud answers.
- `apps/api/tests/test_board_pairing.py`: cloud URL rules, claim validation, claim success and failure, env file update, `--pair` never prints the token.
- `apps/api/tests/test_board_reset.py`: unpair keeps other keys, only a 200 factory reset unpairs, `BOARD_REMOVED` by status and header, nothing else resets, failed sign-out keeps pairing, reset request to loopback with operator token, label from model and tag, unpair after a dropped socket.
- `apps/api/tests/test_kiro_login.py`: factory reset (success, auth and confirmation, still signed in, symlink).
- Not covered: every Cloud Relay route in `boards.ts` and `index.ts`, `DeviceRelay /disconnect`, the BFF `DELETE` route and `resetBoard`, and the wizard and remove dialogs. No test files were found under `apps/cloud` or `apps/web`.

## Not in scope

Kiro sign-in (see `board-kiro-login`), member access rules beyond removal (see `security-hardening` R4), Wi-Fi setup of the board, and moving a board between KiroDesk accounts without removing it.

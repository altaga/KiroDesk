# Design — Outbound Relay, Board Agent, and Node Emulator

## Frame Protocol

Relay requests and responses travel as JSON text frames across the outbound WebSocket managed by `DeviceRelay`:

```json
// Cloud -> Agent
{
  "id": "req-uuid",
  "method": "GET | POST | PUT | PATCH | DELETE | OPTIONS",
  "path": "/api/edge/metrics",
  "headers": { "content-type": "application/json" },
  "body": ""
}

// Agent -> Cloud
{
  "id": "req-uuid",
  "status": 200,
  "headers": { "content-type": "application/json", "x-request-id": "..." },
  "body": "{\"ok\":true,...}"
}
```

## D1 Schema (`apps/cloud/migrations/0001_init.sql`)

- `devices`: `id`, `name`, `arch`, `token_hash` (SHA-256 hex, unique), `status`, `last_seen_at`, `created_at`
- `pairing_codes`: `code`, `device_id`, `expires_at`, `claimed_at`
- `usage_ledger`: `id`, `device_id`, `session_id`, `engine_mode`, `credits_used`, `created_at`

## Durable Object (`DeviceRelay`)

- Accepts WebSocket upgrade at `/connect`, storing the single active agent socket and clearing stale sockets cleanly on `close`/`error`.
- Receives HTTP-dispatched proxy payloads at `/proxy`, generates a correlation `id`, registers a pending Promise with a `30_000 ms` timeout, sends the JSON frame over the active WebSocket, and resolves with the matching agent response frame.
- Fails closed with `503 DEVICE_OFFLINE` if no socket is open and `504 DEVICE_TIMEOUT` if the timeout expires.

## Docker Emulator (`apps/board-emu`)

- Base image `python:3.12-slim` installing `apps/api/requirements.txt` and `apps/board-agent/requirements.txt`.
- Runs `uvicorn app.main:app` cleanly and spawns `desk_agent.py` only when relay variables are configured.

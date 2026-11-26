# Implementation Tasks — Outbound Relay, Board Agent, and Node Emulator

- [x] 1. Implement `apps/board-agent` outbound WebSocket proxy and systemd unit
  - Create `desk_agent.py` with loopback-only `LOCAL_API_URL` check, strict `/health` + `/api/*` path allowlist, operator bearer injection, and reconnect backoff.
  - _Requirements: 1.1, 1.2, 1.3, 1.4_

- [x] 2. Implement Cloudflare Worker D1 migrations, crypto, and HTTP/CORS helpers
  - Create `apps/cloud/migrations/0001_init.sql`, `src/env.ts`, `src/crypto.ts`, and `src/http.ts`.
  - _Requirements: 2.1, 2.5_

- [x] 3. Implement `DeviceRelay` Durable Object and Worker routing (`apps/cloud/src/index.ts`)
  - Wire `/health`, `/v1/agent/connect`, `/v1/pairing/claim`, `/v1/devices`, and `/v1/devices/:id/proxy/*`.
  - _Requirements: 2.2, 2.3, 2.4_

- [x] 4. Implement Docker `board-emu` node environment (`apps/board-emu/`)
  - Create `Dockerfile`, `entrypoint.sh`, `docker-compose.yml`, and `.env.example`.
  - _Requirements: 3.1_

- [x] 5. Add unit tests for `board-agent` SSRF/path guards and verify TypeScript build
  - Add `apps/api/tests/test_board_agent.py` and run `pytest` + `tsc --noEmit` inside `apps/cloud`.
  - _Requirements: 1.1, 1.2_

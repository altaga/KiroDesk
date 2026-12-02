---
inclusion: always
---
# KiroDesk — Tech Stack & Engineering Conventions

## Stack

- **Edge API (`apps/api`):** Python 3.11, FastAPI, Pydantic v2, `pytest`. State lives in memory and in files on the board (`.kiro/`, `data/run-guard.json`); `KIRODESK_DB_PATH` sets the data directory.
- **Web Cockpit (`apps/web`):** Next.js 15, React 19, TypeScript.
- **Cloud Control Plane (`apps/cloud`):** Cloudflare Workers, D1 (`kiro-desk`), Durable Objects (`DeviceRelay`), Wrangler.
- **Board Agent (`apps/board-agent`):** Python outbound WebSocket client (`kirodesk-agent.service`).
- **Node Emulator (`apps/board-emu`):** Docker `x86_64` environment running `apps/api` in `local` mode and the board agent. It does not include `kiro-cli` or Ollama.
- **Shared Package (`packages/shared`):** `@kiro-desk/shared` TypeScript client and shared event schemas.

## Engine Modes & Credit Protection

- `KIRO_ENGINE_MODE` accepts strictly two values, and the board's value is a ceiling (a request may only step down to `local`):
  - `local` (default): routes turns strictly to local Ollama.
  - `kiro_cli`: invokes headless `kiro-cli chat --no-interactive --output-format stream-json --trust-workspace` with an explicit `--trust-tools` allowlist, and reads JSON Lines from stdout.
- `KIRO_MAX_RUNS_PER_SESSION` and `KIRO_MAX_RUNS_PER_DAY` (per account, UTC) cap live runs; counts persist across restarts. There is no KiroDesk credit limit: runs spend the credits of the Kiro account signed in on the board, and that plan's own limit applies. Usage is metered for display only.
- Automated test suites (`pytest`) must always force `KIRO_ENGINE_MODE=local` and never invoke `kiro-cli` live.

## Security & Tooling Invariants

- **Fail-closed auth & approvals:** Auth, device token verification, or approval state failures must deny execution and hide internal stack details.
- **Identity from the session:** Worker routes identify the user from the forwarded session token (`X-KD-Session`), never from `user_id` or `actor_id` in a body. Password hashes never leave the Worker.
- **BFF cookie isolation:** `apps/web` handles auth tokens exclusively through server-side routes with `HttpOnly; Secure; SameSite=Strict` cookies—never in `localStorage` or `sessionStorage`.
- **Granular tool trust:** Never pass `--trust-all-tools` in unattended `kiro-cli` runs. `KIRO_TRUST_TOOLS` holds read-only tools only; write and shell access is a single-use grant tied to the prompt Kiro raised.
- **Guard hooks everywhere:** Every project carries the `.kiro/hooks` guard (`guard.py`); `kiro_cli` runs are refused without it.
- **Request tracing:** Every API response returns `X-Request-Id` and structured error envelopes `{ ok, error: { code, message, field, retryable }, meta }`.

---
inclusion: always
---
# KiroDesk — Tech Stack & Engineering Conventions

## Stack

- **Edge API (`apps/api`):** Python 3.11, FastAPI, Pydantic v2, SQLAlchemy async + `aiosqlite` (`kirodesk.db`), `pytest`.
- **Web Cockpit (`apps/web`):** Next.js 15, React 19, TypeScript, `@xterm/xterm`, `vitest`.
- **Cloud Control Plane (`apps/cloud`):** Cloudflare Workers, D1 (`kiro-desk`), Durable Objects (`DeviceRelay`), Wrangler.
- **Board Agent (`apps/board-agent`):** Python outbound WebSocket client (`kiro-desk-agent.service`).
- **Node Emulator (`apps/board-emu`):** Docker `x86_64` environment running `apps/api`, `board-agent`, and `kiro-cli`.
- **Shared Package (`packages/shared`):** `@kiro-desk/shared` TypeScript client and shared event schemas.

## Engine Modes & Credit Protection

- `KIRO_ENGINE_MODE` accepts strictly three values:
  - `mock` (default in local dev and automated tests): simulates `kiro-cli` `stream-json` progress events with zero credit usage.
  - `local`: routes turns strictly to local Ollama.
  - `kiro_cli`: invokes headless `kiro-cli chat --no-interactive --output-format stream-json --trust-workspace` with an explicit `--trust-tools` allowlist, and reads JSON Lines from stdout.
- `KIRO_MAX_RUNS_PER_SESSION` enforces a hard cap per session when `KIRO_ENGINE_MODE=kiro_cli`.
- Automated test suites (`pytest`, `vitest`) must always force `KIRO_ENGINE_MODE=mock` and never invoke `kiro-cli` live.

## Security & Tooling Invariants

- **Fail-closed auth & approvals:** Auth, device token verification, or approval state failures must deny execution and hide internal stack details.
- **BFF cookie isolation:** `apps/web` handles auth tokens exclusively through server-side `/api/desk/*` routes with `HttpOnly; Secure; SameSite=Strict` cookies—never in `localStorage` or `sessionStorage`.
- **Granular tool trust:** Never pass `--trust-all-tools` in unattended `kiro-cli` runs. Always restrict via explicit `--trust-tools` allowlists and pause for UI approval before mutating or shell actions.
- **Request tracing:** Every API response returns `X-Request-Id` and structured error envelopes `{ ok, error: { code, message, field, retryable }, meta }`.

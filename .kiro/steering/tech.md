---
inclusion: always
---
# KiroDesk — Tech Stack & Engineering Conventions

## Stack

- **Edge API (`apps/api`):** Python 3.11, FastAPI, Pydantic v2, `pytest`. State lives in memory and in files on the board (`.kiro/`, `data/run-guard.json`); `KIRODESK_DB_PATH` sets the data directory.
- **Web Cockpit (`apps/web`):** Next.js 15, React 19, TypeScript. Browser routes go through the BFF in `src/lib/bff.ts`.
- **Cloud Control Plane (`apps/cloud`):** Cloud Relay (`DeviceRelay`) and Cloud DB (`kiro-desk`, migrations `0001`–`0010`).
- **Board Agent (`apps/board-agent`):** Python outbound WebSocket client (`kirodesk-agent.service`).
- **Node Emulator (`apps/board-emu`):** Docker `x86_64` environment running `apps/api` in `local` mode and the board agent. It does not include `kiro-cli` or Ollama.
- **Shared Package (`packages/shared`):** `@kiro-desk/shared` TypeScript client and shared event schemas. `apps/web/src/lib/types.ts` mirrors some of them; change both.

## Engine Modes, Credits and Run Caps

- `KIRO_ENGINE_MODE` accepts strictly two values, and the board's value is a ceiling (a request may only step down to `local`):
  - `local` (default): routes turns strictly to local Ollama; board-health questions are answered from live telemetry with no model.
  - `kiro_cli`: invokes headless `kiro-cli chat --no-interactive --output-format stream-json --trust-workspace` with an explicit `--trust-tools` allowlist (omitted only when a named agent's own permissions decide), and reads JSON Lines from stdout.
- The composer's **Local** and **Kiro** choices force the engine. **Auto** sends no override, so the board's mode decides; the router result only feeds the "credits saved" counter.
- **Credits:** there is no KiroDesk credit limit. Runs spend the credits of the Kiro account signed in on the board, and that plan's own limit applies (`kiro-cli` refuses runs when it runs out). Usage is metered for display only.
- **Run caps:** `KIRO_MAX_RUNS_PER_SESSION` and `KIRO_MAX_RUNS_PER_DAY` (per account, UTC) default to `0`, which means no cap, like Kiro itself. A positive value turns an optional cap on. Runs are counted either way and the counts persist across restarts.
- Automated test suites (`pytest`) must always force `KIRO_ENGINE_MODE=local` and never invoke `kiro-cli` live (`KIRO_TEST_LOCK`). Tests mock Ollama, Playwright and `kiro-cli`.

## Security & Tooling Invariants

- **Fail-closed auth & approvals:** Auth, device token verification, or approval state failures must deny execution and hide internal stack details.
- **Identity from the session:** Cloud Relay routes identify the user from the forwarded session token (`X-KD-Session`), never from `user_id` or `actor_id` in a body. Password hashes never leave the Cloud Relay.
- **BFF cookie isolation:** `apps/web` handles auth tokens exclusively through server-side routes with `HttpOnly; Secure; SameSite=Strict` cookies—never in `localStorage` or `sessionStorage`.
- **BFF allow-list:** every browser-reachable edge path is an anchored pattern in `ALLOWED_UPSTREAM_PATTERNS`; never add a catch-all. Role checks for new routes live in `proxyToEdgeApi`.
- **Granular tool trust:** Never pass `--trust-all-tools` in unattended `kiro-cli` runs. `KIRO_TRUST_TOOLS` holds read-only tools only. Write and shell access come from a single-use grant tied to the request Kiro raised; the resumed run trusts that one tool.
- **Agent permissions:** an agent's `permissions.rules` may allow `fs_write` on paths; that applies without an approval card, so only scope it to safe folders (today `kd-spec-writer` → `.kiro/specs/**`). Never allow `shell` in an agent.
- **Guard hooks everywhere:** Every project carries the `.kiro/hooks` guard (`guard.py`); `kiro_cli` runs are refused without it. Agents must not edit hooks. Commands blocked by `app/chat/guardrails.py` are never offered for approval.
- **Workspace files:** every write from the cockpit goes through `app/edge/file_admin.py` (`safe_target`: inside the workspace, no symlinks, no sensitive names). The guard hooks are read-only there; large, protected or secret-holding folders cannot be deleted or moved. Uploads and downloads travel in 128 KB chunks.
- **App preview:** the board's own headless Chromium opens only `http://127.0.0.1:<port>` for ports in `KIRODESK_PREVIEW_PORTS` and aborts every other request.
- **Request tracing:** Every API response returns `X-Request-Id` and structured error envelopes `{ ok, error: { code, message, field, retryable }, meta }`.

## Checks before declaring work done

- `apps/api`: `pytest` with `KIRO_ENGINE_MODE=local` (`.venv` in `apps/api`).
- `apps/web` and, if touched, `apps/cloud`: `npx tsc --noEmit`.
- Changed edge or agent code reaches KiroFriend only through `scripts/update-board.ps1` (see `board-access.md`).

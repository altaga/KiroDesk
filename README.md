# KiroDesk

**Sovereign Kiro, controlled from anywhere.**

Your repositories, specs and credentials stay on an edge Linux/ARM64 board you control (or a reproducible Docker `board-emu` node). You start, follow and approve Kiro runs from your phone or any browser. The board dials out to a Cloudflare relay, so it needs no open ports and no VPN. Under the hood it runs headless `kiro-cli`, keeps quick questions on a local Ollama model, and shows everything in a Next.js 15 web app.

- **Sovereign:** the work happens on your board. Only the context a task needs reaches the model; simple turns can stay local.
- **Mobile:** installable to a phone's home screen; the interface is built phone-first.
- **In control:** Kiro asks before it writes files or runs commands; hooks block dangerous actions; commands can run in a sandbox; every tool call is logged.
- **Uses Kiro end to end:** custom agents, specs, steering, hooks, skills, workflows, MCP, memory and a Power are all wired into the product.

---

## Architecture

KiroDesk combines four planes without exposing any inbound ports on the target machine:

```mermaid
flowchart TB
  User["Operator Browser"] --> Web["apps/web (Next.js 15 + Same-Origin BFF /api/desk/*)"]
  Web --> Cloud["apps/cloud (Cloudflare Worker + D1 + Durable Object DeviceRelay)"]
  Cloud <-->|"Outbound WebSocket (no open ports)"| Agent["apps/board-agent (desk_agent.py)"]
  Agent --> API["apps/api (FastAPI on Edge Node / Docker board-emu)"]
  API --> Router["Hybrid Router (intent + context compaction)"]

  Router -->|"Lightweight turns (0 credits)"| Ollama["Local Ollama (qwen2.5:1.5b)"]
  Router -->|"Dev & automated tests (0 credits)"| Mock["MockKiroEngine (schema-identical stream)"]
  Router -->|"Engineering turns"| Kiro["kiro-cli 3.5 headless (--output-format stream-json)"]

  Ollama --> Stream["SSE Progress Timeline + Human Approval Gates"]
  Mock --> Stream
  Kiro --> Stream
```

### Key Planes

- **`apps/api` (Edge FastAPI Service):** Runs directly on the target Linux/ARM64 host or inside Docker `board-emu`. Exposes `app/kiro/` (`KiroRunner`, ACP/NDJSON parser, `MockKiroEngine`, `SessionRunGuard`, `.kiro/` inspector), `app/router/` (intent classifier & history compaction), `app/chat/` (safety guardrails & human approvals), and `app/edge/` (host OS/arch/CPU/disk metrics & path-safe workspace browser).
- **`apps/board-agent` (Outbound Proxy Daemon):** Dials **out** over WebSocket to `DeviceRelay` (`X-Device-Token`), enforces loopback-only `LOCAL_API_URL` and `/health` + `/api/*` path allowlists, and injects the local operator bearer token on the host.
- **`apps/cloud` (Cloudflare Control Plane):** Cloudflare Worker + D1 (`kiro-desk`) + Durable Object `DeviceRelay`. Stores SHA-256 token hashes (`token_hash`) only, exposes pairing/device endpoints, enforces strict exact-origin CORS (`Vary: Origin`), and fails closed (`503 DEVICE_OFFLINE` / `504 DEVICE_TIMEOUT`).
- **`apps/web` (web app + Same-Origin BFF):** Next.js 15 App Router console backed by a `server-only` BFF at `/api/desk/[...path]`. Provides a `.kiro/` workspace inspector, edge telemetry card, hybrid mode selector, live NDJSON execution timeline, human approval queue, and workspace file browser.
- **`apps/board-emu` (Reproducible Docker Node):** Containerized `x86_64` environment running `apps/api` in `mock` mode plus optional outbound `desk_agent.py`.
- **`packages/shared` (`@kiro-desk/shared`):** Shared TypeScript DTO contracts aligned with `apps/api`.

---

## `.kiro/` Spec-Driven Workspace

KiroDesk tracks its own engineering rules, specifications, and automation directly inside `.kiro/`:

- **Steering (`.kiro/steering/`):**
  - `product.md` — System planes, zero-inbound relay architecture, and operator safety principles.
  - `tech.md` — Stack versions, `KIRO_ENGINE_MODE` contracts, BFF cookie/token isolation, and fail-closed invariants.
  - `structure.md` — Monorepo layout and single-writer module ownership.
- **Specifications (`.kiro/specs/`):**
  - `kiro-engine/` — Headless `kiro-cli` runner, ACP `stream-json` parser, `MockKiroEngine`, `SessionRunGuard`, and `.kiro/` inspector.
  - `hybrid-router-and-approvals/` — Intent routing, history compaction, catastrophic-action guardrails, approval queue, and edge surface.
  - `outbound-relay-and-agent/` — Outbound WebSocket proxy, D1 schema, `DeviceRelay` Durable Object, and Docker `board-emu`.
  - `operator-cockpit-web/` — Same-origin Next.js BFF, CSRF boundary, and 3-column workstation UI.
- **Hooks (`.kiro/hooks/`):**
  - `security-guard.json` — `v1` `PostFileSave` workspace hook targeting `apps/(api|cloud|web)/` source files.
- **MCP Settings (`.kiro/settings/mcp.json`):** Workspace MCP server configuration.

---

## Engine Modes & Credit Protection

`KIRO_ENGINE_MODE` accepts strictly three values:

| Mode | Behavior | Credits Used |
|---|---|---|
| `mock` *(default)* | Emits deterministic `KiroProgressEvent` sequences for UI, relay, and CI testing | `0` |
| `local` | Routes lightweight prompts to local Ollama (`OLLAMA_MODEL`, e.g., `qwen2.5:1.5b`) | `0` |
| `kiro_cli` | Executes `kiro-cli chat --no-interactive --output-format stream-json --trust-workspace --trust-tools fs_read,grep,glob` | Metered |

Safeguards built into `apps/api/app/kiro/`:
- `SessionRunGuard` caps live runs per session via `KIRO_MAX_RUNS_PER_SESSION` (`429 KIRO_RUN_LIMIT_REACHED`).
- Automated test runs (`PYTEST_CURRENT_TEST`) block live `kiro-cli` invocation (`403 KIRO_TEST_LOCK`).
- `--trust-all-tools`, `-a`, and wildcard tool tokens (`*`, `all`) are rejected at config validation and argv construction.

---

## Local Quickstart

### 1. Edge API (`apps/api`)

```bash
cd apps/api
python -m venv .venv
# Linux/macOS: source .venv/bin/activate
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
cp .env.example .env
# Set KIRODESK_OPERATOR_TOKEN in .env (keep KIRO_ENGINE_MODE=mock for zero-cost local dev)
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

### 2. Web Cockpit (`apps/web`)

```bash
cd apps/web
npm install
cp .env.example .env.local
# Set KIRODESK_API_URL=http://127.0.0.1:8000 and matching KIRODESK_OPERATOR_TOKEN
npm run dev
```

### 3. Reproducible Docker Node (`apps/board-emu`)

```bash
cd apps/board-emu
cp .env.example .env
docker compose up --build
```

### 4. Cloud Relay (`apps/cloud`)

```bash
cd apps/cloud
npm install
npx tsc --noEmit
npx wrangler dev
```

For provisioning a headless Linux/ARM64 node—including authenticating `kiro-cli` social OAuth over SSH and running the permanent outbound relay—see [docs/EDGE_SETUP.md](./docs/EDGE_SETUP.md).

---

## Verification & Tests

```bash
# Edge API + board-agent unit & integration suite (forced KIRO_ENGINE_MODE=mock)
cd apps/api && python -m pytest tests -q

# Cloud Worker TypeScript check
cd apps/cloud && npx tsc --noEmit

# Web Cockpit TypeScript check & production build
cd apps/web && npx tsc --noEmit && npm run build
```

---

## Security Design

- **Zero Inbound Ports:** Edge nodes dial out over WebSocket to `DeviceRelay`; no ports are exposed on the host firewall.
- **Same-Origin BFF:** `apps/web` stores zero tokens in browser JS or `localStorage`/`sessionStorage`; `/api/desk/[...path]` enforces `Sec-Fetch-Site`, `Origin`, and `X-Requested-With` CSRF validation plus a strict upstream route allowlist.
- **Hashed Device Credentials:** `apps/cloud` stores SHA-256 hashes (`token_hash`) in D1 and compares bearer tokens in constant time.
- **Human-in-the-Loop Guardrails:** `app/chat/guardrails.py` blocks destructive commands (`rm -rf /`, `sudo`, `mkfs`, `dd if=`, piped remote shell scripts) with `403 ACTION_BLOCKED`, while mutating tools (`patch`, `write`, `edit`, `run`, `install`) pause for explicit operator approval.
- **Path-Safe Inspectors:** Both `/api/kiro/workspace/file` and `/api/edge/file` verify `Path.resolve().is_relative_to(...)` and block access to `.env*`, `secrets.env`, `.git`, `.venv`, and key/certificate files.

---

## License

Licensed under the [MIT License](./LICENSE).

# AGENTS.md - KiroDesk agent playbook

> **Audience:** AI agents that work in this repository or evaluate it, including contest judges' agents. Humans: read [README.md](./README.md).

Read this file first. Then load `.kiro/steering/`. KiroDesk is an upgrade of Kiro for data sovereignty: it runs Kiro on edge boards you own and lets you drive it from your phone or any browser.

Always answer and write in English: the product, its specs and its reports are English-only.

---

## 1. Repository map

Reading order: this file, then [apps/README.md](./apps/README.md) (code and enforcement points), then [.kiro/README.md](./.kiro/README.md) (specs with progress, steering, agents, hooks, workflows). Other indexes: [docs](./docs/README.md), [scripts](./scripts/README.md), [software](./software/README.md).

| Path | Role |
|---|---|
| `apps/web` | Next.js 15 cockpit and same-origin BFF (`/api/desk/*`) |
| `apps/cloud` | Cloud Relay (`DeviceRelay`) and Cloud DB migrations |
| `apps/board-agent` | `desk_agent.py`, outbound WebSocket tunnel |
| `apps/api` | FastAPI edge service; tests in `apps/api/tests` |
| `apps/board-node` | Self-contained node container |
| `apps/board-emu` | Docker node in local mode |
| `apps/board-mcp` | `board` MCP server (`server.py`) |
| `software` | Home-node tutorials (Jetson, Raspberry Pi, Docker), `install-node.sh` and the systemd units it installs |
| `packages/shared` | Shared TypeScript DTOs |
| `powers/kirodesk-board` | Kiro Power with the board MCP and `board-triage` skill |
| `.kiro` | `specs`, `steering`, `agents`, `hooks`, `skills`, `workflows`, `settings` |
| `docs` | Edge notes, brand, Kiro tooling research, README images |
| `scripts` | Owner creation, board update and sync, sandbox setup, brand rendering |

---

## 2. Architecture

Browser -> `apps/web` BFF -> `apps/cloud` Cloud Relay (`DeviceRelay`) <- `apps/board-agent` -> `apps/api` -> `kiro-cli` (headless) or Ollama.

- The board dials out. Nothing connects into the board's network.
- Code, specs, keys and `.kiro/` stay on the board.
- Chat history, accounts and board membership live in the owner's Cloud DB.
- In `kiro_cli` mode, prompts and files Kiro reads go to Kiro's models.

---

## 3. Invariants (never weaken)

1. BFF session cookie is `__Host-kd_sid`; no token reaches browser JavaScript (`apps/web/src/lib/auth.ts`).
2. The BFF forwards only paths in `ALLOWED_UPSTREAM_PATTERNS`, checks CSRF on mutations and caps bodies at 262144 bytes (`apps/web/src/lib/bff.ts`).
3. The agent accepts only a loopback `LOCAL_API_URL` and only `/health` and `/api/*` without traversal (`apps/board-agent/desk_agent.py`).
4. `kiro_cli` runs are refused in a workspace without the PreToolUse guard (`kiro_require_guard_hooks`, default true).
5. Shell approvals are off by default (`KIRO_ALLOW_SHELL_APPROVAL=false`); the runner then tells Kiro not to use the shell.
6. `KIRO_TRUST_TOOLS` defaults to `fs_read,grep,glob`; write and shell tools are rejected at config validation (`apps/api/app/config.py`).
7. An approval covers only the request Kiro raised. Commands the guardrails forbid are never offered.
8. Members see only assigned boards; any other board is `404` (`apps/cloud/src/boards.ts`).
9. Tests never invoke a live `kiro-cli` (`KIRO_TEST_LOCK`).
10. Fail closed. Never invent telemetry, credits, sessions or results.

---

## 4. Contracts

Source files win over any document, this one included.

| Interface | Authoritative source |
|---|---|
| Edge API (`/api/kiro`, `/api/edge`, `/api/approvals`, `/api/router`) | `apps/api/app/*/routes.py`, `apps/api/app/kiro/kiro_login.py` |
| Cloud Relay API (`/v1/*`) | `apps/cloud/src/index.ts` |
| Browser-reachable routes | `apps/web/src/lib/bff.ts` |
| Relay frames and timeouts (90 s headers, 120 s stream idle) | `apps/cloud/src/relay` |
| Hooks (`v1`) | `.kiro/hooks/security-guard.json`; guard exit code `2` blocks |
| MCP tools `edge_metrics`, `service_status`, `service_logs`, `spec_progress`, `kiro_workspace` | `apps/board-mcp/server.py` |

Other limits: Cloud Relay keeps at most 500 turns per chat and 20000 characters per turn; login locks after 5 failures per email or 30 per network; 50 boards maximum.

---

## 5. Do not conflate

| A | B |
|---|---|
| `KIRO_ENGINE_MODE` (ceiling: `local` or `kiro_cli`) | `KIRODESK_LOCAL_INFERENCE` (`auto`, `on`, `off`: whether Ollama is offered at all) |
| Kiro plan and bonus credits (read from `/usage` on the board) | Per-turn credits recorded in chat history |
| `apps/board-node` (full node: Kiro, relay, sandbox, preview) | `apps/board-emu` (local-mode Docker node) |
| `software/` (tutorials and an installer that turns a stock OS into a node) | A pre-built flashable OS image (none exists) |
| Custom agents `kd-*` | Workflow-only agents `wf-design-reviewer`, `wf-planner` |
| KiroDesk run caps (`KIRO_MAX_RUNS_*`, default 0 = none) | The Kiro plan's credits (the only real limit) |
| BFF allowlist (browser) | Agent path allowlist (relay) |

---

## 6. Verified capabilities

Checked on 2026-12-02.

| Capability | Status | Evidence |
|---|---|---|
| API and agent tests | verified: 269 passed, 3 skipped | `apps/api/tests` |
| Web and cloud type checks | verified | `tsc --noEmit` |
| Hosted app | verified: HTTP 200 | `kirodesk.vercel.app` |
| CPU-only node, real read-only Kiro turn | verified: 19 s, 0.67 credits | evaluation node |
| aarch64 board running this revision | not verified | none |
| `software/install-node.sh` on a Raspberry Pi or Jetson | not verified: syntax checked with `bash -n` only | none |
| Chat history stored on the board | planned, not implemented | `.kiro/specs/board-chat-storage` |

Limits: spec task lists contain open items; read each `tasks.md` before claiming a requirement. No property-based tests exist.

---

## 7. Secrets and push policy

- Never commit `.env*` (except `*.example`), `secrets.env`, `.dev.vars`, keys, certificates, databases or `.kiro/audit/`.
- Never print, quote or echo a secret value. Name the file and variable and write `[redacted]`.
- Scan staged changes for credentials before any push.

---

## 8. Working in the repo

- Steering in `.kiro/steering/`; safety rules for backend code in `operator-safety.md`.
- Specs in `.kiro/specs/<name>/` (requirements, design, tasks). Update `tasks.md` as work completes.
- Custom agents: `kd-board-ops` (read-only board telemetry), `kd-inspector` (read-only workspace), `kd-spec-writer` (specs only), `kd-fixer` (bug fixes; every write asks, no shell).
- Workflows: `board-health-review`, `spec-to-delivery`, `release-gate`, `bug-fix`. Skills: `board-triage`, `spec-review`, `release-gate`, `bug-fix`.
- Spec format: `.kiro/steering/specs.md` (EARS, a status tag on every requirement, coverage table, Done / Open tasks).
- Hooks in `.kiro/hooks/` block dangerous shell commands and protected writes, keep an audit trail and scan saved files for secrets. Do not edit them from an agent session.
- Read, list and search with the read, glob and grep tools, not the shell.
- Before declaring work done: `npx tsc --noEmit` in `apps/web` (and `apps/cloud` if touched) and `pytest` in `apps/api`.

---

## 9. Contest and judge context

Built for Kiroween 2026. Judge sign-in details are not stored in this repository. Evaluate the committed code, not descriptions of it.

| Criterion | Where to look |
|---|---|
| Use of Kiro | `.kiro/`, `apps/api/app/kiro`, `powers/kirodesk-board` |
| Design and product | `apps/web`, README captures |
| Potential impact and idea | README sections "The problem" and "What leaves the board" |

---

## 10. Common agent mistakes (avoid)

1. Claiming nothing leaves the board. Chat history is in Cloud DB, and Kiro mode sends prompts and read files to Kiro's models.
2. Claiming chats are stored on the board. That spec is not implemented.
3. Offering Ollama on a board without a GPU.
4. Treating an approval as a standing grant.
5. Adding a browser route without adding it to the BFF allowlist, or widening the allowlist with a wildcard.
6. Showing demo or placeholder data in the product.
7. Promising a flashable Jetson or Raspberry Pi image, or support for the original Jetson Nano (JetPack 4, glibc 2.27; `kiro-cli` needs 2.34+). `software/` ships tutorials and an installer only.

---

## 11. Quick verification checklist

- [ ] List `.kiro/specs` (nine folders) and count open items per `tasks.md`.
- [ ] Read `.kiro/hooks/security-guard.json` and `guard.py`.
- [ ] Confirm `apps/web/src/lib/bff.ts` has no catch-all upstream pattern.

*KiroDesk: this file lets an agent verify what the product does without guessing.*

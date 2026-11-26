---
inclusion: always
---
# KiroDesk — Product Architecture

KiroDesk is an upgrade of Kiro for data sovereignty: it runs Kiro on an edge Linux compute node you own (or a reproducible Docker `board-emu` node) and lets you drive it from your phone or any browser through an outbound-only cloud relay.

## Core Architecture

1. **Edge Node (`apps/api` + Local Compute):** Runs FastAPI directly on the target machine. Lightweight tasks—greetings, classification, and history compression—run locally on Ollama at zero external cost.
2. **Headless Engineering Engine (`kiro-cli`):** Complex software engineering, spec-driven implementation, and multi-file edits execute through headless `kiro-cli` inside the node workspace, consuming `.kiro/specs/`, `.kiro/steering/`, `.kiro/hooks/`, and MCP configurations.
3. **Zero-Inbound Cloud Plane (`apps/cloud` + `apps/board-agent`):** A long-lived outbound WebSocket agent on the node dials into a Cloudflare Durable Object relay (`DeviceRelay`). Nodes never expose inbound ports.
4. **Operator Cockpit (`apps/web`):** A Next.js 15 console featuring a Backend-for-Frontend (BFF) proxy (`/api/desk/*`), spec chat, real-time NDJSON progress timeline, `.kiro/` workspace inspector, `xterm.js` terminal, file browser, background jobs, and human approval cards.

## Core Principles

- **Human-in-the-loop safety:** Destructive shell commands, file patches, and deployments require explicit human approval in the UI.
- **Zero-cost dev & test discipline:** Local Ollama and an explicit `mock` engine mode allow full UI, relay, and test-suite execution without consuming Kiro credits.
- **Strict secret isolation:** Credentials, `KIRO_API_KEY`, and vault secrets remain on the server/worker boundary and are never exposed to the browser or printed in logs.

## Secrets in reports

Never print, quote or echo the value of a secret, token, password or key in any answer, log line or workflow output. Name the file and variable and write `[redacted]` instead.

Language rules live in `language.md`.

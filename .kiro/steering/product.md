---
inclusion: always
---
# KiroDesk — Product Architecture

KiroDesk is an upgrade of Kiro for data sovereignty: it runs Kiro on an edge Linux compute node you own (or a reproducible Docker `board-emu` node) and lets you drive it from your phone or any browser through an outbound-only cloud relay.

## Core Architecture

1. **Edge Node (`apps/api` + Local Compute):** Runs FastAPI directly on the target machine. In `local` mode, turns run on the board's Ollama model at zero external cost, and board-health questions are answered from live telemetry.
2. **Headless Engineering Engine (`kiro-cli`):** Complex software engineering, spec-driven implementation, and multi-file edits execute through headless `kiro-cli` inside the node workspace, consuming `.kiro/specs/`, `.kiro/steering/`, `.kiro/hooks/`, `.kiro/agents/`, `.kiro/skills/`, `.kiro/workflows/` and MCP configurations.
3. **Zero-Inbound Cloud Plane (`apps/cloud` + `apps/board-agent`):** A long-lived outbound WebSocket agent on the node dials into a Cloud Relay (`DeviceRelay`). Nodes never expose inbound ports.
4. **Operator Cockpit (`apps/web`):** A Next.js 15 console with a Backend-for-Frontend (BFF) proxy (`/api/desk/*`) and:
   - chat with a live progress timeline, Local / Auto / Kiro engine choice, agents, parallel crew, spec mode and workflows;
   - human approval cards (Allow once) and a guardrail check;
   - the Details panel: board telemetry, Kiro account and credits, spec progress, workflow runs, the `.kiro/` workspace viewer;
   - a **file explorer** (owners: edit, create, rename, delete, chunked upload and download; members: read-only);
   - an **App preview** that shows a screenshot of an app running on the board's loopback;
   - Kiro sign-in on the board: organization SSO, AWS Builder ID, Google or GitHub;
   - agent, project file (steering, skills, hooks, workflows), tool server and memory managers;
   - boards and per-board member access.
   There is no terminal and no background-jobs view.

## What stays on the board

Code, specs, keys and `.kiro/` stay on the board. Chat history (prompts, answers and tool timelines), accounts and board membership are stored in the owner's Cloud DB. In `kiro_cli` mode, prompts and the files Kiro reads go to Kiro's models. App previews are rendered on the board; only the screenshot crosses the relay. Product copy must not claim more than this. Moving chat history to the board is specified (`.kiro/specs/board-chat-storage`) but not built.

## Core Principles

- **Human-in-the-loop safety:** File writes and shell commands that Kiro asks for require explicit approval in the UI (Allow once); an approval covers that request and is never a standing grant. Destructive commands (recursive or forced deletes, `sudo`, disk tools, shutdown, `curl | sh`, reading secrets) are blocked by the guard hook and the guardrails, and cannot be approved by anyone.
- **Your Kiro, your credits:** KiroDesk sets no credit or run limit of its own. The Kiro account signed in on the board pays, and its plan's limit applies.
- **Zero-cost dev & test discipline:** Local Ollama (`local` engine mode, the default) handles development and lightweight turns without consuming Kiro credits.
- **Strict secret isolation:** Credentials and `KIRO_API_KEY` remain in server-side environment variables (board `.env`, Cloud Relay secrets, Vercel env) and are never exposed to the browser or printed in logs.

## Secrets in reports

Never print, quote or echo the value of a secret, token, password or key in any answer, log line or workflow output. Name the file and variable and write `[redacted]` instead.

Language rules live in `language.md`.

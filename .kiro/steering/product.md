---
inclusion: always
---
# KiroDesk — Product Architecture

KiroDesk is an upgrade of Kiro for data sovereignty: it runs Kiro on an edge Linux compute node you own (or a reproducible Docker `board-emu` node) and lets you drive it from your phone or any browser through an outbound-only cloud relay.

## Core Architecture

1. **Edge Node (`apps/api` + Local Compute):** Runs FastAPI directly on the target machine. In `local` mode, turns run on the board's Ollama model at zero external cost, and board-health questions are answered from live telemetry.
2. **Headless Engineering Engine (`kiro-cli`):** Complex software engineering, spec-driven implementation, and multi-file edits execute through headless `kiro-cli` inside the node workspace, consuming `.kiro/specs/`, `.kiro/steering/`, `.kiro/hooks/`, and MCP configurations.
3. **Zero-Inbound Cloud Plane (`apps/cloud` + `apps/board-agent`):** A long-lived outbound WebSocket agent on the node dials into a Cloudflare Durable Object relay (`DeviceRelay`). Nodes never expose inbound ports.
4. **Operator Cockpit (`apps/web`):** A Next.js 15 console featuring a Backend-for-Frontend (BFF) proxy (`/api/desk/*`), spec chat, real-time progress timeline, `.kiro/` workspace inspector, read-only file browser, human approval cards, per-board member access, and agent, MCP, memory and asset managers. There is no terminal and no background-jobs view.

## What stays on the board

Code, specs, keys and `.kiro/` stay on the board. Chat history (prompts, answers and tool timelines), accounts and board membership are stored in the owner's Cloudflare D1. In `kiro_cli` mode, prompts and the files Kiro reads go to Kiro's models. Product copy must not claim more than this.

## Core Principles

- **Human-in-the-loop safety:** File writes and shell commands that Kiro asks for require explicit approval in the UI, and each approval covers only that request. Destructive commands are blocked by the guard hook and the guardrails, and cannot be approved.
- **Zero-cost dev & test discipline:** Local Ollama (`local` engine mode, the default) handles development and lightweight turns without consuming Kiro credits.
- **Strict secret isolation:** Credentials and `KIRO_API_KEY` remain in server-side environment variables (board `.env`, Worker secrets, Vercel env) and are never exposed to the browser or printed in logs.

## Secrets in reports

Never print, quote or echo the value of a secret, token, password or key in any answer, log line or workflow output. Name the file and variable and write `[redacted]` instead.

Language rules live in `language.md`.

---
inclusion: always
---
# KiroDesk — Monorepo Structure

```text
KiroDesk/
├── .kiro/
│   ├── agents/               # Custom agents (kd-*, wf-* used by workflows)
│   ├── hooks/                # Workspace hooks (v1 JSON) and their Python scripts
│   ├── settings/             # mcp.json (board MCP server) and cli.json
│   ├── skills/               # Agent skills (<name>/SKILL.md)
│   ├── specs/                # Feature requirements, designs, and task lists
│   ├── steering/             # Always-on and matched architectural guidance
│   └── workflows/            # Multi-agent workflows (*.workflow.json)
├── AGENTS.md                 # Agent guide read by Kiro and other agents
├── apps/
│   ├── api/                  # Edge FastAPI service
│   │   ├── app/
│   │   │   ├── auth/         # Local/device auth and session guards
│   │   │   ├── chat/         # Chat orchestration, tool fences, approval gates
│   │   │   ├── devices/      # Node identity, capabilities, pairing claim flow
│   │   │   ├── edge/         # Files, CLI, services, preview, identity, monitor
│   │   │   ├── jobs/         # Persistent background tasks
│   │   │   ├── kiro/         # Headless kiro-cli runner, NDJSON parser, mock, guard, .kiro inspector
│   │   │   ├── ops/          # Health and diagnostics
│   │   │   ├── router/       # Hybrid tier selector (mock / local Ollama / kiro_cli) and compression
│   │   │   ├── sessions/     # Session history and state
│   │   │   ├── setup/        # First-run bootstrap
│   │   │   ├── telemetry/    # Latency, mode, and credit-saving metrics
│   │   │   └── vault/        # Encrypted secret injection (never logged)
│   │   └── tests/            # pytest suite (forced KIRO_ENGINE_MODE=mock)
│   ├── board-agent/          # Outbound WebSocket proxy daemon
│   ├── board-emu/            # Reproducible Docker x86_64 node environment
│   ├── board-mcp/            # Read-only board telemetry MCP server (used by kd-board-ops)
│   ├── cloud/                # Cloudflare Worker + D1 + Durable Object DeviceRelay
│   │   └── src/{auth,devices,gateway,ops,pairing,relay}/
│   └── web/                  # Next.js 15 operator cockpit + BFF (/api/desk/*)
│       └── src/{app,features,lib,ui}/
├── packages/
│   └── shared/               # @kiro-desk/shared API types and client
├── LICENSE                   # MIT License
├── package.json              # Root workspace scripts
└── README.md
```

## Module Ownership Rules

- **One writer per surface:** The edge node owns local disk, workspace files, and `kirodesk.db`; Cloudflare D1 owns user accounts, fleet registry, and pairing state.
- **No direct browser-to-node calls:** Traffic flows `Browser -> Next BFF -> Cloud Relay -> Outbound Agent -> Edge API`.
- **Single shared client:** Put shared DTOs and API helpers in `packages/shared` (`@kiro-desk/shared`) rather than duplicating HTTP clients inside `apps/web`.

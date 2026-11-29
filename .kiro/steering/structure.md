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
│   │   │   ├── chat/         # Guardrails and the manual approval queue
│   │   │   ├── edge/         # Files, node identity and telemetry (monitor)
│   │   │   ├── kiro/         # kiro-cli runner, NDJSON normalizer, run guard, approval grants,
│   │   │   │                 # security hooks, agents, assets, MCP, memory, projects, workflows
│   │   │   ├── router/       # Advisory intent classifier and history compaction
│   │   │   ├── config.py     # Fail-closed settings
│   │   │   └── main.py       # App factory, auth middleware, error envelopes
│   │   └── tests/            # pytest suite (forced KIRO_ENGINE_MODE=local)
│   ├── board-agent/          # Outbound WebSocket proxy daemon (kirodesk-agent.service)
│   ├── board-emu/            # Docker x86_64 node running apps/api and the agent
│   ├── board-mcp/            # Read-only board telemetry MCP server (used by kd-board-ops)
│   ├── cloud/                # Cloudflare Worker + D1 + Durable Object DeviceRelay
│   │   ├── migrations/       # D1 schema (0001–0007)
│   │   └── src/              # index (routing), auth, session, boards, chats, http, crypto,
│   │                         # relay/DeviceRelay
│   └── web/                  # Next.js 15 operator cockpit + BFF (/api/desk/*)
│       └── src/{app,features,lib}/
├── docs/                     # Edge setup, Kiro tools reference, brand, onboarding notes
├── packages/
│   └── shared/               # @kiro-desk/shared API types and client
├── powers/                   # kirodesk-board Power for Kiro IDE and CLI users
├── scripts/                  # Owner creation, board sync, sandbox setup, brand rendering
├── LICENSE                   # MIT License
├── package.json              # Root workspace scripts
└── README.md
```

## Module Ownership Rules

- **One writer per surface:** The edge node owns local disk, workspace files and its run-guard state; Cloudflare D1 owns user accounts, sessions, chat history, board membership, the fleet registry and pairing state.
- **No direct browser-to-node calls:** Traffic flows `Browser -> Next BFF -> Cloud Relay -> Outbound Agent -> Edge API`.
- **Identity comes from the session:** Worker routes act for the account behind the forwarded session token, never for an id in the request body.
- **Single shared client:** Put shared DTOs and API helpers in `packages/shared` (`@kiro-desk/shared`) rather than duplicating HTTP clients inside `apps/web`.

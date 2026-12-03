---
inclusion: always
---
# KiroDesk — Monorepo Structure

```text
KiroDesk/
├── .kiro/                    # Index: .kiro/README.md
│   ├── agents/               # Custom agents (kd-*, wf-* used by workflows); kd-gen-* are generated, never committed
│   ├── hooks/                # Workspace hooks (v1 JSON) and their Python scripts (agents must not edit)
│   ├── settings/             # mcp.json (board MCP server) and cli.json (workflows on)
│   ├── skills/               # Agent skills (<name>/SKILL.md)
│   ├── specs/                # Feature requirements, designs, and task lists (format: specs.md)
│   ├── steering/             # Always-on and matched architectural guidance
│   └── workflows/            # Multi-agent workflows (*.workflow.json)
├── AGENTS.md                 # Agent guide read by Kiro and other agents
├── apps/
│   ├── api/                  # Edge FastAPI service
│   │   ├── app/
│   │   │   ├── chat/         # Guardrails and the manual approval queue
│   │   │   ├── edge/         # Telemetry (monitor), file browsing (files), file management
│   │   │   │                 # (file_admin), app preview (preview)
│   │   │   ├── kiro/         # kiro-cli runner, NDJSON normalizer, run guard, approval grants,
│   │   │   │                 # security hooks, Kiro sign-in, ACP, agents, assets, MCP, memory,
│   │   │   │                 # projects, workflows
│   │   │   ├── router/       # Advisory intent classifier and history compaction
│   │   │   ├── config.py     # Fail-closed settings
│   │   │   └── main.py       # App factory, auth middleware, error envelopes
│   │   └── tests/            # pytest suite (forced KIRO_ENGINE_MODE=local)
│   ├── board-agent/          # Outbound WebSocket proxy daemon (kirodesk-agent.service)
│   ├── board-emu/            # Docker x86_64 node running apps/api and the agent (local mode)
│   ├── board-mcp/            # Read-only board telemetry MCP server (used by kd-board-ops)
│   ├── board-node/           # Self-contained node container (Kiro, relay, sandbox, preview)
│   ├── cloud/                # Cloud Relay (DeviceRelay) + Cloud DB
│   │   ├── migrations/       # Cloud DB schema (0001–0010)
│   │   └── src/              # index (routing), auth, session, boards, chats, http, crypto,
│   │                         # relay/DeviceRelay
│   └── web/                  # Next.js 15 operator cockpit + BFF (/api/desk/*)
│       └── src/
│           ├── app/          # Pages and route handlers (/api/chats, /api/boards, /api/desk/[...path])
│           ├── features/     # desk, boards (wizard, Kiro sign-in), files (explorer, preview),
│           │                 # agents, assets, mcp, memory, projects, auth
│           └── lib/          # bff.ts (allow-list, role checks), auth, meter, board, types
├── docs/                     # Edge setup, Kiro tools reference, brand, README images
├── packages/
│   └── shared/               # @kiro-desk/shared API types and client
├── powers/                   # kirodesk-board Power for Kiro IDE and CLI users
├── scripts/                  # update-board.ps1, sync-kiro-to-board.ps1, owner creation,
│                             # sandbox setup, brand rendering
├── software/                 # Home-node tutorials, install-node.sh and systemd units
├── LICENSE                   # MIT License
├── package.json              # Root workspace scripts
└── README.md
```

Private, git-ignored files at the root (`demo.md`, `demo-app/`, `context.md`, `PrivateRules/`, `.e2e/`) are never committed or quoted in product copy.

`apps/`, `docs/`, `scripts/`, `software/` and `.kiro/` each have a `README.md` index. Update the index when you add, rename or remove an item it lists, including spec task counts.

## Module Ownership Rules

- **One writer per surface:** The edge node owns local disk, workspace files and its run-guard state; Cloud DB owns user accounts, sessions, chat history, board membership, the fleet registry and pairing state.
- **No direct browser-to-node calls:** Traffic flows `Browser -> Next BFF -> Cloud Relay -> Outbound Agent -> Edge API`.
- **Identity comes from the session:** Cloud Relay routes act for the account behind the forwarded session token, never for an id in the request body.
- **Single shared client:** Put shared DTOs and API helpers in `packages/shared` (`@kiro-desk/shared`) rather than duplicating HTTP clients inside `apps/web`.

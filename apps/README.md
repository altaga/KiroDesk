# Applications

KiroDesk is split by where code runs: in the owner's cloud or on the owner's board. A request travels from the browser to the web app, through the Cloud Relay, down the tunnel the board opened, and into the edge service.

Repository overview: [README](../README.md). Agent playbook: [AGENTS.md](../AGENTS.md).

## Cloud side

These two run away from the board. They handle sign-in, board membership, chat history and the relay.

| Folder | Role | Start reading at |
|---|---|---|
| [web](./web/) | Next.js 15 cockpit and same-origin BFF | [bff.ts](./web/src/lib/bff.ts), [DeskShell.tsx](./web/src/features/desk/DeskShell.tsx) |
| [cloud](./cloud/) | Cloud Relay and Cloud DB migrations | [index.ts](./cloud/src/index.ts), [DeviceRelay.ts](./cloud/src/relay/DeviceRelay.ts) |

The web app holds the session in a cookie that browser scripts cannot read. The relay never opens a connection into the owner's network; it only answers the one the board opened.

## Board side

Everything below runs on hardware the owner controls. The workspace, the Kiro sign-in and the guard hooks live here.

| Folder | Role | Start reading at |
|---|---|---|
| [api](./api/) | FastAPI edge service: Kiro runs, approvals, files, telemetry | [main.py](./api/app/main.py), [runner.py](./api/app/kiro/runner.py) |
| [board-agent](./board-agent/) | Outbound WebSocket tunnel | [desk_agent.py](./board-agent/desk_agent.py) |
| [board-node](./board-node/README.md) | Full node in one container | [Dockerfile](./board-node/Dockerfile) |
| [board-emu](./board-emu/) | Local-mode Docker node | [docker-compose.yml](./board-emu/docker-compose.yml) |
| [board-mcp](./board-mcp/) | Read-only board telemetry for Kiro over MCP | [server.py](./board-mcp/server.py) |

## Where the checks live

Safety claims are easiest to verify at the source. Each row names the file that enforces one of them.

| Claim | File |
|---|---|
| Only listed routes reach the board | [web/src/lib/bff.ts](./web/src/lib/bff.ts) |
| Members see only assigned boards | [cloud/src/boards.ts](./cloud/src/boards.ts) |
| Forbidden commands are refused | [api/app/chat/guardrails.py](./api/app/chat/guardrails.py) |
| One approval covers one request | [api/app/kiro/grants.py](./api/app/kiro/grants.py) |
| Unsafe settings are rejected | [api/app/config.py](./api/app/config.py) |

Tests for the edge service and the agent are in [api/tests](./api/tests/). Shared TypeScript types are in [packages/shared](../packages/shared/src/types.ts).

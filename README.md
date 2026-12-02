<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/kirodesk-lockup-dark.svg">
    <img alt="KiroDesk" src="apps/web/public/brand/kirodesk-lockup-light.svg" width="320">
  </picture>
</p>

# KiroDesk: sovereign Kiro, controlled from anywhere

KiroDesk runs Kiro on hardware you own and lets you drive it from your phone or any browser. Your repositories, specs and keys stay on the board, which only dials out, so it needs no open ports and no VPN.

**Humans:** this README. **AI agents:** read [AGENTS.md](./AGENTS.md).

## 🔗 Fast Links

- **LIVE APP:** [kirodesk.vercel.app](https://kirodesk.vercel.app) (sign-in required)
- **RELAY HEALTH:** [Cloudflare Worker `/health`](https://kiro-desk-cloud.example.workers.dev/health)
- **KIRO WORKSPACE:** [`.kiro/`](./.kiro/) with specs, steering, agents, hooks, skills, workflows and MCP
- **KIRO POWER:** [`powers/kirodesk-board`](./powers/kirodesk-board/)
- **FOR AI AGENTS:** [AGENTS.md](./AGENTS.md)

## KiroDesk in 30 seconds

You sign in, pick a board and ask Kiro for something. The request travels through a relay to your board, where headless `kiro-cli` works inside your project and streams every step back. When Kiro needs to change something, you approve or reject that one action from the screen in your hand.

| Cockpit on the evaluation node | Sign-in on a phone |
|---|---|
| ![KiroDesk cockpit connected to a board, showing live CPU, memory, disk and spec progress with four starting actions](docs/images/cockpit-home.png) | <img alt="KiroDesk sign-in screen on a narrow phone viewport" src="docs/images/signin-mobile.png" width="260"> |

The cockpit capture is a real session on a CPU-only cloud node. Processor load, memory, disk space and spec progress are read from that machine, not typed into the interface.

## The problem

Developers want agents, but not at the price of control over their code. In the [2025 Stack Overflow Developer Survey](https://survey.stackoverflow.co/2025/ai), **81.4% of 28,930 responses** agreed that they have concerns about the security and privacy of data when using AI agents.

A hosted agent sandbox asks you to move the repository to someone else's machine. A local terminal agent keeps it home, but ties you to the desk where that terminal is open. KiroDesk keeps the workspace on your hardware and makes it reachable from anywhere.

## What it does

The cockpit covers the daily loop of working with an agent on a remote machine. Everything below acts on the board you selected.

- **Chat with Kiro** in any project on the board, with a live timeline of the tools it uses and the credits each turn costs.
- **Approve per action.** File writes and shell commands Kiro asks for wait for you, and each approval covers only that request.
- **Manage the `.kiro/` workspace:** specs and their progress, steering, custom agents, hooks, skills, workflows, MCP servers and memory.
- **Browse, edit and upload files**, and preview a web app that is running on the board.
- **Sign the board into Kiro from the cockpit** with Builder ID, IAM Identity Center, Google or GitHub, with no API key.
- **See the Kiro plan balance** of the board, including plan and bonus credits.
- **Share boards with a team:** owners invite members and decide which boards each person can use.

## How it works

A request crosses four pieces, and the board is always the one that opens the connection. The diagram follows a turn from the browser to Kiro and back.

```mermaid
flowchart LR
  B["Phone or browser"] -->|"HTTPS, HttpOnly cookie"| W["apps/web<br/>Next.js 15 + same-origin BFF"]
  W --> C["apps/cloud<br/>Worker + D1 + DeviceRelay"]
  A["apps/board-agent"] -->|"outbound WebSocket"| C
  subgraph Board["Your board"]
    A --> E["apps/api<br/>FastAPI"]
    E --> K["kiro-cli headless<br/>specs, steering, hooks, MCP"]
    E -.->|"only with a GPU"| O["Ollama local model"]
  end
```

The relay moves requests and streamed responses, while the work itself happens inside the box labelled as your board. Each piece has a narrow job and a line it does not cross.

| Piece | Owns | Never does |
|---|---|---|
| `apps/web` | Interface, session cookie, CSRF checks, route allowlist | Hand a token to browser JavaScript |
| `apps/cloud` | Accounts, board membership, pairing, chat history, relay | Open a connection into your network |
| `apps/board-agent` | The outbound tunnel to the board's own API | Forward to anything but loopback `/health` and `/api/*` |
| `apps/api` | Kiro runs, approvals, files, telemetry | Run Kiro in a project that lacks the guard hook |

## Built with Kiro, around Kiro

Kiro is the engine of the product: engineering turns run through headless `kiro-cli` with structured streaming output. The repository also carries its own Kiro workspace, and the same assets are what the cockpit lists and runs on a board.

| Kiro feature | In this repository |
|---|---|
| Specs | Eight folders in [`.kiro/specs`](./.kiro/specs/) with requirements, design and tasks |
| Steering | Product, tech, structure, safety and language rules in [`.kiro/steering`](./.kiro/steering/) |
| Hooks | Command and write guard, audit trail and secret scan in [`.kiro/hooks`](./.kiro/hooks/) |
| Custom agents and workflows | `kd-board-ops`, `kd-inspector`, `kd-spec-writer`; board health review, spec to delivery, release gate |
| MCP, skills and a Power | Read-only `board` telemetry server, board triage, spec review, [`kirodesk-board`](./powers/kirodesk-board/) |

Agents are scoped by permission rather than by good intentions. The inspector is denied writes and shell access, and the spec writer may write only inside `.kiro/specs`.

## On-board inference is optional

A board with a GPU can answer light questions on a local Ollama model without spending Kiro credits. A machine without one, such as the evaluation node, detects that and sends every turn to Kiro, and the Local option disappears from the interface.

The same rule is enforced on the server, so hiding the control is not the only barrier. A request for local inference on such a board is refused with `LOCAL_INFERENCE_DISABLED`.

## Safety

Control of a remote machine is the risky part, so the checks sit in code. These are the ones that matter most.

> [!IMPORTANT]
> Shell approvals are switched off by default on a board. A guard hook blocks destructive, privileged and secret-reading commands before they run, and commands it forbids are never offered for approval.

Sessions live in a `__Host-` cookie that scripts cannot read, and state-changing requests must pass origin checks. Members see only the boards assigned to them, and any other board answers `404`.

## What leaves the board

Sovereignty claims should be exact. Code, specs, keys and `.kiro/` stay on the board.

Chat history (prompts, answers and tool timelines), accounts and board membership are stored in the owner's Cloudflare D1, and traffic passes through the owner's Worker and web app. In Kiro mode, prompts and the files Kiro reads are sent to Kiro's models.

## Working now

The table lists what was checked on 2026-12-02 and where the evidence lives. Anything not listed here should not be assumed.

| Capability | Evidence |
|---|---|
| Hosted app, relay and an online CPU-only node | [Live app](https://kirodesk.vercel.app), capture above |
| A real Kiro turn on that node using file reads only | Run on the node: 19 s, 0.67 credits |
| Edge API and board agent tests | 269 passed, 3 skipped ([`apps/api/tests`](./apps/api/tests/)) |
| Web and Worker type checks | Both clean |

## Roadmap

Eight specs track the work, and their task lists still have open items. The largest planned change is [board chat storage](./.kiro/specs/board-chat-storage/), which moves chat history from D1 onto the board and is **not implemented yet**.

## Code map

Each plane has its own folder, so a claim above can be traced to its source.

| Path | What it holds |
|---|---|
| [`apps/web`](./apps/web/) | Cockpit and backend-for-frontend |
| [`apps/cloud`](./apps/cloud/) | Worker, D1 migrations, relay Durable Object |
| [`apps/api`](./apps/api/), [`apps/board-agent`](./apps/board-agent/) | Edge service and outbound agent |
| [`apps/board-node`](./apps/board-node/) | Self-contained node container (notes inside) |
| [`apps/board-mcp`](./apps/board-mcp/), [`powers`](./powers/) | Board telemetry MCP server and Kiro Power |
| [`docs`](./docs/) | [Edge notes](./docs/EDGE_SETUP.md), [brand](./docs/BRAND.md), [Kiro tooling research](./docs/KIRO_TOOLS.md) |

## Third-party technology

KiroDesk builds on Kiro CLI, Next.js and React, FastAPI, Cloudflare Workers, D1 and Durable Objects, Vercel, Playwright, bubblewrap and, on GPU boards, Ollama. Kiro and the other names belong to their owners.

## License

[MIT](./LICENSE).

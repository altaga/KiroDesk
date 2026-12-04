<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/kirodesk-lockup-dark.svg">
    <img alt="KiroDesk" src="apps/web/public/brand/kirodesk-lockup-light.svg" width="320">
  </picture>
</p>

# KiroDesk: sovereign Kiro, controlled from anywhere

KiroDesk runs Kiro on hardware you own and lets you drive it from your phone or any browser. Your repositories, specs and keys stay on the board, which only dials out, so it needs no open ports and no VPN.

It extends Kiro rather than replacing it. Kiro's cloud agents run in Kiro's cloud; KiroDesk adds a way to drive the same Kiro on a machine you own, with no KiroDesk subscription. See [Extending Kiro](#extending-kiro-not-replacing-it).

**Humans:** this README. **AI agents:** read [AGENTS.md](./AGENTS.md).

<p align="center">
  <img src="docs/images/cockpit-home.png" alt="KiroDesk cockpit connected to a board, showing online status, CPU load, memory, free disk, spec progress and four starting actions" width="100%">
</p>

The screen above is the cockpit talking to a real node, and every figure in the status row was read from it. Unless noted otherwise, the screen captures in this page were taken on 2026-12-02 from a node container on a development machine with no Kiro account signed in yet, hence the sign-in banner.

## 🔗 Fast Links

- **LIVE APP:** [kirodesk.vercel.app](https://kirodesk.vercel.app) (sign-in required)
- **KIRO WORKSPACE:** [`.kiro/`](./.kiro/) with specs, steering, agents, hooks, skills, workflows and MCP
- **KIRO POWER:** [`powers/kirodesk-board`](./powers/kirodesk-board/)
- **FOR AI AGENTS:** [AGENTS.md](./AGENTS.md)

## 🧭 For judges

If you have a few minutes, follow the table from top to bottom. Each row ends in committed code or a document you can open here.

| You want to check | Open |
|---|---|
| How Kiro was used to build it | [Kiro workspace index](./.kiro/README.md) |
| How the product drives Kiro | [Edge Kiro engine](./apps/api/app/kiro/) and [Built with Kiro](#built-with-kiro-around-kiro) |
| That control of a board is safe | [Safety in layers](#safety-in-layers) and [where the checks live](./apps/README.md#where-the-checks-live) |
| What is verified and what is not | [Working now](#working-now) and [Roadmap](#roadmap) |

The idea behind it is short: [the problem](#the-problem), then [what leaves the board](#what-leaves-the-board).

## KiroDesk in 30 seconds

| 1. Sign in | 2. Pick a board | 3. Ask Kiro |
|---|---|---|
| Your KiroDesk account opens the cockpit from any browser. | Each board is your own machine, with its own Kiro account. | Headless `kiro-cli` works inside your project and you approve changes. |

The same flow works on a laptop or a phone. The next two captures show the first moments on a narrow screen.

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/images/signin-mobile.png" alt="KiroDesk sign-in on a phone: headline, then a single sign-in form" width="240"><br><sub>Sign in</sub></td>
    <td align="center" width="33%"><img src="docs/images/home-mobile.png" alt="KiroDesk home on a phone with board status and starting actions" width="240"><br><sub>Board status and actions</sub></td>
    <td align="center" width="33%"><img src="docs/images/menu-mobile.png" alt="KiroDesk navigation drawer on a phone listing the workspace sections" width="240"><br><sub>The whole workspace</sub></td>
  </tr>
</table>

## The problem

Developers want agents, but not at the price of control over their code. In the [2025 Stack Overflow Developer Survey](https://survey.stackoverflow.co/2025/ai), **81.4% of 28,930 responses** agreed that they have concerns about the security and privacy of data when using AI agents.

| Today's option | What you give up |
|---|---|
| Hosted agent sandbox | Your repository moves to someone else's machine |
| Local terminal agent | You are tied to the desk where the terminal is open |
| **KiroDesk** | The workspace stays on your hardware and travels with your browser |

## Extending Kiro, not replacing it

Kiro already offers several ways to work: the IDE, the CLI, [Kiro Crew](https://kiro.dev/crew/) (an open-source AI workspace) and Kiro Web, which delegates tasks to Kiro running in the cloud. KiroDesk does not compete with them. It focuses on one case: driving Kiro on your own board from any browser, with team access and approvals.

| | Kiro Web (Kiro's cloud) | KiroDesk (your board) |
|---|---|---|
| Where the agent runs | In Kiro's cloud sandbox | On a machine you own |
| Where the workspace lives | In the cloud session | On the board: code, specs, keys and `.kiro/` |
| Plan needed | Pro, Pro+, Pro Max or Power ([Kiro docs](https://kiro.dev/docs/web/)) | None for KiroDesk itself. A free Kiro account can be signed in on the board |
| Reading your own hardware | Not built in: tasks run in a managed sandbox | The `board` MCP gives Kiro live telemetry, services and logs |
| How you control it | Browser at app.kiro.dev | Phone or any browser, through an outbound-only relay, with an approval queue for the writes and shell commands Kiro asks for |
| Best at | Pull requests and delegated tasks without hardware of your own | Keeping the work on your machine and letting Kiro inspect it |

What you add on top of Kiro with KiroDesk:

- Your code, specs, keys and `.kiro/` stay on your own machine.
- Kiro can read the device it runs on: telemetry, services and logs.
- No inbound port, no VPN and no KiroDesk subscription. KiroDesk sets no credit limit of its own; the Kiro account signed in on the board pays, and that plan's limit applies. The Kiro Free tier has 50 credits ([Kiro billing](https://kiro.dev/docs/billing/)), so heavy work will need a paid plan.
- Writes and shell commands that Kiro asks for wait for your approval, behind guard hooks. Shell approvals stay off until the board's owner turns them on.
- On a board with a GPU, light questions can run on a local model for zero credits.

You still need a board or a machine with Docker, and a cloud to pair with. Prompts and the files Kiro reads still go to Kiro's models (see [What leaves the board](#what-leaves-the-board)).

## Your boards

A board is any machine of yours that runs the KiroDesk node. It can be a small computer that sits on your desk, while you work from another device.

<p align="center">
  <img src="docs/images/hardware.png" alt="Single-board computer in a blue enclosure with the KiroDesk mark, next to a laptop showing the KiroDesk sign-in page" width="100%">
</p>

The photo shows an enclosure carrying the KiroDesk mark beside a laptop on the hosted sign-in page. Inside the cockpit, the board list shows which boards are online, and each one has its own projects.

<p align="center">
  <img src="docs/images/boards.png" alt="Board switcher open in the sidebar, showing one online board and its project selector" width="100%">
</p>

Adding a board is a five-step guided flow inside the cockpit. It finds the board, names it, pairs it, signs it in to Kiro and hands you a first chat.

<p align="center">
  <img src="docs/images/add-board.png" alt="Add board wizard at step one of five, Discover your board, with a how it works column" width="100%">
</p>

## Run your own node

Anyone can run a node at home. Pick your hardware, follow its tutorial, and the node dials out to the relay, so you open no port on your router. Code, specs, keys and `.kiro/` stay on your machine.

| Hardware | Tutorial |
|---|---|
| Docker on any PC or VM (x86_64 or aarch64) | [software/docker](./software/docker/TUTORIAL.md) |
| Raspberry Pi 4 or 5, 64-bit Raspberry Pi OS | [software/raspberry-pi](./software/raspberry-pi/TUTORIAL.md) |
| NVIDIA Jetson Orin Nano or newer, JetPack 6 | [software/jetson](./software/jetson/TUTORIAL.md) |

The original Jetson Nano (Ubuntu 18.04) cannot run `kiro-cli`, which needs glibc 2.34 or newer.

**Docker, the shortest route**

```bash
cd apps/board-node
cp .env.example .env     # set KIRODESK_OPERATOR_TOKEN, CLOUD_URL and PAIRING_CODE
docker compose up -d --build
```

**Raspberry Pi or Jetson**

```bash
sudo ./software/install-node.sh            # add --ollama on a Jetson, --sandbox for Kiro's sandbox
sudo -u kirodesk /opt/kiro-desk/.venv/bin/python /opt/kiro-desk/apps/board-agent/desk_agent.py \
  --pair KD-XXXX-XXXX --cloud-url https://<your-cloud-origin> --env-file /etc/kiro-desk/agent.env
sudo systemctl enable --now kirodesk-agent
```

Get the `KD-XXXX-XXXX` code from **Boards, Add board** in the cockpit (valid 15 minutes). Then sign in to Kiro from the board panel. The folder [`software`](./software/) has no pre-built OS images: you flash the stock OS and the installer turns it into a node. To update a node, pull the repository and run the same install step again; it keeps your pairing and Kiro login.

## Each board has its own Kiro account

Your KiroDesk login says who you are. The Kiro sign-in belongs to the board, so every run on it uses that account's credits, and two boards can use two different accounts.

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/images/kiro-signin.png" alt="Sign in to Kiro dialog with a single Sign in with Kiro button and a link for AWS Builder ID or an organization" width="100%"><br><sub>One button to Kiro's own page</sub></td>
    <td align="center" width="50%"><img src="docs/images/kiro-code.png" alt="Device code sign-in with an eight character code, steps and a waiting indicator" width="100%"><br><sub>Builder ID or organization: confirm a code</sub></td>
  </tr>
</table>

No API key is involved, and the Kiro tokens stay on the board. Google and GitHub are chosen on Kiro's page, and the resulting localhost address is pasted back so the board can finish.

## Approvals you can trust

Writes and shell commands that Kiro asks for wait in a queue, and one approval covers one request. A guardrail check runs first, so a forbidden command is refused instead of offered.

<table>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/images/approval-pending.png" alt="Approval queue with a pending run of systemctl restart nginx and Approve and Reject buttons" width="320"><br><sub>A request waits for you</sub></td>
    <td align="center" valign="top" width="50%"><img src="docs/images/approval-blocked.png" alt="Guardrail check refusing rm -rf / with the rule name root_recursive_delete" width="320"><br><sub><code>rm -rf /</code> never reaches the queue</sub></td>
  </tr>
</table>

Both requests above were entered through the cockpit's guardrail check. The same queue and rules apply to the actions Kiro raises during a run.

<p align="center">
  <img src="docs/images/approvals-mobile.png" alt="Approval request on a phone with Approve and Reject buttons" width="260">
</p>

The phone shows the same request with the same two choices, so a run does not stall because you left your desk.

> [!IMPORTANT]
> Shell approvals are switched off by default on a board. Turning them on is a decision the owner makes on that machine.

## The Kiro workspace, live

The cockpit reads the project's `.kiro/` folder from the board. Spec progress and workflows are one tap away, on a desk or in your pocket.

<table>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/images/specs-panel.png" alt="Spec progress list with task counts per spec, followed by runnable workflows" width="320"><br><sub>Specs and workflows</sub></td>
    <td align="center" valign="top" width="50%"><img src="docs/images/specs-mobile.png" alt="The same spec progress and workflows on a phone" width="260"><br><sub>The same panel on a phone</sub></td>
  </tr>
</table>

The numbers are this repository's real task lists as they stood at capture time, open items included. Agents and steering files can be created and edited from the same place.

<table>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/images/agents.png" alt="Agents dialog listing five custom agents with their scopes and edit controls" width="100%"><br><sub>Custom agents</sub></td>
    <td align="center" valign="top" width="50%"><img src="docs/images/steering.png" alt="Project files dialog with tabs for steering, skills, hooks and workflows, listing six steering files" width="100%"><br><sub>Steering, skills, hooks, workflows</sub></td>
  </tr>
</table>

MCP servers are managed per project too. This repository ships a read-only `board` server that gives Kiro the machine's telemetry.

<p align="center">
  <img src="docs/images/tool-servers.png" alt="Tool servers dialog with the board MCP server switched on and a form to add a remote server" width="560">
</p>

## Files on the board

You can browse the project, open a file, edit it, upload and download. The project stays on the board, and a file travels through the relay when you open or transfer it.

<p align="center">
  <img src="docs/images/files.png" alt="Files panel listing the project tree with AGENTS.md open in an editor" width="100%">
</p>

The same panel can show a web app that is running on the board's loopback address. That lets you check what Kiro built without exposing a port.

<p align="center">
  <img src="docs/images/demo-fix.png" alt="Before and after of a React app in the KiroDesk app preview: a crashed dashboard with a TypeError, then the working dashboard after Kiro fixed it" width="100%">
</p>

This pair is composed from frames of the demo on a board named KiroFriend, not from the node container. The preview first shows the dashboard crashed on a `TypeError`, then drawing again after Kiro's fix.

## Teams

Owners invite people with single-use codes and decide which boards each person can use. A member who asks for another board receives `404`.

<p align="center">
  <img src="docs/images/team.png" alt="Team dialog with a create invitation button and the owner account listed" width="480">
</p>

## How it works

A request crosses four pieces, and the board is always the one that opens the connection. The diagram follows a turn from the browser to Kiro and back.

```mermaid
flowchart LR
  B["Phone or browser"] -->|"HTTPS, HttpOnly cookie"| W["apps/web<br/>Next.js 15 + same-origin BFF"]
  W --> C["apps/cloud<br/>Cloud Relay + Cloud DB"]
  A["apps/board-agent"] -->|"outbound WebSocket"| C
  subgraph Board["Your board"]
    A --> E["apps/api<br/>FastAPI"]
    E --> K["kiro-cli headless<br/>specs, steering, hooks, MCP"]
    E -.->|"only with a GPU"| O["Ollama local model"]
  end
```

The relay moves requests and streamed responses, while the work happens inside the box labelled as your board. Each piece has a narrow job and a line it does not cross.

| Piece | Owns | Never does |
|---|---|---|
| `apps/web` | Interface, session cookie, CSRF checks, route allowlist | Hand a token to browser JavaScript |
| `apps/cloud` | Accounts, board membership, pairing, chat history, relay | Open a connection into your network |
| `apps/board-agent` | The outbound tunnel to the board's own API | Forward to anything but loopback `/health` and `/api/*` |
| `apps/api` | Kiro runs, approvals, files, telemetry | Run Kiro in a project that lacks the guard hook |

## Built with Kiro, around Kiro

Kiro is the engine of the product: engineering turns run through headless `kiro-cli` with structured streaming output. The repository carries its own Kiro workspace, and those are the assets you saw in the cockpit.

| Kiro feature | In this repository |
|---|---|
| Specs | Nine folders in [`.kiro/specs`](./.kiro/specs/) with requirements, design and tasks |
| Steering | Product, tech, structure, safety and language rules in [`.kiro/steering`](./.kiro/steering/) |
| Hooks | Command guard, write guard, audit trail and secret scan in [`.kiro/hooks`](./.kiro/hooks/) |
| Custom agents and workflows | `kd-board-ops`, `kd-inspector`, `kd-spec-writer`, `kd-fixer`; board health review, spec to delivery, release gate, bug fix |
| MCP, skills and a Power | Read-only `board` server, four skills, [`kirodesk-board`](./powers/kirodesk-board/) |

Agents are scoped by permission rather than by good intentions. The inspector is denied writes and shell access, the spec writer may write only inside `.kiro/specs`, and the fixer asks before every write.

## On-board inference is optional

A board with a GPU can answer light questions on a local Ollama model without spending Kiro credits. A machine without one detects that, sends every turn to Kiro and removes the Local option from the interface.

The server enforces the same rule, so hiding the control is not the only barrier. A request for local inference on such a board is refused with `LOCAL_INFERENCE_DISABLED`.

## Safety in layers

Control of a remote machine is the risky part, so the checks sit in code. There is one at each step of the way to your board.

| Layer | Check |
|---|---|
| Browser | Session in a `__Host-` cookie that scripts cannot read; origin checks on every change |
| Web app | Only an explicit list of routes is forwarded to the board |
| Relay | Members reach assigned boards only; repeated failed logins lock |
| Board | Read-only tool trust by default (`fs_read`, `grep`, `glob`) |
| Hooks | Destructive, privileged and secret-reading commands are blocked before they run |

## What leaves the board

Sovereignty claims should be exact. Code, specs, keys and `.kiro/` stay on the board.

Chat history (prompts, answers and tool timelines), accounts and board membership are stored in the owner's Cloud DB, and traffic passes through the owner's Cloud Relay and web app. In Kiro mode, prompts and the files Kiro reads are sent to Kiro's models.

## Working now

The table lists what was checked on 2026-12-02 and where the evidence lives. Anything not listed here should not be assumed.

| Capability | Evidence |
|---|---|
| Hosted app and an online CPU-only cloud node | [Live app](https://kirodesk.vercel.app) |
| A real Kiro turn on that node using file reads only | Run on the node: 19 s, 0.67 credits |
| Cockpit screens in this page | Captured from a real node container; the before-and-after pair comes from the demo |
| Edge API and board agent tests | 269 passed, 3 skipped ([`apps/api/tests`](./apps/api/tests/)) |
| Web and Cloud Relay type checks | Both clean |

## Roadmap

Nine specs track the work, and their task lists still have open items. The largest planned change is [board chat storage](./.kiro/specs/board-chat-storage/), which moves chat history from Cloud DB onto the board and is **not implemented yet**.

## Code map

Each plane has its own folder, so a claim above can be traced to its source.

| Path | What it holds |
|---|---|
| [`apps`](./apps/README.md) | Index of all applications and where each check lives |
| [`apps/web`](./apps/web/) | Cockpit and backend-for-frontend |
| [`apps/cloud`](./apps/cloud/) | Cloud Relay and Cloud DB migrations |
| [`apps/api`](./apps/api/), [`apps/board-agent`](./apps/board-agent/) | Edge service and outbound agent |
| [`apps/board-node`](./apps/board-node/) | Self-contained node container |
| [`software`](./software/) | Home-node tutorials (Jetson, Raspberry Pi, Docker) and the aarch64 installer |
| [`apps/board-mcp`](./apps/board-mcp/), [`powers`](./powers/) | Board telemetry MCP server and Kiro Power |
| [`docs`](./docs/) | [Edge notes](./docs/EDGE_SETUP.md), [brand](./docs/BRAND.md), [Kiro tooling research](./docs/KIRO_TOOLS.md) |
| [`.kiro`](./.kiro/README.md), [`scripts`](./scripts/README.md) | Kiro workspace and maintenance scripts |

## Third-party technology

KiroDesk builds on Kiro CLI, Next.js and React, FastAPI, Vercel, Playwright, bubblewrap and, on GPU boards, Ollama. Kiro and the other names belong to their owners.

## License

[MIT](./LICENSE).

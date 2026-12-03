# The KiroDesk Kiro workspace

This folder is the Kiro workspace that KiroDesk was built with, and the one the cockpit reads from a board. The index below lets a person or an agent reach any asset in one step.

Repository overview: [README](../README.md). Agent playbook: [AGENTS.md](../AGENTS.md).

## Specs

Each spec folder holds `requirements.md`, `design.md` and `tasks.md`, in the format set by [specs.md](./steering/specs.md). The counts are tasks checked off on 2026-12-02, so the open items are visible too.

| Spec | Scope | Tasks done |
|---|---|---|
| [kiro-engine](./specs/kiro-engine/requirements.md) | Engine backends, progress events, single-use approvals | 12 / 20 |
| [hybrid-router-and-approvals](./specs/hybrid-router-and-approvals/requirements.md) | Router, guardrails, approvals, edge surface | 17 / 28 |
| [operator-cockpit-web](./specs/operator-cockpit-web/requirements.md) | Browser cockpit and same-origin BFF | 7 / 18 |
| [outbound-relay-and-agent](./specs/outbound-relay-and-agent/requirements.md) | Cloud Relay, board agent, node emulator | 12 / 23 |
| [board-lifecycle](./specs/board-lifecycle/requirements.md) | Discovery, naming, pairing, removal | 15 / 28 |
| [board-kiro-login](./specs/board-kiro-login/requirements.md) | Kiro sign-in that belongs to each board | 16 / 28 |
| [workspace-files-and-preview](./specs/workspace-files-and-preview/requirements.md) | File management and app preview | 10 / 14 |
| [security-hardening](./specs/security-hardening/requirements.md) | Gaps found by auditing the product's promises | 34 / 37 |
| [board-chat-storage](./specs/board-chat-storage/requirements.md) | Chat history moved onto the board (**planned, not implemented**) | 0 / 32 |

Requirements carry status tags such as built, tested or open. Read the matching `tasks.md` before treating a requirement as finished.

## Steering

Steering files give Kiro its standing context. Some load on every turn, and others only when a matching file is in play.

| File | Loads | Content |
|---|---|---|
| [product.md](./steering/product.md) | Always | What the product is and promises |
| [structure.md](./steering/structure.md), [tech.md](./steering/tech.md) | Always | Monorepo layout and stack |
| [language.md](./steering/language.md), [reading-files.md](./steering/reading-files.md) | Always | English only; read with file tools |
| [operator-safety.md](./steering/operator-safety.md) | Backend files | Safety rules for code that controls a board |
| [specs.md](./steering/specs.md) | Spec files | EARS format, status tags, coverage table |

## Agents, workflows and skills

Custom agents are scoped by permission. Agents named `kd-*` are for people, and `wf-*` agents exist only as steps inside a workflow.

| Agent | What it may do |
|---|---|
| [kd-board-ops](./agents/kd-board-ops.json) | Read board telemetry |
| [kd-inspector](./agents/kd-inspector.json) | Read the workspace |
| [kd-spec-writer](./agents/kd-spec-writer.json) | Write only under `.kiro/specs` |
| [kd-fixer](./agents/kd-fixer.json) | Fix bugs; every write asks, no shell |
| [wf-planner](./agents/wf-planner.json), [wf-design-reviewer](./agents/wf-design-reviewer.json) | Read-only planning and review |

Workflows chain those agents, and skills package a repeatable procedure that Kiro activates when a request matches. Both can be opened from the cockpit.

| Workflow | Shape |
|---|---|
| [board-health-review](./workflows/board-health-review.workflow.json) | Two specialists in parallel, then a lead |
| [spec-to-delivery](./workflows/spec-to-delivery.workflow.json) | Draft, design review loop, task breakdown, stop for the operator |
| [release-gate](./workflows/release-gate.workflow.json) | Security, correctness and accessibility in parallel, then a verdict |
| [bug-fix](./workflows/bug-fix.workflow.json) | Inspect, fix, review |

The four skills are [board-triage](./skills/board-triage/SKILL.md), [spec-review](./skills/spec-review/SKILL.md), [release-gate](./skills/release-gate/SKILL.md) and [bug-fix](./skills/bug-fix/SKILL.md).

## Hooks and settings

[security-guard.json](./hooks/security-guard.json) is the contract between Kiro and the guard scripts. The board refuses a Kiro run in a workspace that lacks the pre-tool guard.

| Event | Script | Effect |
|---|---|---|
| Before a tool runs | [guard.py](./hooks/guard.py) | Blocks dangerous shell commands and protected writes |
| After a tool runs | [audit.py](./hooks/audit.py) | Keeps an audit trail |
| After a file is saved | [secret_scan.py](./hooks/secret_scan.py) | Scans for secrets |

[settings/mcp.json](./settings/mcp.json) registers the read-only `board` MCP server from [`apps/board-mcp`](../apps/board-mcp/server.py), and [settings/cli.json](./settings/cli.json) switches workflows on. The same server ships to other Kiro users as the [kirodesk-board Power](../powers/kirodesk-board/README.md).

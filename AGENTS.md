# KiroDesk agent guide

KiroDesk is an upgrade of Kiro for data sovereignty: it runs Kiro on edge boards you own and lets you drive it from your phone or any browser.

- Product, tech and structure steering live in `.kiro/steering/`. Safety rules for backend code are in `.kiro/steering/operator-safety.md`.
- Specs are in `.kiro/specs/<name>/` (requirements, design, tasks). Update `tasks.md` as work completes.
- Custom agents: `kd-board-ops` (read-only board telemetry), `kd-inspector` (read-only workspace), `kd-spec-writer` (specs only).
- Workflows in `.kiro/workflows/`: `board-health-review`, `spec-to-delivery`, `release-gate`.
- Skills in `.kiro/skills/`: `board-triage`, `spec-review`, `release-gate`.
- Hooks in `.kiro/hooks/` block dangerous shell commands and protected writes, keep an audit trail and scan saved files for secrets. Do not edit them from an agent session.
- Run `npx tsc --noEmit` in `apps/web` and `pytest` in `apps/api` before declaring work done.
- Always answer and write in English: the product, its specs and its reports are English-only.

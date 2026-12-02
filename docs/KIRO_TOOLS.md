# Kiro: everything available to a developer today

Research snapshot taken on 2026-11-23 from kiro.dev docs, the Kiro Crew repository and the `kirodotdev` GitHub organisation.
Anything marked **[unconfirmed]** was not on a page we read. Names, flags and paths are copied as published; check the linked page before depending on one.

Surfaces: **IDE**, **CLI** (`kiro-cli`), **Web** (app.kiro.dev), **Mobile**, **VS Code extension**, **Crew** (separate open-source product).

---

## 1. Products at a glance

| Product | What it is | Where it runs | Docs |
|---|---|---|---|
| Kiro IDE | Agentic IDE (VS Code based) with specs, hooks, steering, Agent Focus Mode, remote SSH / dev containers (IDE 1.5.11) | Your machine | https://kiro.dev/docs/ |
| Kiro for VS Code | Extension: the same agent inside stock VS Code (1.5.0, VS Code 1.145+) | Your machine | https://kiro.dev/docs/extensions/vscode/ |
| Kiro CLI | Terminal agent, single `kiro-cli` binary since 3.0.0; V3 harness is the default | Your machine / CI / SSH | https://kiro.dev/docs/cli/ |
| Kiro Web | Hosted cloud agent: sandbox per task, clones repos, opens PRs/MRs, scheduled tasks | Kiro cloud | https://kiro.dev/docs/web/setup/ |
| Kiro Mobile | Android 10+ / iOS 26+ client for cloud sessions | Phone | https://kiro.dev/docs/mobile/setup/ |
| Cloud sessions | One cloud agent session you can attach to from Web, Mobile, IDE and CLI | Kiro cloud | https://kiro.dev/docs/cloud-sessions/ |
| Kiro Crew | Open-source (Apache-2.0) persistent agent gateway: memory, cron, subagents, channels, dashboard. Drives `kiro-cli` over ACP | Your machine, container or remote host | https://kiro.dev/docs/crew/ |
| Powers | Installable bundles of MCP tools + skills + guidance, activated by keywords | IDE, Web, Mobile, CLI V3 | https://kiro.dev/docs/powers/ |

Open standards Kiro builds on: **ACP** (Agent Client Protocol), **MCP**, **AGENTS.md**, **Agent Skills (SKILL.md)**, **Agent Plugins** (powers format, https://agent-plugins.org/).

---

## 2. Spec-driven development

Source: https://kiro.dev/docs/specs/

- **Feature spec** → `requirements.md`, `design.md`, `tasks.md`. **Bugfix spec** → `bugfix.md`, `design.md`, `tasks.md` (current / expected / unchanged behaviour).
- Variants: **Requirements-First**, **Design-First**, **Quick Spec** (skips approval gates), **Plan mode**.
- **EARS** requirement template (the one the docs show): `WHEN [condition] THE SYSTEM SHALL [behaviour]`. Other EARS keywords are **[unconfirmed]**.
- **Analyze Requirements** (IDE, CLI): checks inconsistencies, ambiguities, conflicts, unstated assumptions, missing edge cases. Feature specs only.
- **Correctness / property-based testing** (IDE only): properties are extracted from EARS requirements, linked to tasks, run as hundreds of generated cases with shrinking on failure. No PBT library is named.
- **Parallel task execution**: tasks form a dependency graph and run in "waves" (waves in sequence, tasks in a wave in parallel). IDE, CLI, Web, Mobile.
- **Markdown Review**: comment on exact passages and send them back to Kiro.
- CLI: `kiro-cli chat --mode spec`, `/spec new|run|view|analyze_requirements`, `/plan`.
- Pre/Post Task Execution hooks fire around each spec task.

## 3. Steering

Source: https://kiro.dev/docs/steering/

- Locations: workspace `.kiro/steering/`, global `~/.kiro/steering/` (workspace wins). Team steering can be pushed via MDM / Group Policy.
- Foundation files: `product.md`, `tech.md`, `structure.md`.
- Inclusion modes via YAML front matter: `always` (default), `fileMatch` (`fileMatchPattern`, string or array), `manual` (`#<name>` in chat, also a slash command), `auto` (`name` + `description`, matched against the request). CLI V1/V2 only auto-load `always`.
- References: `#[[file:<path>]]` (line ranges `:<n>` or `:<a>-<b>`), `#[[folder:<path>]]`.
- **AGENTS.md** is always included (root, `~/.kiro/steering/`, and subdirectories); no inclusion modes.
- Custom agents do **not** get steering automatically: add `"resources": ["file://.kiro/steering/**/*.md"]`.

## 4. Hooks

Sources: https://kiro.dev/docs/hooks/ , /hooks/types/ , /hooks/actions/

- Files: workspace `.kiro/hooks/<id>.json`, global `~/.kiro/hooks/` (CLI V3). Both run.
- Schema `version: "v1"`; each hook has `name`, `trigger` (PascalCase), optional `matcher`, `action` (`type: "command"` with `command`, or `type: "agent"` with `prompt`), `timeout` (s, default 60, `0` disables), `enabled`, and `confirm` (Stop command hooks).
- Inline `hooks` arrays also exist in custom agent configs.
- **Triggers:** Prompt Submit, Agent Stop, Session Start (CLI 2.x name `agentSpawn`), Session End (CLI V3), Pre Compaction / Post Compaction (`PreCompact`/`PostCompact`, CLI 3.1.0+), **Pre Tool Use** (can block; can rewrite input with `hookSpecificOutput.updatedInput`, IDE 1.4.236+, CLI 3.4.0+), **Permission Request** (command actions only, returns allow/deny), Post Tool Use, File Create, File Save, File Delete, Pre Task Execution, Post Task Execution, Manual (Web), legacy `userTriggered`.
- Tool matchers: tool ID, category (`read`, `write`, `shell`, `web`, `spec`), `@mcp`, `@powers`, `@builtin`, `@<server>`, `@<server>/<tool>`, regex or `*`/`?`.
- Shell action: exit 0 → stdout into context; non-zero → stderr to the agent; on Pre Tool Use / Prompt Submit a non-zero exit blocks. Hook exit code `2` (PreToolUse) blocks and returns stderr to the model.
- Agent-prompt actions consume credits.
- CLI 2.x migration: `/upgrade-agent`; IDE 0.x → 1.0: https://kiro.dev/docs/ide/whats-new-v1/hooks/

## 5. Custom agents

Sources: https://kiro.dev/docs/custom-agents/ , /creating/ , /configuration-reference/ , /subagents/

- Files: `.kiro/agents/<name>.json|.md` (workspace, shared via git, needs a trusted workspace) or `~/.kiro/agents/` (global; IDE + CLI only). Workspace wins on a name clash. Nested folders become `team/planner`. `KIRO_AGENT_CONFIG_DIR` overrides the global scan.
- Markdown form: YAML front matter = config, body = system prompt.
- **Fields:** `name`, `description`, `prompt` (inline or `file://`), `tools`, `excludedTools`, `permissions.rules[]`, `resources`, `hooks[]`, `mcpServers`, `includeMcpJson`, `includePowers`, `model`, `welcomeMessage`. Legacy CLI 2.x: `allowedTools`, `toolsSettings`, `toolAliases`, `keyboardShortcut` (convert with `/upgrade-agent`).
- `tools` selectors: built-in names, `@server`, `@server/tool`, `@builtin`, `@mcp`, `*`, category tags (`read`, `write`, `shell`, `web`, `subagent`).
- `resources`: `file://` and `skill://` globs, or `{type:"knowledgeBase", source, name, indexType: "best"|"fast", autoUpdate}`. Limits (CLI 3.1.0+): 32 files, 100,000 chars total, 50,000 per file.
- `mcpServers` entry keys: `command`/`args`/`env` (local), `url`/`headers` (remote), `timeout` (default 60000 ms), `requestTimeout` (default 120000 ms), `oauth{clientId,redirectUri}`, `oauthScopes`.
- **Permission rule:** `{capability, match[], exclude[], effect}`; effects `allow`, `ask`, `deny`.
- **Subagents:** an orchestrator needs `subagent` in `tools` (or `@builtin`); restrict with `subagent/<name>`. Built-ins: context gathering, general purpose, validation, introspect. Stricter of parent and child permissions wins; in headless runs `ask` becomes deny. Task DAGs / review loops use `target`, `trigger` (≥4 chars), `max_iterations` (1–10).
- CLI: `kiro-cli agent list|create|edit|validate --path|migrate|set-default`; chat `--agent <name>` (exit code 4 if missing).

## 6. Permissions

Source: https://kiro.dev/docs/permissions/

- Capabilities: `fs_read`, `fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, `subagent`, `skill`, `power`, `context`, `diagnostics`, `sandbox_network`; meta `all`, `builtin`, `filesystem`.
- Priority: `deny` > `ask` > `allow` > `evaluate` (no precedence between scopes: most restrictive wins). Shell commands are parsed; compound commands are checked per part. fs globs: `*`, `**`, `{a,b}`, `[abc]`; shell/web/MCP globs: `*` only.
- Scopes: Kiro (hard-coded), administration (`managed-settings.json`), user `~/.kiro/settings/permissions.yaml`, workspace `~/.kiro/workspace-roots/<hash>/permissions.yaml` (stored outside the repo so a clone cannot inject rules), agent, session.
- Hard-coded: always deny writes to `~/.kiro/settings/`, `.kiro/settings/`, `.kiroignore`, power MCP configs, state stores; always ask for `.git/**`, `.vscode/**`, `.kiro/{agents,hooks,workflows,powers}`.
- **Modes (IDE/CLI):** *Supervised*, *Accept file changes* (formerly Autopilot), *Approve for me* (a model judges uncovered actions; actions are marked "Approved for you"). Setting `kiroAgent.agentAutonomy`.
- **Presets** (`_meta.kiro.policyPreset`): `allow-all`, `edit-workspace`, `read-workspace`, `read-all`, `read-only-shell`, `dev-shell`, `approve-for-me`.
- Workspace trust: first launch asks; `--trust-workspace` trusts one launch only.

## 7. Built-in tools (V3 catalog)

Source: https://kiro.dev/docs/tools/

`read_file`, `list_directory`, `file_search` (was `glob`), `grep_search` (was `grep`), `code` (AST/LSP, CLI), `fs_write` (was `write`), `fs_append`, `str_replace`, `delete_file`, `execute_bash` / `execute_pwsh` (was `shell`), `control_bash_process`, `get_process_output`, `list_processes` (IDE), `remote_web_search`, `web_fetch`, `invoke_sub_agent`, `disclose_context`, `introspect`, `knowledge` (experimental, CLI), `createHook`, `kiro_powers`.
Legacy CLI 2.x only: `session`, `tool_search`, `thinking`, `use_aws`, `delegate`, `task`/`todo`, `goal`.
Web fetch limits: 10 MB, 30 s, text/HTML. Admins can disable web tools.

## 8. MCP

Sources: https://kiro.dev/docs/mcp/ , /mcp/configuration/ , /mcp/tool-search/ , /mcp/registry/

- Config: workspace `.kiro/settings/mcp.json`, user `~/.kiro/settings/mcp.json` (workspace wins), agent `mcpServers` (highest). Format `{ "mcpServers": { "<name>": {…} } }`.
- Local keys: `command`, `args`, `env`, `disabled`, `autoApprove` (`"*"` = all), `disabledTools`. Remote keys: `url` (HTTPS, or HTTP for localhost), `headers`, `oauth`, `oauthScopes`. `${VAR}` expansion only for approved env vars.
- OAuth (IDE + CLI): DCR by default; `oauth.clientId`, `clientSecret` (CLI), `redirectUri` (localhost/127.0.0.1 + port), `clientMetadataUrl`, `mode` (`browser|enterprise|auto`). CLI: `/mcp auth|cancel-auth|logout`. Org sign-in uses a top-level `identityProvider` block (`kiro-cli mcp idp setup|show|remove`, CLI 3.5+).
- **Tool search:** on automatically in IDE 1.3+ and CLI V3; settings `toolSearch.enabled|minPct|minTokens`.
- Governance (Enterprise): registry allow-list, synced at startup and every 24 h.
- Tool names must match `^[a-zA-Z][a-zA-Z0-9_]*$`, ≤ 64 chars including the server prefix.
- CLI: `kiro-cli mcp add|remove|list|import --file|status --name`; headless `--require-mcp-startup` (exit 3 on failure).

## 9. Skills

Source: https://kiro.dev/docs/skills/

- Locations `.kiro/skills/<name>/SKILL.md` (workspace wins) and `~/.kiro/skills/`. Front matter: `name` (= folder, ≤ 64 chars, lowercase/digits/hyphens), `description` (≤ 1024), optional `license`, `compatibility`, `metadata`. Optional `scripts/`, `references/`, `assets/`.
- Progressive disclosure (only name + description at startup). Activation by description match or `/skill-name <context>`; `$ARGUMENTS` substitution is CLI-only.
- Custom agents need `resources: ["skill://.kiro/skills/*/SKILL.md"]`.
- Import (IDE): GitHub/GitLab URL or local folder.

## 10. Powers

Sources: https://kiro.dev/docs/powers/ , /powers/create/ , /powers/installation/ , registry https://kiro.dev/powers

- Layout: `plugin.json` (required: `$schema`, `name`, `version`, `description`, `author{name}`, `keywords`; optional `homepage`, `repository`, `license`), optional `mcp.json` (`mcpServers`), optional `skills/<name>/SKILL.md`. Legacy `POWER.md` still works.
- Install: registry "Add to Kiro", IDE panel **+ Install**, **Add Custom Power** from a GitHub/GitLab URL or a folder (self-hosted GitLab needs `kiroAgent.powers.trustedGitLabHosts`). Uninstall `/powers uninstall <name>` or `kiro-cli powers uninstall <name>`. No extra charge.
- MCP servers are namespaced on install (`power-<power>-<server>`).
- Registry listed **158** powers on 2026-11-23 (page 1 of 4 read). Examples: AWS Core, AWS Data Analytics, AWS Agents, AWS Resilience Hub, Atlassian Rovo MCP, Grafana Cloud, Elasticsearch, n8n, BrowserStack, Bitrise, Box, Amplitude, Mintlify, Qodo, Qdrant, SurrealDB, Cloudinary, PubNub, Sinch, Local AWS Emulator (MiniStack), Orca Security, Noma AI-SPM, AI-DLC Workflow V1, Kiro Support.
- Cloud-synced powers (Agent Config → Powers & MCP in Web) appear in the IDE from 1.0.437.

## 11. Workflows (declarative multi-agent pipelines)

Sources: https://kiro.dev/docs/workflows/ , /workflows/authoring/

- Opt-in: IDE `kiroAgent.workflows.enabled`; CLI `chat.enableWorkflows`; Web **Agent Config → Workflows**. Per-chat "Use workflows": only when asked / only for large tasks / as much as possible (`chat.workflowLaunch`: `when-asked|large-tasks|delegate-all`).
- Files: `.kiro/workflows/*.workflow.json|yaml|yml`, `~/.kiro/workflows/`. Each step runs in a fresh session.
- Root: `name`, `description`, `inputs`, `modelId`, `effortLevel`, `steps`. Nodes: `step` (`id`, `agent`, `prompt`), `sequence`, `repeat` (`maxIterations`, `onMaxIterations: abort|continue|pause`), `parallel` (`branches`, `joinPolicy: all|allSettled|any`), `watch` (handlers `github-pr`, `command`). Limits: 50 step nodes, depth 8.
- Templates `{{previous.output}}`, `{{step-id.output}}`, `{{artifacts.name}}`, `{{input}}`. Signals via `send_message` severity `success|warning|error|info`. Stop conditions `stopCondition` (`containsText`, `completionSignal`, `fileCheck`) or `stopWhen`.
- Step agents: `wf-planner`, `wf-coder`, `wf-design`, `wf-design-reviewer`, `wf-review-aggregator`, `wf-pr-submitter`, `wf-pr-responder`, `wf-auto-researcher`, `wf-workflow-creator`, `semantic_reviewer`. Shipped recipes: `investigate`, `feature-pipeline`, `publish-pr`.
- Run: CLI `/workflow run <name> --task "…"`, IDE `/workflow-run key="value"`, Web upload under **Settings → Workflows**. Headless wait: `KIRO_HEADLESS_WORKFLOW_TIMEOUT_SECS` (default 21600).

## 12. Memory, context and session tools

- **Memory** (IDE; sources https://kiro.dev/docs/memory/): per-user records (Preference, Fact, Other; global or per repo), shared by IDE and CLI on the machine. Levels: use and create automatically / when asked / use but don't create / don't use (default). CLI memory controls **[unconfirmed]**.
- **Compaction** (https://kiro.dev/docs/compaction/): automatic; CLI `/compact`; `compaction.autoCompactionThreshold` (default 80), `compaction.excludeMessages` (2), `compaction.excludeContextWindowPercent` (2); hooks `PreCompact`/`PostCompact`.
- **Checkpoints / rewind** (https://kiro.dev/docs/checkpoints/): IDE checkpoint per prompt with **Restore**, **Fork conversation** (IDE 1.4.215+, CLI `/rewind`), **Revert** last turn (IDE). Tracks only edits made through Kiro's file tools.
- **`.kiroignore`**: gitignore syntax; project root or any subfolder, global `~/.kiro/settings/kiroignore`; `kiroAgent.agentIgnoreFiles`. IDE and CLI V3 only.
- **Knowledge base** (CLI): `/knowledge show|add|search|remove|update|clear|cancel`; settings `knowledge.*`.
- IDE context providers (`#`): `#codebase`, `#file`, `#folder`, `#git diff`, `#terminal`, `#problems`, `#url:`, `#code:`, `#repository`, `#current`, `#steering:`, `#docs:`, `#spec:`, `#mcp:`.
- Chat features: export conversation (markdown), execution history, concurrent chats (IDE 1.4.215+), multi-language UI.

## 13. Models, effort and credits

Sources: https://kiro.dev/docs/models/available-models/ , /models/effort/ , https://kiro.dev/docs/billing/

| Model | Credit multiplier | Notes |
|---|---|---|
| Auto | not stated | Default router (Free: Sonnet-class, paid: Opus-class) |
| Opus 5.5 / Opus 5 | 2.0× / 2.2× | Pro and above |
| Sonnet 5.5 | 1.3× | |
| Haiku 5.5 | 0.06× (≤100K ctx), 0.3× above | |
| Fable 5.1 | 6× | Enterprise only, admin approval, us-east-1 |
| GPT-5.6 Sol / Terra / Luna | 4.4× / 2.2× / 0.6× (double above 272K) | 1M context |
| Grok 4.7 | 2.7× (≤200K), 5.4× | Experimental |
| Kimi K3 | 2.4× | Enterprise admin approval, US only |
| MiniMax M2.5 / M2.1 | 0.25× / 0.15× | |
| GLM-5 | 0.5× | |
| DeepSeek 3.2 | 0.25× | Experimental |
| Qwen3 Coder Next | 0.05× | Experimental |
| Older Opus 4.5–4.8, Sonnet 4.5/4.6/5, Haiku 4.5 | not stated | Sonnet 4.0 EOL 2026-10-14 |

- Effort levels: `low`, `medium`, `high`, `xhigh`, `max` (Opus 4.6 and Sonnet 4.6 lack `xhigh`; GPT-5.6 also accepts `none`). CLI `--effort`, `/effort`, `chat.modelDefaults`.
- Kiro does not switch models automatically when one is retired. `kiro-cli chat --list-models [--format json]` lists what your account has.

## 14. Kiro CLI

Sources: https://kiro.dev/docs/cli/ , /reference/cli-commands/ , /reference/settings/ , /reference/slash-commands/ , /cli/headless/ , /cli/acp/ , /cli/agent-harness/

**Install:** `curl -fsSL https://cli.kiro.dev/install | bash`. Optional router: `kiro-cli integrations install kiro-command-router` then `kiro set-default cli|ide`.

**Auth:** `kiro-cli login [--license pro|free] [--identity-provider URL] [--region R] [--social google|github] [--use-device-flow]`, `logout`, `whoami [-f json]`. Headless: env `KIRO_API_KEY` (Pro, Pro+, Pro Max, Power; admin may need to enable). `auth.portalUrl` / `KIRO_AUTH_PORTAL_URL` for custom portals.

**Commands:** `chat`, `acp` (hidden), `agent`, `mcp`, `settings`, `update [--check]`, `version [--changelog]`, `diagnostic`, `issue`, `integrations`, `crew`, `login`, `logout`, `whoami`. `kiro-cli powers uninstall` exists; `kiro-cli serve` appeared in one earlier help output but was **not** documented on the pages read **[unconfirmed]**.

**`chat` flags:** `--no-interactive`, `--resume|-r`, `--resume-picker`, `--resume-id <ID>` (local or cloud), `--list-sessions`, `--delete-session`, `--list-models`, `--agent`, `--mode default|spec`, `--model`, `--effort`, `--v3|--v2|--agent-engine`, `--trust-all-tools`, `--trust-tools=<ids>` (V3 headless accepts V3 IDs, V2 names, `@server`, `@builtin`, patterns), `--sandbox`, `--require-mcp-startup`, `--output-format stream-json`, `--cloud`, `--repo owner/repo`, `--wrap`.

**Headless / CI:** always name the harness (`--v3`); `--output-format stream-json` emits JSON Lines (error record `{"type":"runError","data":{…}}`); exit codes `0` ok, `1` failure, `3` MCP startup, `4` agent/mode unavailable; V3 headless loads hooks and denies `ask` actions; GitHub Actions example uses `KIRO_API_KEY`.

**Slash commands (selection):** `/help`, `/quit`, `/clear`, `/context`, `/model`, `/effort`, `/agent`, `/upgrade-agent`, `/spawn`, `/chat`, `/sessions`, `/session-id`, `/checkpoint`, `/rewind`, `/plan`, `/spec`, `/guide`, `/knowledge`, `/compact`, `/tools`, `/permissions`, `/prompts`, `/hooks`, `/mcp`, `/usage`, `/powers`, `/workflow`, `/goal`, `/autonomous`, `/sandbox`, `/tangent`, `/todo`, `/code`, `/theme`, `/title`, `/copy`, `/diagram`, `/transcript`, `/logdump`, `/settings`, `/changelog`, `/editor`, `/reply`, `/paste`, `/fullscreen`.

**Harness:** V3 is the default; V2 gets no new features; classic retired in 3.0.0. Precedence: `--v3/--v2` > `--agent-engine` > `--cloud` implies V3 > `chat.agentEngine` > launch default. Local headless with no harness named runs V2.

**ACP:** `kiro-cli acp` speaks JSON-RPC 2.0 over stdio (methods `initialize`, `session/new`, `session/load`, `session/prompt`, `session/cancel`, `session/set_mode`, `session/set_model`; V3 uses `session/set_config_option` and `agentCapabilities._meta.kiro.extensionMethods`). `--auth-method cli|client`, `acp.agentEngine`, policy presets through `_meta.kiro.policyPreset`. Editor configs for JetBrains and Zed are in the ACP page.

**Settings** (`kiro-cli settings <key> [value]`, files `~/.kiro/settings/cli.json` and `.kiro/settings/cli.json`): `chat.defaultModel`, `chat.defaultAgent`, `chat.agentEngine`, `chat.modelDefaults`, `chat.enableNotifications`, `chat.historyMode`, `chat.ui`, `chat.showThinking`, `chat.enableKnowledge`, `chat.enableCodeIntelligence`, `chat.enableWorkflows`, `chat.workflowLaunch`, `compaction.*`, `knowledge.*`, `api.timeout`, `api.subagentTimeout`, `mcp.initTimeout`, `mcp.noInteractiveTimeout`, `toolSearch.*`, `telemetry.enabled`, `auth.portalUrl`, `app.disableAutoupdates`. Env: `KIRO_HOME`, `KIRO_LOG_LEVEL`, `KIRO_RUNTIME_DIR`, `KIRO_API_KEY`, `KIRO_CHAT_LOG_FILE`, `KIRO_DEFAULT_SETTINGS`.

**Logs:** macOS `$TMPDIR/kiro-log/`, Linux `$XDG_RUNTIME_DIR` or `/tmp/kiro-log/`.

## 15. Sandbox (local)

Source: https://kiro.dev/docs/sandbox/

- Off by default; IDE 1.3+, CLI 2.31+ (local V3). Wraps shell commands and children; not the harness, built-in file tools or remote MCP (stdio MCP via `mcpSandboxing`).
- Backends: macOS Seatbelt, Linux `bwrap` (+`socat`), Windows admin setup (`/sandbox setup`).
- `sandbox.json` (`~/.kiro/settings/` global, `<workspace>/.kiro/settings/` project; project can only tighten): `enabled`, `networkAccess` = `DEFAULT_BLOCKED` | `COMMON_DEPENDENCIES` | `DEFAULT_ALLOWED`, `mcpSandboxing`. Host rules via `sandbox_network` permission rules.
- Enterprise controls need CLI 3.4.0+ / IDE 1.4.215+. Cloud sessions use a separate sandbox (https://kiro.dev/docs/web/sandbox/: headless Chrome, Playwright MCP, DevTools MCP, internet-access and env-var settings).

## 16. Kiro Web, cloud sessions, automations

Sources: https://kiro.dev/docs/web/setup/ , /web/autonomous-mode/ , /web/automations/ , /web/github/ , /web/using-the-agent/ , /cloud-sessions/

- Plans Pro and above. Sign in with GitHub, Google, Builder ID, Identity Center (`us-east-1`, `eu-central-1`) or Okta/Entra.
- **Modes:** collaborative (default), Spec, **Autonomous** (agent picks the model, plans, delegates, opens PRs/MRs).
- **GitHub:** install the *Kiro Agent* app; add the `kiro` label to an issue; `/kiro` comment prefix; PR feedback `/kiro all`, `/kiro fix`; PRs can be authored as your user; cannot push to protected branches. GitLab via personal access token.
- **Schedule (Web only):** prompt ≤ 10,000 chars, ≤ 5 schedules per task, Hourly / Daily / CRON (UTC, at most once per hour), each run is a session and opens a PR/MR when it changes something.
- **Cloud sessions:** up to 10 concurrent; sessions expire 90 days after last activity; no Supervised mode (Autopilot, Autonomous, *Approve for me* in Web); local `~/.kiro` is not applied, project `.kiro/` arrives with the clone, personal config syncs via **Agent Config → Cloud Config**. Hand-off: `kiro-cli --resume-id <id>`, IDE "Open in Kiro Web" / "Open with Kiro CLI". A CLI command to *create* a cloud session is **[unconfirmed]** (`--cloud --repo` flags exist). Enterprise: VPC connection (us-east-1).
- Web sessions can be grouped; "Enable workflows" is opt-in; fallback model under **Agent Config → Model fallback**.
- No public REST/WebSocket API for Kiro Web was found.

## 17. Kiro Crew

Sources: https://kiro.dev/docs/crew/ , /crew/installation/ , /crew/features/* , /crew/interfaces/cli-reference/ , https://github.com/kirodotdev/KiroCrew (Apache-2.0). Latest version confirmed: 0.13.x ("Conductor mode", 2026-11-19).

**What it adds over Kiro CLI:** a persistent gateway with six-layer memory and "dreaming", cron and heartbeats, queued subagents, a task runner with self-review, multi-session conductor mode, knowledge library, browser and computer-use tools, channels (Slack, Discord, Telegram, Teams, Webex, WeCom, WeChat, WhatsApp, iMessage, Feishu), apps SDK, multi-instance hub, signed audit log and an 8-layer security model.

**Install / run**
- `curl -fsSL https://download.crew.kiro.dev/cli.sh | sh` (pin with `-s -- --version X`, min 0.1.2; `--channel insider`). Then `kirocrew setup`, `kirocrew doctor`, `kirocrew gateway` → http://localhost:5476.
- Boot service: `kirocrew service install|status|uninstall` (systemd system unit on Linux, needs sudo). Docker: `ghcr.io/kirodotdev/kirocrew:stable` (linux/amd64 + arm64). Desktop builds include `aarch64` `.deb/.rpm/AppImage`.
- Needs Python 3.12+, `kiro-cli` on PATH and logged in (or the bundled KAS engine), ~10 GB RAM recommended on remote hosts, glibc 2.28+ (wheel) / 2.34+ (desktop). Linux aarch64 support is claimed by the docs but the install guide lists it as not tested **[unconfirmed]**.
- `kirocrew cloud launch|connect|stop|destroy…` provisions an EC2 instance in *your* AWS account (SSM tunnel).

**CLI (selection):** `kirocrew chat [--json] [--agent X]`, `run TASK.md [--fresh --no-test --timeout --agent]`, `run status|cancel`, `spawn run [--async --agent --crew --model]`, `cron add|list|pause|resume|trigger|remove|update|adopt|preview`, `memory …`, `learn add|list|remove`, `snapshot`/`restore`, `config get|set|unset|edit|pending`, `policy explain`, `security events|audit|verify`, `token [--ttl]`, `models`, `agent validate|pin`, `app install|list|enable|disable|dev|import`, `pod …`, `trace show`, `telemetry enable|disable|status`, `remote-control status|off`, `logs [-f]`, `update`.
- Cron options: `--cron`/`--every`/`--at`, `--timezone`, `--agent` | `--script FILE.py:FUNC` | `--command "<shell>"`, `--timeout-secs` (default 1800), `--persistent-session`, `--minimal-context`, `--approval-mode auto`, `--auto-pause-after` (5), `--alert-after`, `--channel`, `--silent`.
- Approval levels: Automatic, Interactive, Trust this command/tool, Autopilot; `gateway --approval reads|yolo`; steps with `force_approval: true` block even in YOLO. Cron runs never get per-run trust.

**Programmatic surface** (what an external console can use)
- Documented HTTP: `/api/health`, `/api/live`, `/api/ready` (no token), `/api/status`, **`POST /api/hooks/agent`** (inbound webhook: `Authorization: Bearer <token>`, body `{"message","timeoutSeconds"}`; tokens `kc_whk_…`, up to 20, optional HMAC signing; up to 6 concurrent sessions, default 10 min timeout; Feature Preview: Settings → Developer → Feature Previews), `POST /api/taskrunner/{id}/pause|to-chat`, `DELETE /api/taskrunner/{id}`, `/api/apps/*`.
- Python SDK `kirocrew-client` (`CrewClient(base_url, token)`): `create_slot`, `send_message`, `dispatch_agent[_async]`, `get_task_result`, `spawn[_many]`, `list_subagents`, `approve_action`, `reject_action`, `resolve_approval`, `set_approval_mode`, `add_cron`, `list_crons`, … Paths are not documented. WebSocket events exist (`chat_chunk`, `chat_done`, `tool_call`, `approval`, `task_update`, `task_complete`, …) but the WebSocket path is **[unconfirmed]**.
- Not documented: REST for creating tasks, listing agents/crews, session chat; whether Crew exposes ACP to external clients.
- Auth: every request needs a dashboard token (`kirocrew token`, 1 h default, 20 h max). The gateway binds loopback (`KIROCREW_BIND`); remote access = SSH tunnel, Tailscale, a tunnel provider.
- Agent backends (Settings → Agent Harness): Kiro CLI (default), Kiro Agent (KAS) and several third-party coding-agent harnesses (see the Crew docs for the current list).
- Telemetry on by default (one anonymous daily heartbeat; `kirocrew telemetry disable`, `DO_NOT_TRACK=1`).

## 18. Enterprise, security and privacy

Sources: https://kiro.dev/docs/enterprise/governance/ , /enterprise/iam/ , /privacy-and-security/data-protection/

- Identity: IAM Identity Center or external IdP; regions `us-east-1`, `eu-central-1` (Frankfurt, since 2026-11-20), GovCloud (US-East/West, ~20 % higher price, no Free tier).
- Admin controls: model access (Fable 5.1 and Kimi K3 off by default), MCP registry, API keys for CLI (off by default), web tools, sign-in restrictions (`managed-settings.json`), Cloud Sessions toggle, local sandbox controls, credit pooling with 80 % / 100 % alerts, optional prompt logging to your S3.
- Privacy: Free and individual content may be used for improvement unless you opt out (IDE Settings → Telemetry and Content); Enterprise is opted out automatically; Free-tier inputs kept up to 60 days for abuse detection; TLS 1.2+, AWS-owned or customer KMS keys.
- Compliance certifications **[unconfirmed]**.

## 19. Plans, credits and programmes

Source: https://kiro.dev/pricing/ , https://kiro.dev/docs/billing/

| Plan | Price | Credits / month |
|---|---|---|
| Free | $0 | 50 |
| Pro | $20 | 1,000 |
| Pro+ | $40 | 2,000 |
| Pro Max | $100 | 5,000 |
| Power | $200 | 10,000 |
| Teams (pooling, ≥2 seats) | $20 / seat | 500 / seat, extra $0.04 |

- Add-on credits $0.04 each (packs from $5 / 125 credits), expire after 12 months, not on Free. Credits are metered to 0.01. First upgrade from Free: rest of month free + 500 trial credits (12 months).
- Subscriptions cover IDE, CLI, Web, Crew, ACP IDEs and CI. Third-party harnesses that route outside Kiro's interfaces are not permitted.
- Students: 1,000 credits/month free for a year (SheerID). Startups: up to a year of Pro+ credits (Starter ≤2 users, Growth ≤10, Scale ≤30; needs AWS account ID and Identity Center sign-in).
- **Kiroween 2026:** 2026-10-30 → 2026-12-04 (submissions close 2 pm PT), $100,000 prizes, https://kiroween.devpost.com . Also AWS re:Invent 2026-11-30 → 12-04, Kiro Office Hours Nov 30 / Dec 14 / Dec 28.

## 20. Open-source repositories (`github.com/kirodotdev`)

`KiroCrew` (Python, Apache-2.0), `Kiro` (TypeScript, IDE repo), `KiroCrewApps`, `powers`, `spirit-of-kiro` (game), `.github`. No public steering-example, MCP-server or awesome-list repos on the org page.

## 21. Changelog highlights (Nov 2026)

- **Nov 20** IDE 1.5.11: Remote SSH, Dev Containers, Cloud Sessions in the IDE. Enterprise Management preview in Frankfurt.
- **Nov 19** Kiro for VS Code 1.5.0. Crew 0.13.0 conductor mode. Cloud sessions in your VPC.
- **Nov 18** IDE 1.4.236: GitLab installs for powers/skills, Permission Request hooks, Pre Tool Use input rewriting, org sign-in for MCP.
- **Nov 17** CLI 3.5.0: org MCP sign-in, custom login portals, cloud sessions in VPC. Kiro Mobile in Frankfurt. Sandbox controls in Enterprise Management.
- Feeds: https://kiro.dev/changelog/feed.rss , https://kiro.dev/changelog/feed.atom

---

## 22. What this means for KiroDesk

KiroDesk today uses: `kiro-cli` V3 headless (`--agent-engine v3`, stream-json, `--resume-id`, `--trust-tools`), custom agents with permission rules, MCP per chat, projects, and approvals mediated through the stream.

**Highest value, low effort**
1. **Hooks as guardrails.** Ship `.kiro/hooks/` with `PreToolUse` / `PermissionRequest` command hooks that call the KiroDesk approval API, so risky shell and write calls become operator approvals even in unattended runs.
2. **Permission presets per role.** Map KiroDesk roles to `policyPreset` values (`read-workspace` for viewers, `edit-workspace` + `dev-shell` for operators) instead of hand-rolled allow lists.
3. **Workflows as "crews".** Express multi-agent runs as `.kiro/workflows/*.workflow.json` (planner → parallel specialists → reviewer with `repeat` loops). KiroDesk's current parallel crew is client-orchestrated; a workflow runs the same shape inside Kiro with its own state and can be started from KiroDesk with `/workflow run`.
4. **`KIRO_API_KEY` + `--sandbox` + `--require-mcp-startup`** on boards: no browser login on headless edge nodes, a sandboxed shell, and a hard failure when board tools do not start.
5. **Tool search and `excludedTools`** to keep context small on boards with many MCP tools.

**Bigger bets**
6. **Crew on the board.** Install Kiro Crew beside `kiro-cli` and use cron + heartbeats for unattended checks, with results delivered through the inbound webhook (`POST /api/hooks/agent`) back to KiroDesk. Requires installing software on the board and disabling telemetry; Linux aarch64 support needs a trial on the real board. Crew's REST surface is only partly documented, so drive it with the CLI and the Python SDK until paths are confirmed.
7. **Cloud sessions as an overflow lane.** Run heavy repo work in Kiro Web / cloud sessions and attach from KiroDesk with `kiro-cli --resume-id`; schedule recurring repo tasks with Web automations (≤5 schedules per task).
8. **ACP client.** `kiro-cli acp` is stdio JSON-RPC with session load, cancel, mode and model switching and `_meta.kiro.policyPreset`: a cleaner long-lived transport than spawning one process per turn.
9. **Powers.** Package the board MCP tools and the three `kd-*` agents as a power (`plugin.json` + `mcp.json` + `skills/`) so any Kiro IDE/CLI user can install them.
10. **Specs on the fly.** Drive `kiro-cli chat --mode spec` and read `.kiro/specs/*/tasks.md` to render live task progress in the Inspector.

**Gaps to verify before building on them:** Crew HTTP paths and WebSocket path, `kiro-cli serve`, CLI command to create a cloud session, Linux aarch64 support for Crew, memory controls in the CLI, compliance certifications.

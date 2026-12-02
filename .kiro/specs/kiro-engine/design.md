# Design — Kiro Engine (`app/kiro/`)

## Module layout

`apps/api/app/kiro/` holds every interaction with `kiro-cli`. `POST /api/kiro/runs/stream` (`routes.py`) calls `KiroRunner.start_stream`, which runs all synchronous checks before it returns the event stream, so a refused run never reaches SSE.

```text
app/config.py          # Settings: engine mode, caps, trust tools, sandbox, timeouts (fail-closed validators)
app/chat/guardrails.py # evaluate_action: safe | requires_approval | blocked
app/kiro/
├── types.py           # EngineMode, KiroRunRequest (extra="forbid"), KiroProgressEvent, KiroEngineError
├── runner.py          # KiroRunner: mode ceiling, preflight, argv, child env, stream loop, local engine
├── guard.py           # SessionRunGuard: per-session and per-account daily caps, test lock, run-guard.json
├── grants.py          # ApprovalGrantStore: single-use, 30 min, in memory
├── agents.py          # Agent registry, approval-token validation, trust token per prompt title
├── agent_admin.py     # Generated kd-gen-* agents for chats that pick MCP servers
├── security_hooks.py  # ensure_security_hooks: verify or install guard.py, audit.py, security-guard.json
├── ndjson.py          # Line parser for flat NDJSON and ACP updates
├── normalizer.py      # StreamNormalizer: V3 stream-json to events, interactions, credits, session id
├── specs_fs.py        # Path-safe .kiro/ listing and file read
├── acp.py             # Short-lived `kiro-cli acp` calls (workflow run history)
└── routes.py          # /api/kiro/* routes and SSE error mapping
.kiro/hooks/
├── security-guard.json # PreToolUse shell + write → guard.py; PostToolUse * → audit.py
├── guard.py            # Exit 2 on a denied command or protected write path
└── audit.py            # Appends to .kiro/audit/tools.jsonl
```

## Run flow (`kiro_cli`)

```mermaid
sequenceDiagram
  participant API as routes.py
  participant R as KiroRunner
  participant G as SessionRunGuard
  participant S as ApprovalGrantStore
  participant CLI as kiro-cli
  API->>R: start_stream(request)
  R->>R: resolve_mode (ceiling, R1)
  R->>R: preflight: test lock, binary, auth, agent, guard hooks, token check (R2, R4.5-R4.6, R7)
  R->>G: acquire(session_id) (R6)
  R->>S: consume(session_id, resume_id, approve_tools) (R5.4-R5.5)
  R->>CLI: create_subprocess_exec(argv, env, cwd) (R3)
  loop stdout lines
    CLI-->>R: JSON line
    R-->>API: KiroProgressEvent (R9.1)
  end
  alt prompt cancelled (headless)
    R->>CLI: terminate
    R->>R: evaluate_action → blocked? no grant : issue grant (R5.1-R5.3)
  end
  R-->>API: result event (R9.2)
```

### 1. Mode ceiling (R1)
`resolve_mode` returns `local` when the request asks for it, raises `KIRO_MODE_FORBIDDEN` for `kiro_cli` on a `local` board, and returns the board mode otherwise. `Settings.kiro_engine_mode` is an `EngineMode` enum, so an unknown value fails at load. The test lock (`is_test_environment`, `PYTEST_CURRENT_TEST`) is checked first in `_preflight_kiro_cli` and again in `SessionRunGuard.acquire`; `allow_live_in_tests=True` is used only by tests that stub `create_subprocess_exec`.

### 2. Preflight order (R2)
`_preflight_kiro_cli` runs, in order: test lock, `shutil.which(KIRO_CLI_BIN)`, auth (`KIRO_API_KEY`, else `kiro-cli whoami` exit code with the sanitized env and a 5 s timeout), `require_known_agent`, `ensure_security_hooks` (when `KIRO_REQUIRE_GUARD_HOOKS`), `validate_approval_tokens`, `SessionRunGuard.acquire`, `ApprovalGrantStore.consume`. Every step before `acquire` fails without counting a run (R2.5). `consume` runs after `acquire`, so a failed grant check today costs a counted run (R2.6, open: move `consume` before `acquire`, or release the slot when `consume` raises).

### 3. Command line and environment (R3, R4.2)
`build_kiro_argv` produces:

```text
kiro-cli chat --no-interactive --output-format stream-json
  [--agent-engine v3|v2] [--mode spec] [--model M] [--effort E] [--resume-id ID]
  [--sandbox] [--require-mcp-startup] --trust-workspace
  [--trust-tools a,b,c | --trust-tools= | (omitted)] [--agent NAME] -- <prompt>
```

- `--mode` without `engine == "v3"` raises `KIRO_INVALID_ENGINE_MODE`.
- Trust tokens `*`, `all`, `trust-all-tools` or any token with `*` or `?` raise `KIRO_UNSAFE_TOOL_POLICY`. The function has no code path that emits `--trust-all-tools` or `-a`.
- `build_child_env` copies only `PATH`, `HOME`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `USERPROFILE`, `SYSTEMROOT`, `TEMP`, `TMP`, `LANG`, `LC_ALL`, `TERM`, plus `KIRO_API_KEY` when set. stderr goes to `DEVNULL`; `cwd` is the resolved project root.
- `_effective_agent` swaps in a generated `kd-gen-*` agent when the request lists `mcp_servers` (R3.8).
- `KIRODESK_RESPONSE_LANGUAGE` (default English) appends "(Respond in <language>.)" to the prompt.

### 4. Tool trust (R4)
- `Settings.validate_trust_tools` rejects empty lists, wildcards, option-like tokens and the mutating set `write`, `fs_write`, `shell`, `execute_bash`, `bash`, `use_aws` (R4.1).
- `_resolve_trust_tools`: workflow runs get `KIRO_TRUST_TOOLS` + `WORKFLOW_TRUST_TOOLS` + enabled `@server` entries + approvals. Agent runs without approvals return `None` (flag omitted). Otherwise the list is `KIRO_TRUST_TOOLS` + agent `allowedTools` + agent `@server` entries + approvals, de-duplicated (R4.3, R4.4).
- `validate_approval_tokens` accepts only `fs_write`, `execute_bash`, `@server`, `@server/tool`; `execute_bash` needs `KIRO_ALLOW_SHELL_APPROVAL` (R4.5, R4.6).

### 5. Approvals (R5)
- `StreamNormalizer` holds `pending_interaction` updates and surfaces one only when `interaction_resolved` has an outcome other than `selected` (headless cancelled it), or when the stream ends with it unresolved (`flush`). `trust_token_for_tool` maps the prompt title to `fs_write`, `execute_bash` or `@server[/tool]`.
- On an interaction the runner terminates the process and builds `pending`. For a tool approval it calls `evaluate_action(tool_title, tool_input)`. `blocked` clears `approve_token` and sets `blocked_reason`; otherwise `ApprovalGrantStore.issue` records `{id, session_id, kiro_session_id, token, expires_at}` and `pending.approval_id = id`.
- `consume` matches each token to an unused, unexpired grant with the same `session_id` and `kiro_session_id == resume_id`, and marks all of them used only if every token matches. The store is in memory (R5.6).

### 6. Run caps (R6)
`SessionRunGuard` keeps `sessions[session_id]` and `daily["<account>|<YYYY-MM-DD UTC>"]`. `account_of` takes the `u<id>_` prefix the BFF adds, else `direct`. After each admitted run it writes `{sessions, daily}` atomically (`.tmp` + `os.replace`) to `run-guard.json` under the data directory; on load it keeps only today's daily keys. More than 5000 sessions are trimmed to the most used. A damaged or unwritable file falls back to memory; the Kiro plan's own credit limit still applies, because KiroDesk sets none.

Both caps default to 0, which the constructor turns into `None`: `acquire` still counts and saves every live run but never refuses, and `remaining()` returns `None` unless a cap is set (`Settings` validates `ge=0`; the guard raises `ValueError` for a negative value). A positive value turns the cap on (R6.1, R6.2, R6.6, R6.7). `acquire` returns immediately for `local` (R6.5).

**Multi-approval accounting (R6.4, open).** Each approval resumes Kiro in a new counted run. The problem exists only when an operator sets a per-session cap: with a cap of 3, the first run and two approvals use every slot. Options for task 18:

| Option | Effect | Risk |
|---|---|---|
| A. Raise the cap an operator sets (for example 10) | No code change | Larger blast radius for a runaway session |
| B. Do not count a run that consumes a grant | Approvals are free against the session cap; daily cap still counts | A long approval chain is bounded only by the daily cap and credits |
| C. Count per task: a resumed run with a valid grant reuses the slot of the run that raised the prompt | Matches operator intent | Needs the grant to carry the originating run, more state |

Recommendation: C, falling back to B. The operator decides in task 18.

### 7. Guard hooks (R7)
`ensure_security_hooks(project_root, default_root)`:
- Default workspace: verify `guard.py` exists and `security-guard.json` wires enabled PreToolUse `shell` and `write` hooks to it. Never rewrite.
- Other project: copy `guard.py`, `audit.py` from the default workspace when missing or different, replace symlinks, refuse a hooks folder that resolves outside the project, and write `PROJECT_HOOKS` when the file differs.
- Any failure raises `KIRO_GUARD_MISSING` (503).

`guard.py` reads the hook payload from stdin, walks every string, matches command keys against `DENIED_COMMANDS` and path keys against `DENIED_WRITE_PATHS`, and exits 2 with a reason on stderr. It exits 0 on an empty or non-JSON payload (Kiro's permission rules still apply).

**Rule parity (R7.5, open, task 13).** The guardrails also hold the `bulk_delete` class (recursive `rm`, `find -delete`, `git clean -d`, `rimraf` and more; see `workspace-files-and-preview` R3.5). Whether `guard.py` blocks each of those forms has not been checked here; the parity test of task 13 must cover them. The two rule sets differ today:

| Rule | `guardrails.py` | `guard.py` |
|---|---|---|
| `git push ... main\|master` | allowed | blocked |
| `systemctl stop\|disable\|mask` of kirodesk, ssh, sshd, networking, NetworkManager | allowed | blocked |
| `su`, `doas`, `pkexec` | blocked | allowed |
| `--no-preserve-root`, split or long-form `rm -r -f` / `--recursive --force` | blocked | allowed |
| `dd if=` | blocked | allowed (only `dd ... of=/dev/`) |
| Fork bomb | blocked | allowed |
| `curl\|wget ... \| zsh\|dash` | blocked | allowed (only `sh`, `bash`) |

Planned design: one rule table (`name`, `pattern`, `reason`) in a stdlib-only module under `.kiro/hooks/` (for example `rules.py`), because `guard.py` runs inside Kiro with no access to `apps/api`. `guardrails.py` loads the same file by path from the default workspace. A parity test feeds one command per rule to both `evaluate_action` and `guard.py` (subprocess with a JSON payload) and expects both to block. Editing `.kiro/hooks/` is an operator task, not an agent task (AGENTS.md).

### 8. Sandbox (R8)
Today `KIRO_SANDBOX` only adds `--sandbox`. The normalizer has no handler for `sandboxStatus`, so the event falls through to `parse_ndjson_line` and the result does not record it.

Planned:
- `StreamNormalizer` reads the `sandboxStatus` record and stores `sandbox = {active, backend, network_mode}` (field names as seen on the board: `sandboxStatus`, `backend`, `networkMode`; confirm the exact JSON shape from a captured stream before coding).
- `_stream_kiro_cli` adds `sandbox_active`, `sandbox_backend` and `sandbox_network` to the result payload (R8.2).
- When `KIRO_SANDBOX` is true and the status is not active, the runner terminates the process and raises `KIRO_SANDBOX_INACTIVE` (503, not retryable) (R8.3). Whether a missing status before the first tool call should also fail is an open question for task 15.
- `packages/shared` gains the three optional fields; the cockpit run details show "Sandboxed (bubblewrap, network blocked)" or "Not sandboxed" (R8.4).
- On Ubuntu 24.04 the board needs the AppArmor profile from `scripts/enable-board-sandbox.sh` for bubblewrap.

### 9. Streaming and failures (R9)
The stream loop reads stdout with an 8 MiB line limit under one deadline (`KIRO_TIMEOUT_SECONDS`, at least 420 s for workflows). `_terminate_process` sends terminate, waits 3 s, then kills. Timeouts raise `KIRO_TIMEOUT` (504, retryable); a non-zero exit raises `KIRO_CLI_FAILED` (502); `CancelledError` terminates the child. `result` events from the CLI are absorbed and one final `result` is emitted with metered `credits_used` (sum of `meteringUsage` and turn summaries, not a fixed 1). `routes.py` maps `KiroEngineError` to an SSE `error` event and anything else to `KIRO_INTERNAL`.

Event envelope:

```json
{
  "type": "progress | tool_call | interaction | delta | result | error",
  "mode": "local | kiro_cli",
  "stage": "reading_spec | planning | tool_use | synthesizing | done",
  "tool": "<Kiro tool title> | null",
  "summary": "Human-readable step summary",
  "timestamp": "<ISO 8601 UTC>",
  "payload": {}
}
```

`approval_required` still exists in `KiroEventType` but the runner emits `interaction` for Kiro prompts.

### 10. Workspace inspector (R10)
`specs_fs.resolve_kiro_root` resolves `<project>/.kiro`; every listed item and every read path must satisfy `Path.resolve().is_relative_to(kiro_root)` and must not be the root itself, else `INVALID_KIRO_PATH`.

### 11. Local engine (R11)
`_stream_local_ollama` answers board-health prompts from `get_node_metrics` directly, and sends other prompts to `OLLAMA_BASE_URL/api/generate` with a facts-only system prompt. HTTP errors raise `LOCAL_LLM_UNAVAILABLE`. No path falls back to `kiro_cli`.

### 12. Workflows (R12)
Workflow names are checked against `.kiro/workflows/*.workflow.{json,yaml,yml}` before the run. `acp.acp_call` starts `kiro-cli acp --agent-engine v3` with the sanitized env, sends `initialize` and one method, and terminates the process in `finally`. `inspect_workflow_run` validates the id before spawning.

### Headless slash commands
Headless `kiro-cli chat --no-interactive` sends `/hooks`, `/sandbox` and similar text to the model as a prompt, which spends credits. Only `/usage` is handled locally (used by `KiroUsageReader`). The engine must read hook and sandbox state from the stream and the filesystem, never through slash commands.

## Requirement coverage

| Requirement | Component | Tests |
|---|---|---|
| R1.1, R1.2 | `config.py` `Settings.kiro_engine_mode` | `test_kiro_engine.py::test_settings_default_local_and_fail_closed_on_invalid_mode` |
| R1.3, R1.4 | `runner.py` `KiroRunner.resolve_mode` | `test_security_hardening.py` (mode ceiling) |
| R1.5 | `guard.py` `is_test_environment`; `runner.py` `_preflight_kiro_cli`; `SessionRunGuard.acquire` | `test_kiro_engine.py::test_session_run_guard_test_lock_and_limit` |
| R2.1, R2.2 | `runner.py` `_preflight_kiro_cli`, `_has_cli_session` | `test_kiro_engine.py::test_runner_fail_closed_auth_and_missing_binary` |
| R2.3 | `agents.py` `require_known_agent` | `test_kiro_remote_agent.py` |
| R2.4 | `security_hooks.py` `ensure_security_hooks` | `test_security_phase2.py` |
| R2.5 | `_preflight_kiro_cli` order | `test_kiro_engine.py` (auth failure leaves `used == 0`), `test_security_phase2.py` (guard failure leaves `used == 0`) |
| R2.6 | `_preflight_kiro_cli` order (open change) | open (task 19) |
| R3.1–R3.6 | `runner.py` `build_kiro_argv` | `test_kiro_engine.py::test_build_kiro_argv_and_sanitized_env`, `::test_build_argv_adds_sandbox_and_mcp_flags_only_when_requested`, `test_kiro_remote_agent.py` |
| R3.7 | `runner.py` `build_child_env`, `_stream_kiro_cli` | `test_kiro_engine.py::test_build_kiro_argv_and_sanitized_env` |
| R3.8 | `agent_admin.py` `ensure_generated_agent`; `runner.py` `_effective_agent` | `test_agent_admin.py` |
| R4.1 | `config.py` `validate_trust_tools` | `test_security_hardening.py::test_trust_tools_config_rejects_write_shell_and_options` |
| R4.2 | `build_kiro_argv` | `test_kiro_engine.py` (no `--trust-all-tools`, no `-a`) |
| R4.3, R4.4 | `runner.py` `_resolve_trust_tools`, `WORKFLOW_TRUST_TOOLS` | `test_kiro_remote_agent.py`, `test_workflows.py` |
| R4.5, R4.6 | `agents.py` `validate_approval_tokens` | `test_kiro_remote_agent.py` |
| R5.1 | `normalizer.py` `_info_update`, `flush`; `runner.py` gate handling | `test_kiro_remote_agent.py` |
| R5.2, R5.4–R5.6 | `grants.py` `ApprovalGrantStore`; `runner.py` issue and consume | `test_security_hardening.py` |
| R5.3 | `runner.py` + `guardrails.py` `evaluate_action` | `test_security_phase2.py` (`blocked_reason`) |
| R6.1–R6.3, R6.5 | `guard.py` `SessionRunGuard` | `test_kiro_engine.py`, `test_run_caps.py`, `test_security_phase2.py` (restart, daily cap, other account) |
| R6.4 | `guard.py` / `grants.py` (open) | open (task 18) |
| R6.6, R6.7 | `guard.py` (`or None`, `remaining`), `config.py` `kiro_max_runs_per_*` | `test_run_caps.py` |
| R7.1–R7.3 | `security_hooks.py` | `test_security_phase2.py` |
| R7.4 | `.kiro/hooks/guard.py`, `audit.py`, `security-guard.json` | Verified on the board 2026-11-30; no automated test |
| R7.5 | shared rule table (open) | open (task 13) |
| R8.1 | `build_kiro_argv`, `Settings.kiro_sandbox` | `test_kiro_engine.py::test_build_argv_adds_sandbox_and_mcp_flags_only_when_requested` (argv only); runner-level test open (task 17) |
| R8.2–R8.4 | `normalizer.py`, `runner.py`, `packages/shared`, cockpit (open) | open (tasks 14–16) |
| R9.1 | `ndjson.py`, `normalizer.py` | `test_kiro_engine.py::test_ndjson_parser_handles_flat_and_acp_stream_json`, `::test_ndjson_and_runner_parse_kiro_v3_stream_json_without_duplication` |
| R9.2 | `runner.py` `_stream_kiro_cli` | `test_kiro_engine.py::test_runner_subprocess_streams_stdout_json_lines`, `test_kiro_remote_agent.py::test_runner_halts_on_question_and_reports_resumable_session` |
| R9.3–R9.5 | `runner.py` `_stream_kiro_cli`, `_terminate_process` | no dedicated test (task 20) |
| R9.6 | `runner.py` `STREAM_LINE_LIMIT_BYTES` | `test_workflows.py::test_runner_reads_json_lines_longer_than_the_asyncio_default` |
| R9.7 | `routes.py` `stream_kiro_run` | `test_kiro_engine.py::test_api_routes_auth_request_id_and_sse` |
| R10.1–R10.3 | `specs_fs.py`, `routes.py` `/workspace`, `/workspace/file` | `test_kiro_engine.py::test_specs_fs_listing_and_traversal_rejection` |
| R11.1, R11.2 | `runner.py` `_stream_local_ollama`, `_is_board_health_query` | `test_kiro_engine.py::test_local_ollama_injects_live_node_context_and_node_label`, `::test_local_board_health_query_returns_real_telemetry_and_services_tables` |
| R11.3 | `runner.py` `_stream_local_ollama` | no dedicated test (task 20) |
| R12.1, R12.2 | `runner.py` `_stream_kiro_cli` workflow branch; `types.py` workflow name pattern | `test_workflows.py::test_workflow_name_is_validated`; unknown-workflow path untested (task 20) |
| R12.3, R12.4 | `acp.py` | `test_workflows.py` (list, inspect, bad id, RPC error) |

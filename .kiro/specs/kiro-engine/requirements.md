# Requirements — Kiro Engine (`app/kiro/`)

## Overview

The `kiro-engine` module lets `apps/api` run engineering turns through two backends (`local` Ollama and headless `kiro-cli`), stream normalized progress events to the cockpit, gate every write or shell action behind a single-use operator approval, cap live runs, and expose the workspace `.kiro/` folder read-only.

Status markers: requirements without a marker are implemented and checked against the code (`[built]`; the design's coverage table names the tests). Requirements marked **[open]** describe behaviour the code does not have yet; each has an open task in `tasks.md`. **[built, tested]** names a covering test file.

Related: `hybrid-router-and-approvals` (guardrails, approvals, router), `workspace-files-and-preview` (file writes and app preview, which are not Kiro runs), `board-kiro-login` (Kiro account and plan), `security-hardening` (grants, mode ceiling).

Error codes are returned in the standard envelope `{ ok, error: { code, message, field, retryable }, meta }`, or as an SSE `error` event on `POST /api/kiro/runs/stream`.

## Requirements

### R1. Engine mode selection
**User story:** As a board owner, I want the board to decide whether Kiro credits can be spent, so that no client or test spends them by accident.

- R1.1 WHEN `KIRO_ENGINE_MODE` is unset THE SYSTEM SHALL run in `local` mode.
- R1.2 IF `KIRO_ENGINE_MODE` is neither `local` nor `kiro_cli` THEN THE SYSTEM SHALL fail configuration validation at startup.
- R1.3 IF a run sets `mode_override = kiro_cli` AND the board's `KIRO_ENGINE_MODE` is `local` THEN THE SYSTEM SHALL reject it with `403 KIRO_MODE_FORBIDDEN` before any process starts.
- R1.4 WHEN a run sets `mode_override = local` THE SYSTEM SHALL run in `local` mode, whatever the board's mode.
- R1.5 IF a live `kiro_cli` run is requested under pytest (`PYTEST_CURRENT_TEST` set) AND the caller did not explicitly allow live runs THEN THE SYSTEM SHALL reject it with `403 KIRO_TEST_LOCK` and spawn no `kiro-cli` process.

### R2. Preflight checks (fail closed)
**User story:** As an operator, I want a `kiro_cli` run to be refused before it starts when the board is not ready or not safe.

- R2.1 IF the executable named by `KIRO_CLI_BIN` is not on `PATH` THEN THE SYSTEM SHALL reject the run with `503 KIRO_BINARY_NOT_FOUND`.
- R2.2 IF `KIRO_API_KEY` is empty AND `kiro-cli whoami` does not exit with code 0 (5 s timeout) THEN THE SYSTEM SHALL reject the run with `401 KIRO_AUTH_MISSING`.
- R2.3 IF the requested `agent` is neither built in nor defined in the project's `.kiro/agents` THEN THE SYSTEM SHALL reject the run with `400 UNKNOWN_AGENT`.
- R2.4 IF the guard hooks are not in place (see R7) THEN THE SYSTEM SHALL reject the run with `503 KIRO_GUARD_MISSING`.
- R2.5 IF a check in R2.1 to R2.4 or an approval-token check (R4.5, R4.6) fails THEN THE SYSTEM SHALL NOT count the attempt against the run caps.
- R2.6 **[open]** IF the approval-grant check fails (R5.5) THEN THE SYSTEM SHALL NOT count the attempt against the run caps. Today the cap slot is taken before the grant check.

### R3. Command line construction
**User story:** As a board owner, I want every `kiro-cli` invocation built the same safe way, with nothing taken from the shell.

- R3.1 WHEN a `kiro_cli` run starts THE SYSTEM SHALL execute `kiro-cli chat --no-interactive --output-format stream-json` through `asyncio.create_subprocess_exec` without a shell, with the prompt placed after `--`, so the prompt cannot be parsed as an option.
- R3.2 WHEN a run starts THE SYSTEM SHALL pass `--agent-engine` with the request's `engine`, or `KIRO_ENGINE` (default `v3`) when the request has none.
- R3.3 IF a run sets `mode` (`spec`) AND the engine is not `v3` THEN THE SYSTEM SHALL reject it with `400 KIRO_INVALID_ENGINE_MODE`.
- R3.4 WHEN the request or configuration provides them THE SYSTEM SHALL pass `--model` (request, else `KIRO_DEFAULT_MODEL`), `--effort`, `--resume-id`, `--mode` and `--agent`, and SHALL omit each one that is not provided.
- R3.5 WHEN a `kiro_cli` run starts THE SYSTEM SHALL pass `--trust-workspace`.
- R3.6 WHEN `KIRO_SANDBOX` is true THE SYSTEM SHALL pass `--sandbox`, and WHEN `KIRO_REQUIRE_MCP_STARTUP` is true THE SYSTEM SHALL pass `--require-mcp-startup`. WHEN either setting is false THE SYSTEM SHALL omit its flag.
- R3.7 WHEN spawning `kiro-cli` THE SYSTEM SHALL give it only the allow-listed environment variables (`PATH`, `HOME`, `XDG_*`, locale and temp variables), add `KIRO_API_KEY` only when configured, discard its stderr, and run it in the project's workspace directory.
- R3.8 WHEN the request lists `mcp_servers` THE SYSTEM SHALL launch a generated agent (`kd-gen-*`) that carries those servers instead of the requested agent.

### R4. Tool trust
**User story:** As an operator, I want unattended runs limited to read-only tools, with write and shell access only per approved action.

- R4.1 IF `KIRO_TRUST_TOOLS` is empty, contains a wildcard (`*`, `?`, `all`, `trust-all-tools`), an option-like token (leading `-`), or a write or shell tool (`write`, `fs_write`, `shell`, `execute_bash`, `bash`, `use_aws`) THEN THE SYSTEM SHALL fail configuration validation at startup.
- R4.2 WHEN building the command line THE SYSTEM SHALL NOT pass `--trust-all-tools` or `-a`. IF a trust token is `*`, `all`, `trust-all-tools` or contains `*` or `?` THEN THE SYSTEM SHALL reject the run with `400 KIRO_UNSAFE_TOOL_POLICY`.
- R4.3 WHEN a run has no approvals AND uses an agent THE SYSTEM SHALL omit `--trust-tools` so the agent's own allow-list governs. Otherwise it SHALL pass `--trust-tools` with `KIRO_TRUST_TOOLS`, the agent's `allowedTools` and `@server` entries, and the approved tokens, without duplicates.
- R4.4 WHEN a run starts a workflow THE SYSTEM SHALL add only the read-only workflow tools (`read_file`, `grep_search`, `file_search`, `list_directory`, `invoke_sub_agent`, `disclose_context`) and the project's enabled MCP servers, and SHALL NOT add write or shell tokens other than approved ones.
- R4.5 IF an `approve_tools` token is not `fs_write`, `execute_bash`, `@server` or `@server/tool` THEN THE SYSTEM SHALL reject the run with `400 INVALID_APPROVAL_TOKEN`.
- R4.6 IF `approve_tools` contains `execute_bash` AND `KIRO_ALLOW_SHELL_APPROVAL` is false (the default) THEN THE SYSTEM SHALL reject the run with `403 SHELL_APPROVAL_DISABLED`.

### R5. Human approval of write and shell actions
**User story:** As an operator, I want each write or shell action Kiro asks for to need my explicit decision, covering only that action.

- R5.1 WHEN the stream shows a prompt that was cancelled because headless mode cannot answer it THE SYSTEM SHALL emit an `interaction` event, terminate the `kiro-cli` process, and end the run with a result whose `status` is `awaiting_input`, `credits_partial` is true and `pending` holds the prompt.
- R5.2 WHEN the prompt is a tool approval with a supported trust token AND the guardrails do not block it THE SYSTEM SHALL issue a grant bound to the scoped `session_id`, the Kiro session id and the token, return its id as `pending.approval_id`, and expire it after 30 minutes.
- R5.3 IF the prompt is a tool approval AND the guardrails classify the action as `blocked` THEN THE SYSTEM SHALL set `pending.approve_token` to null, add `pending.blocked_reason`, and issue no grant.
- R5.4 WHEN a run carries `approve_tools` THE SYSTEM SHALL consume one unused, unexpired grant per token that matches the same `session_id`, `resume_id` and token, and SHALL mark each grant used.
- R5.5 IF any token has no matching grant THEN THE SYSTEM SHALL reject the run with `403 APPROVAL_NOT_GRANTED` and consume none of the grants.
- R5.6 WHEN the edge API restarts THE SYSTEM SHALL hold no grants, so every earlier approval fails with R5.5.

### R6. Run caps (optional)
**User story:** As an operator who wants a safety net, I want optional run caps, off by default like Kiro itself, that survive restarts and cannot be bypassed by changing session ids. KiroDesk sets no credit limit: the Kiro account signed in on the board pays, and its plan's limit applies.

- R6.1 WHERE `KIRO_MAX_RUNS_PER_SESSION` is above 0 (default 0, no cap), WHEN a session has used that many live runs THE SYSTEM SHALL reject the next `kiro_cli` run with `429 KIRO_RUN_LIMIT_REACHED` and start no process. [built, tested: `test_run_caps.py`]
- R6.2 WHERE `KIRO_MAX_RUNS_PER_DAY` is above 0 (default 0, no cap), WHEN an account has used that many live runs in the current UTC day THE SYSTEM SHALL reject the next `kiro_cli` run with `429 KIRO_DAILY_LIMIT_REACHED`. The account is the `u<id>_` prefix of the scoped session id, or one shared `direct` bucket when there is none. [built, tested: `test_security_phase2.py`]
- R6.3 WHEN a run is admitted THE SYSTEM SHALL save the session and daily counts to `data/run-guard.json`, whether or not a cap is set, and WHEN the edge API restarts THE SYSTEM SHALL load them (daily counts only for the current UTC day). [built, tested: `test_security_phase2.py`]
- R6.4 **[open]** WHERE a cap above 0 is set, WHEN an operator approves an action THE SYSTEM SHALL account for the resumed run so that a normal multi-approval task is not blocked by the per-session cap, using the policy chosen in task 18. With no cap set, nothing is blocked today.
- R6.5 WHEN a run executes in `local` mode THE SYSTEM SHALL NOT count it against any cap.
- R6.6 WHILE a cap is 0, THE SYSTEM SHALL admit every run, keep counting it, and report no remaining runs (`remaining()` returns `None`; the cockpit shows `<used> (no limit)`). [built, tested: `test_run_caps.py::test_no_cap_counts_runs_but_never_blocks`]
- R6.7 IF a cap is negative, or above 1000 per session or 100000 per day, THEN THE SYSTEM SHALL fail configuration validation (`ge=0`, `le=1000` and `le=100000` in `config.py`; the guard itself raises `ValueError` for a negative value). [built, tested: `test_run_caps.py::test_negative_caps_are_rejected`]

### R7. Guard hooks
**User story:** As a board owner, I want destructive commands stopped by Kiro's own PreToolUse hook, in every project.

- R7.1 WHEN `KIRO_REQUIRE_GUARD_HOOKS` is true (the default) AND a `kiro_cli` run targets the default workspace THE SYSTEM SHALL verify that `.kiro/hooks/guard.py` exists and that `security-guard.json` has enabled PreToolUse `shell` and `write` hooks running it, and SHALL NOT rewrite the default workspace.
- R7.2 WHEN a `kiro_cli` run targets another project THE SYSTEM SHALL copy `guard.py` and `audit.py` from the default workspace and write `security-guard.json` into the project's `.kiro/hooks`, replacing symlinks and any edited or deleted copy, before the process starts.
- R7.3 IF the guard cannot be verified or installed (missing source, hooks folder outside the project, write error) THEN THE SYSTEM SHALL reject the run with `503 KIRO_GUARD_MISSING` before any process starts.
- R7.4 WHEN `guard.py` matches a denied command or a protected write path THE SYSTEM SHALL block the tool call by exiting with code 2, and the PostToolUse audit hook SHALL append each tool call to `.kiro/audit/tools.jsonl`.
- R7.5 **[open]** THE SYSTEM SHALL derive the command rules of `app/chat/guardrails.py` and `.kiro/hooks/guard.py` from one rule table, and a test SHALL fail when a command class is blocked by one and allowed by the other.

### R8. Sandbox
**User story:** As a board owner, I want shell commands that Kiro runs to be confined, and to know whether the confinement was active.

- R8.1 WHEN `KIRO_SANDBOX` is true THE SYSTEM SHALL start `kiro-cli` with `--sandbox` (see R3.6).
- R8.2 **[open]** WHEN the stream carries a `sandboxStatus` event THE SYSTEM SHALL record `sandbox_active` and the backend name in the run result.
- R8.3 **[open]** IF `KIRO_SANDBOX` is true AND the stream reports the sandbox as inactive (`sandboxStatus` not active) THEN THE SYSTEM SHALL terminate the process and end the run with the error `KIRO_SANDBOX_INACTIVE`.
- R8.4 **[open]** WHEN a run result carries `sandbox_active` THE SYSTEM SHALL show it in the cockpit run details, and SHALL show "not sandboxed" when `KIRO_SANDBOX` is false.

### R9. Streaming, result and failure handling
**User story:** As an operator, I want live progress and a clear final result, and every failure to stop the run cleanly.

- R9.1 WHILE `kiro-cli` writes JSON Lines THE SYSTEM SHALL parse each line into a `KiroProgressEvent` (`progress`, `tool_call`, `interaction`, `delta`, `error`) and emit it on the SSE stream. IF a line is empty, malformed or plain text THEN THE SYSTEM SHALL keep it as plain output and continue.
- R9.2 WHEN a run ends without waiting for input THE SYSTEM SHALL emit one `result` event with `session_id`, `mode`, `output`, `credits_used` (metered by Kiro), `credits_partial`, `status` (`completed` or `awaiting_input`), `kiro_session_id`, `engine`, `model`, `agent`, `context_usage_pct` and `pending`.
- R9.3 IF the run exceeds `KIRO_TIMEOUT_SECONDS` (at least 420 s for workflow runs) THEN THE SYSTEM SHALL terminate the process (terminate, 3 s grace, kill) and fail with `504 KIRO_TIMEOUT`, retryable.
- R9.4 IF `kiro-cli` exits with a non-zero code THEN THE SYSTEM SHALL fail with `502 KIRO_CLI_FAILED`, not retryable.
- R9.5 IF the client cancels the stream THEN THE SYSTEM SHALL terminate the `kiro-cli` process.
- R9.6 THE SYSTEM SHALL accept stdout lines up to 8 MiB.
- R9.7 IF a run raises a `KiroEngineError` THEN THE SYSTEM SHALL send an SSE `error` event with `code`, `field` and `retryable`. IF it raises anything else THEN THE SYSTEM SHALL send the generic `KIRO_INTERNAL` event without internal details.

### R10. Workspace `.kiro/` inspector
**User story:** As an operator, I want to browse the `.kiro/` content Kiro uses, without any way out of that folder.

- R10.1 WHEN `GET /api/kiro/workspace` is called by an authenticated operator THE SYSTEM SHALL return the steering documents, specs, hooks, workflows, skills and MCP servers found under the project's `.kiro/`.
- R10.2 WHEN `GET /api/kiro/workspace/file` is called THE SYSTEM SHALL return the file's content only if its resolved path is inside the project's `.kiro/` folder and is not the folder itself.
- R10.3 IF a requested path leaves `.kiro/` (traversal or symlink) THEN THE SYSTEM SHALL reject it with `403 INVALID_KIRO_PATH`.

### R11. Local engine
**User story:** As an operator, I want light turns and board-health questions answered at zero credits.

- R11.1 WHEN a `local` run asks about board health (the phrase "board/node/system health", or two or more of temperature, memory, disk, services, CPU/load, uptime) THE SYSTEM SHALL answer from live host telemetry without calling the model, with `credits_used = 0`.
- R11.2 WHEN any other `local` run starts THE SYSTEM SHALL send the prompt to the Ollama model with a system prompt built from live node facts, and report `credits_used = 0`.
- R11.3 IF the Ollama request fails THEN THE SYSTEM SHALL fail with `503 LOCAL_LLM_UNAVAILABLE`, retryable, without fallback to `kiro_cli`.

### R12. Workflows and run history
**User story:** As an operator, I want to start a project workflow and review earlier workflow runs.

- R12.1 IF a run names a workflow that is not in the project's `.kiro/workflows` THEN THE SYSTEM SHALL fail with `404 KIRO_WORKFLOW_NOT_FOUND` before the process starts.
- R12.2 WHEN a workflow run starts THE SYSTEM SHALL send the prompt "Run the workflow <name>." with the optional inputs (at most 500 characters).
- R12.3 WHEN workflow run history is requested THE SYSTEM SHALL query `kiro-cli acp` with a short-lived process (one question, 25 s timeout, sanitized environment) and terminate it afterwards. IF it fails or times out THEN THE SYSTEM SHALL return `KIRO_ACP_FAILED`.
- R12.4 IF a workflow run id does not match `wf_<8 to 32 hex>` THEN THE SYSTEM SHALL reject it with `422 INVALID_WORKFLOW_ID` before starting any process.

## Findings from the board (2026-11-30, kiro-cli 3.5.0)

- A V3 headless run with `--sandbox --trust-workspace --trust-tools fs_read,grep,glob,run_command` reported `sandboxStatus: active, backend: bubblewrap, networkMode: default_blocked` in the stream.
- Inside that run a write inside the workspace succeeded, `touch` in the home directory failed with "Read-only file system", `rm -rf /tmp/...` was stopped by the PreToolUse guard ("recursive force delete") before it ran, and the PostToolUse audit hook appended entries to `.kiro/audit/tools.jsonl`.
- Bubblewrap on Ubuntu 24.04 needs the AppArmor profile installed by `scripts/enable-board-sandbox.sh`.
- In headless mode, slash commands such as `/hooks` or `/sandbox` are not commands: they are sent to the model as prompts and spend credits. `/usage` is the exception: it prints usage without a model call (used by `KiroUsageReader` in `kiro_login.py`). Specs and UI must not rely on other slash commands in headless runs.
- With a per-session cap set (for example `KIRO_MAX_RUNS_PER_SESSION=3`; the default is 0, no cap), each approval resumes Kiro in one more counted run. The first run plus two approvals use all three slots, so the run that would carry a third approval is refused with `KIRO_RUN_LIMIT_REACHED` (code reading of `guard.py` and `runner.py`, not measured on the board). See R6.4.

## Open questions

- Q1. Which accounting policy (A, B or C in design §6) should apply to approval resumes once an operator sets a cap? (R6.4, task 18)
- Q2. Should a missing `sandboxStatus` before the first tool call fail a run when `KIRO_SANDBOX` is true? (R8.3, task 15)
- Q3. Should the cockpit show the optional caps and the remaining runs when they are set, beyond "Runs in this chat"? (R6.6; see `operator-cockpit-web` R3.5)

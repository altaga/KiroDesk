# Requirements — Hybrid Router, Guardrails, Approvals and Edge Surface

## Overview

This spec covers four parts of the edge API (`apps/api`) and the cockpit and BFF that use them:

- the advisory hybrid router (`app/router/`),
- the action guardrails (`app/chat/guardrails.py`),
- operator approvals: the single-use grants for actions Kiro raises (`app/kiro/grants.py`, `runner.py`) and the manual approval queue (`app/chat/approval.py`, `routes.py`),
- the read-only edge surface (`app/edge/`: host metrics and workspace files).

Engine mode selection, run caps, grants and the command line are specified in `kiro-engine`; this spec refers to those requirements instead of repeating them.

Status tags: untagged requirements are implemented and checked against the code (`[built]`). **[tested]** means a test covers it (file named in `design.md`). **[open]** means the code does not do it yet; each has an open task in `tasks.md`. **[removed]** keeps a withdrawn requirement for history.

Related: `workspace-files-and-preview` (file writes, uploads, app preview, `bulk_delete`), `operator-cockpit-web` (BFF), `kiro-engine` (run caps, grants).

Errors use the envelope `{ ok, error: { code, message, field, retryable }, meta }`. Every `/api/*` route in this spec requires the operator token and returns `401` before the body or query is parsed.

## Requirements

### R1. Hybrid intent routing (advisory)
**User story:** As an operator, I want light prompts kept off Kiro credits and a preview of what the router recommends, without the router taking control away from me or from the board owner.

- R1.1 WHEN a request sets `mode_override`, THE SYSTEM SHALL return `target_mode` and `recommended_live_mode` equal to it, `was_manual_override = true`, and `estimated_credits_saved` of 1 for `local` and 0 for `kiro_cli`. [tested]
- R1.2 WHEN there is no override AND the prompt contains an engineering keyword (spec, architecture, refactor, debug, traceback, implement, endpoint, schema, migration, security, audit, deploy, docker, patch, pytest, and the other words in `_HEAVY_PATTERN`), a code fence, or more than 220 characters, THE SYSTEM SHALL set `recommended_live_mode = kiro_cli` and `estimated_credits_saved = 0`. [tested]
- R1.3 WHEN there is no override AND R1.2 does not match, THE SYSTEM SHALL set `recommended_live_mode = local` and `estimated_credits_saved = 1`. [tested]
- R1.4 WHEN there is no override AND the board's `KIRO_ENGINE_MODE` is `local`, THE SYSTEM SHALL set `target_mode = local` and still return the `recommended_live_mode`. WHEN the board mode is `kiro_cli`, THE SYSTEM SHALL set `target_mode` to the recommendation. [tested for the `local` board]
- R1.5 THE SYSTEM SHALL treat the decision as advice: `POST /api/router/decide` SHALL NOT start a run or change run state, and the mode of a run SHALL come only from the run request and the board ceiling.
- R1.6 IF a run asks for `mode_override = kiro_cli` AND the board's `KIRO_ENGINE_MODE` is `local`, THEN THE SYSTEM SHALL reject it with `403 KIRO_MODE_FORBIDDEN`. A run MAY always ask for `local` (see `kiro-engine` R1.3, R1.4). [tested]
- R1.7 WHEN a `local` run asks about board health (see `kiro-engine` R11.1), THE SYSTEM SHALL answer from live telemetry with `credits_used = 0`, without calling the model.
- R1.8 [removed 2026-12-02: KiroDesk sets no credit limit, so the BFF has no monthly credit check and `liveKiroRun` drives nothing (see `operator-cockpit-web` R3.1). Runs spend the credits of the Kiro account signed in on the board.] Formerly: the BFF counted a run with any `mode_override` other than `local` as a live Kiro run for the monthly credit check. [removed]
- R1.9 IF a `/api/router/decide` body has an unknown field, an empty or over-long prompt (1 to 16000 characters), more than 100 history messages, a history role other than `system`, `user` or `assistant`, or `max_history_chars` outside 256 to 32000, THEN THE SYSTEM SHALL return `422`. [partly tested]
- R1.10 **[open]** WHEN the cockpit starts a run, THE SYSTEM SHALL show the operator the routing decision and its reason, as "answered locally, 0 cr" or "sent to Kiro".

### R2. History compaction
**User story:** As an operator, I want long conversations shortened before they go to a remote engine, so prompt size stays predictable.

- R2.1 WHEN the total characters of the history exceed `max_chars` (default 4000) AND the history has more than 4 messages, THE SYSTEM SHALL keep the last 4 messages unchanged and replace the older ones with one `system` message that starts with "Compacted N earlier turns:" and holds one snippet per older turn (`[role]` plus the first 120 characters with whitespace collapsed). [tested]
- R2.2 THE SYSTEM SHALL cut the summary to `max(160, max_chars - characters of the recent messages)` and end it with `...` when cut.
- R2.3 THE SYSTEM SHALL return `chars_saved` as the old total minus the new total, never below 0.
- R2.4 WHEN the total is within `max_chars`, or the history has 4 or fewer messages, THE SYSTEM SHALL return the messages unchanged with `chars_saved = 0`. [tested]
- R2.5 **[open]** WHEN the cockpit calls `router/decide`, THE SYSTEM SHALL send the conversation history, or the spec SHALL state that compaction is an API-only helper. Today the cockpit sends `history: []`, so no compaction happens in production.

### R3. Action guardrails
**User story:** As a board owner, I want destructive actions refused outright and every mutating action gated, with a default of "ask".

- R3.1 WHEN `evaluate_action(tool, target)` runs, THE SYSTEM SHALL lower-case and trim the tool, and test every blocked rule against the target and against `"<tool> <target>"` before any other rule.
- R3.2 IF a blocked rule matches, THEN THE SYSTEM SHALL return `risk = blocked`, `matched_rule` set, and the reason "Action blocked by safety guardrail (<rule>)." A blocked verdict SHALL win over a safe tool name. [tested]
- R3.3 THE SYSTEM SHALL block these classes: recursive or forced `rm` (including split and long flags), `--no-preserve-root`, bulk deletes (`bulk_delete`: recursive `rm` in any flag form, `find -delete`, `find -exec rm`, `git clean -d`, `shutil.rmtree`, `rimraf`, `Remove-Item -Recurse`; see `workspace-files-and-preview` R3.5), `sudo`, `su`, `doas`, `pkexec`, `mkfs`, `fdisk`, `parted`, `wipefs`, `dd if=`, `dd ... of=/dev/`, redirects to `/dev/sd*`, `/dev/nvme*` and `/dev/mmcblk*`, `shutdown`, `reboot`, `halt`, `poweroff`, `curl` or `wget` piped into a shell, the fork bomb, world-writable `chmod` on an absolute path, the cloud metadata address `169.254.169.254`, `git push` with `--force` or `-f`, reading secret files (`.env`, `id_rsa`, `id_ed25519`, `.pem`, `credentials`, `.aws/`, `.ssh/`), and `env` or `printenv` dumps. [tested for the main classes]
- R3.4 WHEN the tool is `read`, `list`, `glob`, `grep`, `health` or `status` AND no blocked rule matched, THE SYSTEM SHALL return `risk = safe`. [tested]
- R3.5 WHEN the tool is `patch`, `write`, `edit`, `delete`, `deploy`, `install`, `run`, `bash`, `shell` or `exec` AND no blocked rule matched, THE SYSTEM SHALL return `risk = requires_approval`. Ordinary commands such as `npm test`, `git status` and `rm build/output.log` SHALL fall here. [tested]
- R3.6 IF the tool is not in either list, THEN THE SYSTEM SHALL return `requires_approval` (fail closed). [tested]
- R3.7 **[open]** THE SYSTEM SHALL block the same command classes in `app/chat/guardrails.py` and in `.kiro/hooks/guard.py`. Today the hook alone blocks `git push` to `main` or `master` and `systemctl stop|disable|mask` of `kirodesk`, `ssh`, `sshd`, `networking` and `NetworkManager`, and the guardrails alone block `su`, `doas`, `pkexec`, `--no-preserve-root`, `dd if=` and the fork bomb. Both SHALL derive from one rule table, and a test SHALL fail when a command class is blocked by one and allowed by the other (same gap as `kiro-engine` R7.5).

### R4. Approvals for actions Kiro raises
**User story:** As an operator, I want to answer each write or shell action Kiro asks for with "Allow once" or "Deny", and never be offered an action the board refuses.

- R4.1 WHEN a `kiro_cli` run stops on a tool-approval prompt, THE SYSTEM SHALL return it in the run result as `pending` with `interaction_type = tool_approval`, `tool_title`, `tool_input` and `approve_token` (the narrowest trust token), and end the run with `status = awaiting_input`.
- R4.2 WHEN a prompt carries an `approve_token`, THE SYSTEM SHALL evaluate `evaluate_action(tool_title or "run", tool_input)`. IF the verdict is `blocked`, THEN THE SYSTEM SHALL set `approve_token` to null, add `blocked_reason` with the verdict reason, and issue no grant. [tested]
- R4.3 WHEN the verdict is not blocked, THE SYSTEM SHALL issue a grant and return its id as `pending.approval_id`. Grants are single use, bound to the scoped `session_id`, the Kiro session id and the token, and expire after 30 minutes (see `kiro-engine` R5.2 to R5.6). [tested]
- R4.4 WHEN the operator chooses "Allow once", THE SYSTEM SHALL resume the run with `approve_tools = [approve_token]`, the same `session_id` and the Kiro session id as `resume_id`. IF no unused, unexpired grant matches, THEN THE SYSTEM SHALL reject it with `403 APPROVAL_NOT_GRANTED`. [tested]
- R4.5 WHEN the operator chooses "Deny", THE SYSTEM SHALL resume the run with a message that tells Kiro not to perform the action and to propose an alternative, and with no `approve_tools`.
- R4.6 IF an approve token is not `fs_write`, `execute_bash`, `@server` or `@server/tool`, THEN THE SYSTEM SHALL reject the run with `400 INVALID_APPROVAL_TOKEN`. IF it is `execute_bash` AND `KIRO_ALLOW_SHELL_APPROVAL` is false (the default), THEN THE SYSTEM SHALL reject the run with `403 SHELL_APPROVAL_DISABLED`. [tested]
- R4.7 WHEN a prompt has no `approve_token`, THE SYSTEM SHALL show "The board refuses this action: <blocked_reason>" (or "This action cannot be approved remotely." when there is no reason) and SHALL render the "Allow once" button disabled. A question prompt (`interaction_type` other than `tool_approval`) SHALL show "Kiro has a question" without approval buttons.
- R4.8 **[open]** IF `KIRO_ALLOW_SHELL_APPROVAL` is false AND the prompt is for a shell action (`approve_token = execute_bash`), THEN THE SYSTEM SHALL NOT offer "Allow once"; it SHALL show that shell approvals are off on this board. Today the cockpit ignores `shell_approval_enabled` from `GET /api/kiro/capabilities`, offers the button, and the resumed run fails with `SHELL_APPROVAL_DISABLED`.
- R4.9 **[open]** WHEN an approval resumes a run AND a cap is set (`KIRO_MAX_RUNS_PER_SESSION` or `KIRO_MAX_RUNS_PER_DAY` above 0; both default to 0, which means no cap), THE SYSTEM SHALL account for the resume under a documented policy, so a normal task with several approvals is not stopped by the per-session cap. Today every resume is a new run that counts, whether or not a cap is set (see `kiro-engine` R6.4).
- R4.10 WHEN a guard hook blocks a command inside a Kiro run (for example `systemctl stop kirodesk-agent`), THE SYSTEM SHALL return the hook's reason to the model and run no command (see `kiro-engine` R7.4). The guardrail check in R4.2 and the hook are two separate layers.

### R5. Manual approval queue
**User story:** As an operator, I want a list of actions that I or my tools registered for a decision, scoped to my account.

- R5.1 WHEN `POST /api/approvals` receives `session_id` (`^[A-Za-z0-9_-]{1,64}$`), `tool` (1 to 64 characters), `target` (1 to 4000) and `reason` (1 to 500) with no other field, THE SYSTEM SHALL evaluate the guardrails first. IF the verdict is `blocked`, THEN THE SYSTEM SHALL return `403 ACTION_BLOCKED` and store nothing. [tested]
- R5.2 WHEN the verdict is not blocked, THE SYSTEM SHALL store a `pending` record with a random 12-character id, the normalized tool, the risk and `created_at`. [tested]
- R5.3 IF the body has an unknown field (for example `status`), THEN THE SYSTEM SHALL return `422`. [tested]
- R5.4 WHEN `GET /api/approvals` is called, THE SYSTEM SHALL filter by `session_id` and by `session_prefix` (`^[A-Za-z0-9_-]{1,32}$`) when given, and SHALL return `422` for a malformed value. The unfiltered list is an operator-only view. [tested]
- R5.5 WHEN a `pending` record receives `approved` or `rejected` (note up to 500 characters), THE SYSTEM SHALL set the status, `decided_at` and `decision_note` under a lock. IF the id is unknown, THEN THE SYSTEM SHALL return `404 APPROVAL_NOT_FOUND`. IF the record is already decided, THEN THE SYSTEM SHALL return `409 APPROVAL_ALREADY_DECIDED`. [tested]
- R5.6 THE SYSTEM SHALL NOT let a decision on a queue record change the trust list of any run. Only a grant (R4.3, R4.4) authorises a write or shell action.
- R5.7 WHEN the BFF lists approvals, THE SYSTEM SHALL replace any `session_prefix` from the client with the caller's own prefix and scope `session_id` values to the caller. [tested for the API prefix filter; BFF has no automated test]
- R5.8 WHEN the BFF receives a decision, THE SYSTEM SHALL first list the caller's own approvals and return `404 NOT_FOUND` when the id is not among them or the check fails. The edge route itself does not know the caller, so ownership is enforced only in the BFF. [BFF has no automated test]
- R5.9 **[open]** THE SYSTEM SHALL bound the queue: expire or prune old records, cap the number stored, and keep decided records long enough for review. Today records live in memory without a cap or expiry and are lost on restart.
- R5.10 **[open]** THE SYSTEM SHALL give owners an audit view of approval decisions (who, what, when), including grants issued, consumed and refused. Today there is none, and grants carry no actor.
- R5.11 **[open]** THE SYSTEM SHALL state in the cockpit that the Approvals tab queue is a manual record (R5.6), or link queue records to runs. Today an approved queue record has no effect.

### R6. Edge host metrics
**User story:** As an operator, I want real host telemetry from the node.

- R6.1 WHEN `GET /api/edge/metrics` is called, THE SYSTEM SHALL return hostname, OS and release, architecture, CPU count, Python version and disk figures for the workspace volume.
- R6.2 WHEN the host exposes them, THE SYSTEM SHALL also return memory, load average, uptime, peak temperature and the state of the allow-listed systemd units. IF a source is unavailable, THEN THE SYSTEM SHALL return `null` for it. [tested]

### R7. Path-safe workspace browsing (read-only)
**User story:** As an operator, I want to browse workspace files read-only, with no way out of the workspace and no secrets.

This section covers only the read routes `GET /api/edge/files` and `GET /api/edge/file`. Creating, editing, renaming, deleting, uploading, downloading and the app preview are specified in `workspace-files-and-preview`, which reuses the path rules below.

- R7.1 IF a path is empty, contains a NUL byte, is absolute, or resolves (after symlinks) outside the workspace root, THEN THE SYSTEM SHALL return `403 INVALID_WORKSPACE_PATH`. [tested]
- R7.2 IF any path segment is `.git`, `.venv`, `PrivateRules`, `.env`, `secrets.env`, `.dev.vars` or starts with `.env.` or `.kd-upload-` (hidden upload and edit staging files), or the file ends in `.pem`, `.key`, `.p12` or `.pfx`, THEN THE SYSTEM SHALL return `403 SENSITIVE_PATH_BLOCKED`, and directory listings SHALL omit such entries and entries that resolve outside the root. [tested]
- R7.3 WHEN a directory or file does not exist, THE SYSTEM SHALL return `404 WORKSPACE_DIR_NOT_FOUND` or `404 WORKSPACE_FILE_NOT_FOUND`. WHEN a file is larger than 131072 bytes, THE SYSTEM SHALL return `413 WORKSPACE_FILE_TOO_LARGE`. [tested]
- R7.4 THE SYSTEM SHALL bound the `path` query parameter to 1 to 512 characters.

### R8. Cockpit and BFF boundaries
- R8.1 THE SYSTEM SHALL let the BFF reach the routes of this spec only through anchored entries of its path allow-list (`^/api/router/decide$`, `^/api/approvals$`, `^/api/approvals/<id>/decision$` with an id of 1 to 64 characters of `A-Za-z0-9_-`, `^/api/edge/metrics$`, `^/api/edge/files$`, `^/api/edge/file$`), with no catch-all, and the browser SHALL NOT call the edge API directly. The owner-only `/api/edge/fs/*` and `/api/edge/preview` entries belong to `workspace-files-and-preview` R6. [built]
- R8.2 THE SYSTEM SHALL NOT return stack traces or internal details in approval, router or edge errors; failures use the envelope in the overview.

## Open questions

- Q1. Should the manual approval queue (R5) stay, be linked to runs, or be removed? Today an approved record changes nothing (R5.6, R5.11, task 22).
- Q2. Should the cockpit send conversation history to `router/decide`, or is `compress_history` an API-only helper (R2.5, task 23)?
- Q3. Which approval-resume accounting policy applies when an operator sets a run cap (R4.9; owned by `kiro-engine` Q on R6.4)?

## Decisions

- No KiroDesk credit limit and no run cap by default; both caps are optional and default to 0 (owner, Dec 2026, see `kiro-engine` R6).

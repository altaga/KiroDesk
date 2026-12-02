# Design — Hybrid Router, Guardrails, Approvals and Edge Surface

## Module layout

```text
apps/api/app/
├── router/
│   ├── intent.py       # RouteDecision + rule-based classify_intent
│   ├── context.py      # compress_history (keeps the last 4 turns)
│   └── routes.py       # POST /api/router/decide
├── chat/
│   ├── guardrails.py   # RiskLevel + evaluate_action (blocked rule table)
│   ├── approval.py     # ApprovalStore: manual queue, pending -> approved | rejected
│   └── routes.py       # GET/POST /api/approvals, POST /api/approvals/{id}/decision
├── kiro/
│   ├── grants.py       # ApprovalGrantStore: single-use grants for prompts Kiro raised
│   ├── agents.py       # validate_approval_tokens
│   └── runner.py       # pending interaction, guardrail check, grant issue, preflight consume
└── edge/
    ├── monitor.py      # host metrics
    ├── files.py        # path-safe file listing and bounded read
    └── routes.py       # GET /api/edge/metrics, /files, /file
.kiro/hooks/guard.py    # PreToolUse guard inside Kiro runs (second layer)
apps/web/src/
├── lib/bff.ts                      # allow-list, session scoping, decision ownership check
└── features/desk/{DeskShell,Conversation,Inspector}.tsx
```

All routers use `dependencies=[Depends(require_operator)]`, so the order is authenticate, then validate. Request models use `ConfigDict(extra="forbid")`.

## Two approval mechanisms

| | Grants (R4) | Manual queue (R5) |
|---|---|---|
| Created by | The runner, when Kiro stops on a prompt | `POST /api/approvals` (cockpit form, operator tools) |
| Decides | The next run: `approve_tools` must match an unused grant | Nothing. It is a record. |
| Store | `ApprovalGrantStore`, in memory, 30 min TTL, 2000 max | `ApprovalStore`, in memory, no TTL, no cap |
| Cockpit | "Allow once" / "Deny" card in the conversation | Approvals tab in the Details panel |

The queue never feeds the trust list. This is deliberate for now (R5.6) and tracked as a gap (R5.11).

## Router (R1, R2)

`classify_intent(prompt, mode_override, default_mode)`:

1. Override set: both modes equal the override; saved is 1 for `local`, 0 for `kiro_cli`.
2. Else heavy signal (`_HEAVY_PATTERN`, a code fence, or more than 220 characters): recommend `kiro_cli`, saved 0.
3. Else recommend `local`, saved 1 (light keyword or up to 120 characters, or the medium default).
4. `target_mode` is `local` when the board's `KIRO_ENGINE_MODE` is `local`, else the recommendation.

`POST /api/router/decide` returns `{decision, compressed_history, chars_saved}` and has no side effect. The cockpit calls it before a new run (not on resume) and only adds `estimated_credits_saved` to a running total; it does not display `reason` or `target_mode` (R1.10 open). The run itself carries `mode_override` (`kiro_cli` when agents, spec mode, MCP servers, workflows or a resume are used; else the picker value, or null for auto).

The board is the ceiling. `KiroRunner.resolve_mode` rejects `kiro_cli` on a `local` board with `KIRO_MODE_FORBIDDEN` and always allows `local` (R1.6). In `local` mode a board-health question is answered from `get_node_metrics` with `credits_used = 0`, and anything else goes to Ollama (R1.7). The cockpit's Auto choice sends no `mode_override`, so the board's `KIRO_ENGINE_MODE` decides; the router result only feeds the "credits saved" counter. There is no monthly credit check in the BFF any more (R1.8 removed).

`compress_history` (R2): if the total exceeds `max_chars` and there are more than 4 messages, it keeps the last 4, builds one `system` summary of the older turns within `max(160, max_chars - recent_chars)`, and reports `max(0, old - new)`. The cockpit sends `history: []`, so this helper is unused in production (R2.5 open).

## Guardrails (R3)

`evaluate_action(tool, target)` returns a `GuardrailVerdict {risk, tool, reason, matched_rule}`.

1. Iterate `_BLOCKED_PATTERNS`; the first match on `target` or `"<tool> <target>"` returns `blocked`.
2. Tool in `_SAFE_TOOLS` returns `safe`.
3. Tool in `_APPROVAL_TOOLS` returns `requires_approval`.
4. Anything else returns `requires_approval` (fail closed).

Callers: `POST /api/approvals` (R5.1) and the runner when Kiro raises a prompt (R4.2). The rules are text heuristics, not a sandbox; the sandbox is `kiro-engine` R8.

### Second layer: `.kiro/hooks/guard.py`
Kiro runs it before every shell or write tool call and the call is blocked on exit code 2. It checks `command`-like fields against `DENIED_COMMANDS` and `path`-like fields against `DENIED_WRITE_PATHS`. It runs inside Kiro runs only, so it also stops commands Kiro never raised as a prompt (R4.10). On the real board `systemctl stop kirodesk-agent` was blocked with "stopping a core service", and `rm -rf` was refused by the API guardrails before Kiro.

| Class | `guardrails.py` | `guard.py` |
|---|---|---|
| `rm -rf` and split or long flags | yes | `-rf`/`-fr` only |
| `sudo` | yes | yes |
| `su`, `doas`, `pkexec` | yes | no |
| `--no-preserve-root`, `dd if=`, fork bomb | yes | no |
| `git push` to `main` or `master` | no | yes |
| `systemctl stop/disable/mask` of core services | no | yes |

The mismatch is R3.7. Planned fix: one rule table (data file or module) imported by both, plus a parity test that runs the same command corpus through both and compares verdicts.

## Approvals raised by Kiro (R4)

```mermaid
sequenceDiagram
  actor Op as Operator
  participant UI as Conversation.tsx
  participant BFF as BFF
  participant R as runner.py
  participant K as kiro-cli
  Op->>UI: prompt
  UI->>BFF: POST kiro/runs/stream
  BFF->>R: run (session_id scoped to the user)
  R->>K: chat --no-interactive ... --trust-tools <read-only>
  K-->>R: tool_approval prompt (cancelled in headless mode)
  R->>R: terminate process, evaluate_action(tool_title, tool_input)
  alt blocked
    R-->>UI: pending {approve_token: null, blocked_reason}
    UI-->>Op: "The board refuses this action: <reason>", no Allow
  else not blocked
    R->>R: grants.issue(session_id, kiro_session_id, token)
    R-->>UI: pending {approve_token, approval_id}
    Op->>UI: Allow once
    UI->>BFF: run with approve_tools=[token], resume_id
    BFF->>R: preflight
    R->>R: validate_approval_tokens, guard.acquire, grants.consume
    R->>K: --resume-id ... --trust-tools <read-only + token>
  end
```

- Preflight order (`runner._preflight_kiro_cli`): binary, auth, agent, guard hooks, `validate_approval_tokens`, run-cap `acquire`, `grants.consume`. Any failure raises before a process starts. `consume` takes all tokens or none (R4.4).
- `validate_approval_tokens` accepts `fs_write`, `execute_bash`, `@server`, `@server/tool`; `execute_bash` additionally needs `KIRO_ALLOW_SHELL_APPROVAL` (R4.6).
- The card in `Conversation.tsx` shows "Allow once" (disabled without `approve_token`) and "Deny". Deny resumes with a refusal message and no tokens (R4.5). The Allow button does not read `shell_approval_enabled`, so a shell prompt on a board with shell approvals off fails after the click (R4.8 open).
- Every resume is a new run for `SessionRunGuard`, which is why a multi-file flow reaches `KIRO_MAX_RUNS_PER_SESSION` (R4.9 open). Options for the decision: count one run per user prompt and exclude approval resumes (simple, still bounded by the daily cap); count resumes at a reduced weight; or raise the session cap on the board. The daily per-account cap stays as the hard bound in every option.

## Manual queue (R5)

`ApprovalStore` keeps `ApprovalRecord {id, session_id, tool, target, reason, risk, status, created_at, decided_at, decision_note}` in a dict under a `threading.Lock`; `decide` checks existence and pending state inside the lock.

Ownership is enforced in the BFF, not at the edge:

- `scopeSessionId(user.id, ...)` prefixes `session_id` in bodies and queries, so created records carry `u<id>_...`.
- Listing replaces `session_prefix` with `sessionPrefix(user.id)`.
- Before forwarding a decision, the BFF lists the caller's approvals and returns `404 NOT_FOUND` if the id is absent or the call fails (fail closed).
- The edge `decide` route is only reachable with the operator token, which the browser never has.

Open: bounding and retention (R5.9), audit view (R5.10), and explaining or linking the queue (R5.11). A design for the audit view: append one JSON line per event (`grant_issued`, `grant_consumed`, `grant_refused`, `queue_decided`) to `.kiro/audit/approvals.jsonl` beside `tools.jsonl`, with the scoped session id and the actor taken from the session, never from the body; show it to owners in the Details panel.

## Edge surface (R6, R7)

- `get_node_metrics` reads stdlib and `/proc` and `/sys` sources; each optional source returns `None` on failure. Services come from `systemctl show` for an allow-listed unit set, without a shell.
- `resolve_workspace_path` rejects empty, NUL and absolute paths, resolves symlinks, requires `is_relative_to(root)`, then checks `_SENSITIVE_SEGMENTS`, `.env.*` and the key suffixes. Listings skip sensitive entries and entries resolving outside the root. File reads are capped at 131072 bytes. `_is_sensitive_parts` also hides `.kd-upload-*` staging files. Writes, uploads and the preview are designed in `workspace-files-and-preview`.

## Error codes

`ACTION_BLOCKED` 403, `APPROVAL_NOT_FOUND` 404, `APPROVAL_ALREADY_DECIDED` 409, `APPROVAL_NOT_GRANTED` 403, `INVALID_APPROVAL_TOKEN` 400, `SHELL_APPROVAL_DISABLED` 403, `KIRO_MODE_FORBIDDEN` 403, `INVALID_WORKSPACE_PATH` 403, `SENSITIVE_PATH_BLOCKED` 403, `WORKSPACE_DIR_NOT_FOUND` 404, `WORKSPACE_FILE_NOT_FOUND` 404, `WORKSPACE_FILE_TOO_LARGE` 413. BFF: `NOT_FOUND` 404 for a decision on an id the caller does not own.

## Requirement coverage

| Requirement | Component / flow | Tests |
|---|---|---|
| R1.1 to R1.4 | `intent.py` `classify_intent` | `test_classify_intent_hybrid_and_manual_override` |
| R1.5 | `router/routes.py` (no side effects) | none |
| R1.6 | `KiroRunner.resolve_mode` | `test_security_hardening.py::test_local_board_refuses_kiro_cli_but_allows_local` |
| R1.7 | `runner.py` local branch, `get_node_metrics` | `test_kiro_engine.py::test_local_board_health_query_returns_real_telemetry_and_services_tables` |
| R1.8 | removed (no code) | none |
| R1.9 | `RouterDecideRequest` | 401 path in `test_router_and_approval_endpoints_lifecycle` |
| R1.10 | Open: `DeskShell.tsx` / `Conversation.tsx` | none |
| R2.1 to R2.4 | `context.py` `compress_history` | `test_compress_history_compacts_only_when_oversized` |
| R2.5 | Open: `DeskShell.tsx` sends `history: []` | none |
| R3.1 to R3.6 (R3.3 incl. `bulk_delete`) | `guardrails.py` `evaluate_action` | `test_guardrails_classify_safe_approval_and_blocked`, `test_security_phase2.py::test_guardrails_close_known_bypasses`, `::test_guardrails_still_allow_ordinary_work` |
| R3.7 | Open: shared rule table for `guardrails.py` and `guard.py` | none |
| R4.1 to R4.3 | `runner.py` pending block, `grants.issue` | `test_security_hardening.py::test_write_is_trusted_only_for_the_prompt_the_board_raised`, `test_security_phase2.py::test_blocked_command_is_never_offered_for_approval` |
| R4.4 | `_preflight_kiro_cli`, `grants.consume` | `test_security_hardening.py` (grant tests) |
| R4.5 | `Conversation.tsx` Deny path | none |
| R4.6 | `agents.py` `validate_approval_tokens` | `test_kiro_remote_agent.py` |
| R4.7 | `Conversation.tsx` decision card | none |
| R4.8 | Open: `Conversation.tsx` ignores `shell_approval_enabled` | none |
| R4.9 | Open: `guard.py` run accounting (kiro-engine R6.4) | none |
| R4.10 | `.kiro/hooks/guard.py`, `security_hooks.py` | `test_security_phase2.py` (install and repair only); behaviour verified on the board |
| R5.1 to R5.5 | `chat/routes.py`, `approval.py` | `test_router_and_approval_endpoints_lifecycle` |
| R5.4 | `list_approvals` filters | `test_approvals_scope.py` |
| R5.6 | Absence of any link between `ApprovalStore` and `ApprovalGrantStore` | none |
| R5.7, R5.8 | `bff.ts` scoping and ownership check | none |
| R5.9 to R5.11 | Open: store limits, audit log, cockpit copy | none |
| R6.1, R6.2 | `edge/monitor.py`, `edge/routes.py` | `test_edge_metrics_and_path_safe_file_explorer`, `test_edge_monitor_linux_parsers_handle_real_and_missing_files`, `test_parse_systemctl_show_output_and_missing_systemctl` |
| R7.1 to R7.4 | `edge/files.py`, `edge/routes.py` | `test_edge_metrics_and_path_safe_file_explorer` |
| R8.1 | `bff.ts` allow-list | none |
| R8.2 | `main.py` error envelopes | `test_router_and_approval_endpoints_lifecycle` (envelope codes) |

# Security hardening: requirements

Source: architecture audit of the promises in README.md, the steering files and the login page. Each requirement closes a gap where the code did not do what the product promises.

Components: edge API `apps/api/app/kiro/` (`runner.py`, `grants.py`, `guard.py`, `security_hooks.py`, `config.py`) and `app/chat/guardrails.py`; Cloud Relay `apps/cloud/src/` (`auth.ts`, `session.ts`, `boards.ts`, `index.ts`, `chats.ts`, migration `0007_board_members.sql`); BFF `apps/web/src/lib/` (`bff.ts`, `auth.ts`, `meter.ts`); `apps/board-emu`. Tests: `apps/api/tests/test_security_hardening.py`, `test_security_phase2.py`, `test_run_caps.py`. There is no automated test for the Cloud Relay or the BFF (see `outbound-relay-and-agent` task 15 and `operator-cockpit-web` task 6).

Related: `kiro-engine` (modes, grants, caps), `hybrid-router-and-approvals` (guardrails), `operator-cockpit-web` (BFF), `board-lifecycle`.

Status tags: `[built, tested]` verified in code and covered by a test; `[built]` verified in code, no test; `[open]` not built, with a task; `[removed]` withdrawn, with date and reason.

## R1. The board decides the engine mode

- R1.1 WHEN a run asks for `mode_override = kiro_cli` AND the board's `KIRO_ENGINE_MODE` is `local`, THEN the edge API SHALL reject the run with `403 KIRO_MODE_FORBIDDEN` and start no kiro-cli process. [built, tested: `test_security_hardening.py`]
- R1.2 A run MAY always ask for `local`, even on a `kiro_cli` board. [built, tested: `test_security_hardening.py`]

## R2. Approvals are bound to the action Kiro asked for

- R2.1 WHEN a kiro-cli run stops on a tool-approval prompt, THEN the edge API SHALL record a grant for that session, that Kiro session and the narrowest trust token, and return its id with the pending prompt. [built, tested: `test_security_hardening.py`]
- R2.2 WHEN a run carries `approve_tools`, THEN each token SHALL match an unused, unexpired grant for the same `session_id` and the same Kiro session (`resume_id`). Otherwise the run SHALL be rejected with `403 APPROVAL_NOT_GRANTED`. [built, tested: `test_security_hardening.py`]
- R2.3 A grant SHALL be single use and expire after 30 minutes. [built, tested: `test_security_hardening.py`]
- R2.4 `KIRO_TRUST_TOOLS` SHALL reject write and shell tools (`write`, `fs_write`, `shell`, `execute_bash`, `bash`) and any option-like token, at configuration load. [built, tested: `test_security_hardening.py`]

## R3. The cloud identifies the user from the session, not from the request body

- R3.1 Every user-scoped Cloud Relay route SHALL resolve the caller from the session token sent by the BFF (`X-KD-Session`). It SHALL NOT accept `user_id` or `actor_id` from the body. [built]
- R3.2 WHEN the session is missing, expired or belongs to a disabled user, THEN the route SHALL return `401`. [built]
- R3.3 The Cloud Relay SHALL never return a password hash. [built]
- R3.4 Login SHALL be verified in the Cloud Relay: the BFF gets the salt and parameters (`login/begin`), derives the key, and the Cloud Relay compares it (`login/finish`) and creates the session. Unknown emails SHALL get stable fake parameters. [built]
- R3.5 The Cloud Relay SHALL store only a SHA-256 of the derived key (`scrypt2$...`). Existing hashes SHALL be upgraded on the next successful login. [built]
- R3.6 Sessions SHALL only be created by a successful login or registration. The open "create session for user id" route SHALL be removed. [built]
- R3.7 Changing email or password SHALL require proof of the current password (`current_proof`), checked in the Cloud Relay. [built]

## R4. Per-user board access

- R4.1 An owner SHALL see and use every board. A member SHALL see and use only boards an owner assigned to them (`canUseBoard`, table `board_members`). [built]
- R4.2 The relay proxy SHALL check board access for the signed-in user and return `404` for a board the user cannot use. [built]
- R4.3 Owners SHALL be able to assign and unassign members per board in the cockpit (`boards/members`, `boards/assign`, `BoardsPanel` Access). [built]
- R4.4 The unscoped device list route SHALL be removed. [built]

## R5. Usage metering and request bodies (no credit checks)

KiroDesk sets no credit limit; the Kiro account signed in on the board pays and its plan's limit applies. This section keeps only what protects the metering and the request boundary.

- R5.1 The BFF SHALL reject mutating proxy requests with a body that is not `application/json` (`415 UNSUPPORTED_MEDIA_TYPE`). [built]
- R5.2 Credits reported by a run SHALL be recorded for display even if the browser closes the stream early. [built]
- R5.3 [removed 2026-12-02: credit checks cannot be skipped] The earlier goal, that the BFF checks a monthly credit limit before every run, was withdrawn because KiroDesk has no credit limit (see `operator-cockpit-web` R3.1). [removed]

## R6. Safe emulator defaults

- R6.1 `board-emu` SHALL NOT ship a default operator token, and SHALL publish the API only on `127.0.0.1`. [built]

## R7. Secrets

- R7.1 The cloud operator token SHALL be rotated to a new random value, distinct from every board's local token. [built: operational, recorded in `tasks.md` task 8; not verifiable from source]

## R8. Guard hooks in every project (phase 2)

- R8.1 Before a kiro_cli run, the edge API SHALL make sure the project carries the KiroDesk PreToolUse guard (shell and write) and the audit hook, copying them from the default workspace and restoring edited or deleted copies. [built, tested: `test_security_phase2.py`]
- R8.2 WHEN the guard cannot be put in place, THEN the run SHALL be refused with 503 KIRO_GUARD_MISSING before any process starts. [built, tested: `test_security_phase2.py`]
- R8.3 New projects SHALL be created with the guard installed. [built, tested: `test_security_phase2.py`]

## R9. Guardrails on the execution path (phase 2)

- R9.1 WHEN Kiro stops for approval of a command the guardrails forbid, THEN no grant SHALL be issued and the cockpit SHALL show why. [built, tested: `test_security_phase2.py`]
- R9.2 The guardrails SHALL block split or long-form flags (`rm -r -f`, `--no-preserve-root`) and `su`, `doas` and `pkexec`. Full parity with `.kiro/hooks/guard.py` (for example `git push` to `main`) is not built; it is `kiro-engine` R7.5 and task 13. [built, tested: `test_security_phase2.py`]

## R10. Optional run caps (phase 2)

Both caps default to 0, which means no cap, like Kiro itself (see `kiro-engine` R6). Runs are counted and the counts are saved whether or not a cap is set.

- R10.1 WHERE `KIRO_MAX_RUNS_PER_SESSION` is above 0, per-session run counts SHALL survive an edge API restart, so the cap still applies after it. [built, tested: `test_security_phase2.py::test_run_caps_survive_restart_and_session_rotation`]
- R10.2 WHERE `KIRO_MAX_RUNS_PER_DAY` is above 0, live runs SHALL also be capped per account per UTC day, so rotating session ids does not bypass the cap. [built, tested: `test_security_phase2.py::test_run_caps_survive_restart_and_session_rotation`]

## R11. Honest product copy (phase 3)

- R11.1 The README, login page, site metadata, steering and setup docs SHALL describe what leaves the board (chat history in Cloud DB; prompts and read files to Kiro in kiro_cli mode) and SHALL NOT list features that do not exist (terminal, background jobs, vault). [built: a search of README, EDGE_SETUP, layout and LoginPanel found no such claim]

## Open questions

- Q1. The Cloud Relay (R3, R4) and the BFF (R5) have no automated tests; they were checked by hand and end to end (task 7). The owning tasks are `outbound-relay-and-agent` task 15 (cloud runner) and `operator-cockpit-web` task 6 (web runner). Is that enough, or should the session and board-access routes get tests first?
- Q2. How should the rotation in R7.1 be re-checked over time, since it cannot be seen in the repository?
- Q3. Should R9.2 be restated as full parity once `kiro-engine` task 13 ships?

# Security hardening: requirements

Source: architecture audit of the promises in README.md, the steering files and the login page. Each requirement closes a gap where the code did not do what the product promises.

## R1. The board decides the engine mode

- R1.1 WHEN a run asks for `mode_override = kiro_cli` AND the board's `KIRO_ENGINE_MODE` is `local`, THEN the edge API SHALL reject the run with `403 KIRO_MODE_FORBIDDEN` and start no kiro-cli process.
- R1.2 A run MAY always ask for `local`, even on a `kiro_cli` board.

## R2. Approvals are bound to the action Kiro asked for

- R2.1 WHEN a kiro-cli run stops on a tool-approval prompt, THEN the edge API SHALL record a grant for that session, that Kiro session and the narrowest trust token, and return its id with the pending prompt.
- R2.2 WHEN a run carries `approve_tools`, THEN each token SHALL match an unused, unexpired grant for the same `session_id` and the same Kiro session (`resume_id`). Otherwise the run SHALL be rejected with `403 APPROVAL_NOT_GRANTED`.
- R2.3 A grant SHALL be single use and expire after 30 minutes.
- R2.4 `KIRO_TRUST_TOOLS` SHALL reject write and shell tools (`write`, `fs_write`, `shell`, `execute_bash`, `bash`) and any option-like token, at configuration load.

## R3. The cloud identifies the user from the session, not from the request body

- R3.1 Every user-scoped Cloud Relay route SHALL resolve the caller from the session token sent by the BFF (`X-KD-Session`). It SHALL NOT accept `user_id` or `actor_id` from the body.
- R3.2 WHEN the session is missing, expired or belongs to a disabled user, THEN the route SHALL return `401`.
- R3.3 The Cloud Relay SHALL never return a password hash.
- R3.4 Login SHALL be verified in the Cloud Relay: the BFF gets the salt and parameters, derives the key, and the Cloud Relay compares it and creates the session. Unknown emails SHALL get stable fake parameters.
- R3.5 The Cloud Relay SHALL store only a SHA-256 of the derived key. Existing hashes SHALL be upgraded on the next successful login.
- R3.6 Sessions SHALL only be created by a successful login or registration. The open "create session for user id" route SHALL be removed.
- R3.7 Changing email or password SHALL require proof of the current password, checked in the Cloud Relay.

## R4. Per-user board access

- R4.1 An owner SHALL see and use every board. A member SHALL see and use only boards an owner assigned to them.
- R4.2 The relay proxy SHALL check board access for the signed-in user and return `404` for a board the user cannot use.
- R4.3 Owners SHALL be able to assign and unassign members per board in the cockpit.
- R4.4 The unscoped device list route SHALL be removed.

## R5. Credit checks cannot be skipped

- R5.1 The BFF SHALL reject mutating proxy requests with a body that is not `application/json` (`415`).
- R5.2 Credits reported by a run SHALL be recorded even if the browser closes the stream early.

## R6. Safe emulator defaults

- R6.1 `board-emu` SHALL NOT ship a default operator token, and SHALL publish the API only on `127.0.0.1`.

## R7. Secrets

- R7.1 The cloud operator token SHALL be rotated to a new random value, distinct from every board's local token.

## R8. Guard hooks in every project (phase 2)

- R8.1 Before a kiro_cli run, the edge API SHALL make sure the project carries the KiroDesk PreToolUse guard (shell and write) and the audit hook, copying them from the default workspace and restoring edited or deleted copies.
- R8.2 WHEN the guard cannot be put in place, THEN the run SHALL be refused with 503 KIRO_GUARD_MISSING before any process starts.
- R8.3 New projects SHALL be created with the guard installed.

## R9. Guardrails on the execution path (phase 2)

- R9.1 WHEN Kiro stops for approval of a command the guardrails forbid, THEN no grant SHALL be issued and the cockpit SHALL show why.
- R9.2 The guardrails SHALL block the same command classes as guard.py, including split or long-form flags (rm -r -f, --no-preserve-root) and su/doas/pkexec.

## R10. Persistent run caps (phase 2)

- R10.1 Per-session run counts SHALL survive an edge API restart.
- R10.2 Live runs SHALL also be capped per account per UTC day (KIRO_MAX_RUNS_PER_DAY), so rotating session ids does not bypass the cap.

## R11. Honest product copy (phase 3)

- R11.1 The README, login page, site metadata, steering and setup docs SHALL describe what leaves the board (chat history in Cloud DB; prompts and read files to Kiro in kiro_cli mode) and SHALL NOT list features that do not exist (terminal, background jobs, vault).

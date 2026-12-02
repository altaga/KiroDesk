# Security hardening: design

## Edge API (`apps/api`)

### Engine mode ceiling (R1)
`KiroRunner.resolve_mode` returns `local` when asked, and the board mode otherwise. A `kiro_cli` request on a `local` board raises `KIRO_MODE_FORBIDDEN` before any process starts.

### Approval grants (R2)
New `app/kiro/grants.py` with an in-memory, thread-safe `ApprovalGrantStore`:

| Field | Meaning |
|---|---|
| `id` | Random id returned to the cockpit as `pending.approval_id` |
| `session_id` | Scoped session that hit the prompt |
| `kiro_session_id` | Kiro session to resume |
| `token` | Narrowest trust token (`fs_write`, `execute_bash`, `@server/tool`) |
| `expires_at` | Now + 30 min |
| `used` | Set when a run consumes it |

The runner issues a grant when a run stops on a tool-approval prompt. `_preflight_kiro_cli` calls `consume(session_id, resume_id, approve_tools)` before the stream starts. A restart clears the store, which fails closed: the operator re-runs and approves again. The cockpit already resends the same `session_id`, `resume_id` and `approve_token`, so no UI change is needed.

`KIRO_TRUST_TOOLS` validation rejects write and shell tools and option-like tokens.

## Cloud Relay (`apps/cloud`)

### Caller identity (R3)
`index.ts` keeps the operator bearer check (the BFF is the only client), then resolves `actor` from the `X-KD-Session` header: SHA-256 of the raw token, looked up in `sessions` joined with active `users`, with the same absolute and idle limits as before. User-scoped handlers take `actor` and no longer read `user_id` or `actor_id` from the body.

Routes that need no session: `GET /v1/auth/status`, `register`, `login/begin`, `login/finish`, `sessions/verify`, `sessions/revoke`, the public pairing claim and the agent socket.

### Login without exposing hashes (R3.3 to R3.6)
- `login/begin {email, ip_key}` returns `{locked, kdf: {n, r, p, salt, keylen}}`. For an unknown email the salt is `sha256(operator token + email)`, so repeated calls look the same.
- The BFF runs scrypt with those parameters and calls `login/finish {email, ip_key, proof, token_hash, user_agent, ip_hash}`.
- The Cloud Relay compares `proof` with the stored value in constant time. On success it creates the session. On failure it records the attempt and returns `401 AUTH_INVALID`.
- Stored format v2 is `scrypt2$N$r$p$salt$sha256hex(derived key)`. A v1 value (`scrypt$...$derived key`) still verifies, and is rewritten to v2 after a successful login. `register` and `account/update` accept the v1 format from the BFF and store v2.
- `register` takes `token_hash` and creates the session itself. `POST /v1/auth/sessions` is removed.
- `account/update` takes the actor from the session and requires `current_proof`.

### Board access (R4)
Migration `0007_board_members.sql` adds `board_members(device_id, user_id, created_at)`. `canUseBoard(actor, deviceId)` is true for owners and for assigned members. It is used by `boards/list` and the device proxy. New owner routes are `boards/members` (list) and `boards/assign`. `GET /v1/devices` is removed.

## Web BFF (`apps/web`)
- `authCall(path, body, method, session)` sends `X-KD-Session` when a session token is passed. `callForUser` becomes `callAsUser(path, request, extra)`.
- The login, register and account flows use `login/begin` and `login/finish`, with no password hash in the response.
- The proxy to a board forwards the session token, so the Cloud Relay checks board access.
- Mutating proxy requests with a body must be JSON (R5.1). `meterRunStream` also records on cancel (R5.2).
- `BoardsPanel` gets a members list for owners.

## Rollout (R7)
1. Apply migration 0007 to remote Cloud DB.
2. Generate a new operator token, then set it as the Cloud Relay secret `OPERATOR_TOKEN` and as Vercel `KIRODESK_OPERATOR_TOKEN` without printing it.
3. Deploy the Cloud Relay, then Vercel. Sessions created before the deploy keep working, because the session format does not change.

## Run caps and metering (R5, R10)

The BFF has no credit check: `usageCheck` in `apps/cloud/src/chats.ts` returns `limit: null, exceeded: false`, and `meterRunStream` only records credits for display. The edge run caps default to 0 (no cap); counts are still kept and saved to `run-guard.json` (see `kiro-engine` R6).

## Requirement coverage

| Requirements | Implemented in | Tests |
|---|---|---|
| R1.1, R1.2 | `runner.py` `resolve_mode` | `test_security_hardening.py` |
| R2.1 to R2.3 | `grants.py`, `runner.py` | `test_security_hardening.py` |
| R2.4 | `config.py` `validate_trust_tools` | `test_security_hardening.py` |
| R3.1 to R3.7 | `apps/cloud/src/session.ts`, `auth.ts`, `chats.ts`, `index.ts` | none (hand-run end-to-end checks, task 7) |
| R4.1 to R4.4 | `session.ts` `canUseBoard`, `boards.ts`, `index.ts`, migration `0007_board_members.sql`, `BoardsPanel.tsx` | none |
| R5.1 | `apps/web/src/lib/bff.ts` body checks | none |
| R5.2 | `apps/web/src/lib/meter.ts` `meterRunStream` | none |
| R5.3 | removed | n/a |
| R6.1 | `apps/board-emu/docker-compose.yml` | none |
| R7.1 | operational (task 8) | none |
| R8.1 to R8.3 | `app/kiro/security_hooks.py` | `test_security_phase2.py` |
| R9.1, R9.2 | `runner.py`, `app/chat/guardrails.py` | `test_security_phase2.py` |
| R10.1, R10.2 | `app/kiro/guard.py` `SessionRunGuard`, `run-guard.json` | `test_security_phase2.py`, `test_run_caps.py` |
| R11.1 | README, `LoginPanel.tsx`, `layout.tsx`, steering, `docs/EDGE_SETUP.md` | none |

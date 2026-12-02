# Security hardening: tasks

## Done

- [x] 1. Edge engine mode ceiling (R1)
  - [x] 1.1 `resolve_mode` rejects `kiro_cli` on a `local` board with `KIRO_MODE_FORBIDDEN`
  - [x] 1.2 Tests: forbidden upgrade, allowed downgrade
- [x] 2. Edge approval grants (R2)
  - [x] 2.1 `app/kiro/grants.py` store with issue and consume, 30 min TTL, single use
  - [x] 2.2 Runner issues a grant on a gated tool approval and returns `approval_id`
  - [x] 2.3 Preflight consumes grants for `approve_tools`, else `APPROVAL_NOT_GRANTED`
  - [x] 2.4 `KIRO_TRUST_TOOLS` rejects write, shell and option-like tokens
  - [x] 2.5 Tests (`tests/test_security_hardening.py`)
- [x] 3. Cloud caller identity and login (R3)
  - [x] 3.1 Resolve actor from `X-KD-Session` (`src/session.ts`)
  - [x] 3.2 `login/begin` returns KDF params only; `login/finish` verifies and creates the session
  - [x] 3.3 v2 password storage and upgrade on login
  - [x] 3.4 `register` creates the session; remove `POST /v1/auth/sessions`
  - [x] 3.5 `account/update` requires `current_proof`
  - [x] 3.6 Invites, users, chats and usage use the actor
- [x] 4. Board access (R4)
  - [x] 4.1 Migration `0007_board_members.sql`
  - [x] 4.2 `boards/list`, proxy and chat board checks use `canUseBoard`
  - [x] 4.3 `boards/members` and `boards/assign` routes; remove `GET /v1/devices`
  - [x] 4.4 Cockpit members list for owners (`BoardsPanel` → Access)
- [x] 5. Web BFF (R3, R5)
  - [x] 5.1 Session-carrying `authCall`; update every call site
  - [x] 5.2 New login, register and account flows
  - [x] 5.3 JSON-only mutating proxy requests; record usage on stream cancel
- [x] 6. board-emu defaults (R6)
- [x] 7. Verification: pytest, tsc for web and cloud, local Cloud Relay end-to-end test (45 checks) and BFF end-to-end test (28 checks). Hand-run; these checks are not part of an automated suite. `next build` compiles, type-checks and renders; its final trace step fails only on this Windows machine, so the build is confirmed on Vercel.
- [x] 8. Rollout (R7): migration 0007 applied to remote Cloud DB, operator token rotated on the Cloud Relay and Vercel, Cloud Relay deployed (version 8d50151c), web deployed to production, smoke test passed
- [x] 9. Guard hooks in every project (R8): app/kiro/security_hooks.py, preflight check, project creation
- [x] 10. Guardrails on approvals and closed bypasses (R9); cockpit shows blocked_reason
- [x] 11. Persistent per-session and per-account daily run counts and optional caps, which default to 0 (no cap) (R10)
- [x] 12. Honest copy: README, LoginPanel, layout metadata, steering (product, tech, structure), EDGE_SETUP; unit file renamed to kirodesk-agent.service (R11)
- [x] 13. Verification: pytest, web type check
- [x] 14. Withdraw the credit check goal (R5.3 removed 2026-12-02): no usage check in the BFF, `usageCheck` returns no limit

## Open

- [ ] 15. Automated tests for the Cloud Relay session, login, account and board-access routes (R3, R4). Needs the Cloud Relay test runner owned by `outbound-relay-and-agent` task 15; this task adds the cases (401 without a session, member gets 404 for an unassigned board, no hash in any response, `current_proof` required)
- [ ] 16. Automated tests for the BFF body rule and usage recording on cancel (R5.1, R5.2). Needs the web test runner owned by `operator-cockpit-web` task 6
- [ ] 17. State R9.2 as full parity once `kiro-engine` task 13 ships (R9.2)

# Implementation Tasks — Hybrid Router, Guardrails, Approvals and Edge Surface

`- [x]` means verified in code (and tests where noted). `- [ ]` is open. Run `pytest` in `apps/api` and `npx tsc --noEmit` in `apps/web` before closing any task.

## Done (verified in code)

- [x] 1. Router: `classify_intent`, `compress_history`, `POST /api/router/decide` (R1.1 to R1.5, R1.9, R2.1 to R2.4)
- [x] 2. Guardrails: blocked rule table, safe and approval tool lists, fail-closed default (R3.1 to R3.6)
- [x] 3. Manual approval queue and API: create with guardrail check, list with `session_id` and `session_prefix`, decide with 404 and 409 (R5.1 to R5.5)
- [x] 4. Edge metrics and path-safe file explorer, with tests (R6, R7)
- [x] 5. Routers mounted in `apps/api/app/main.py` (R1.5, R5, R6, R7)
- [x] 6. Tests in `test_router_approvals_edge.py` and `test_approvals_scope.py` under `KIRO_ENGINE_MODE=local` (R1 to R3, R5, R6, R7)
- [x] 7. Engine ceiling: `KIRO_MODE_FORBIDDEN` on a `local` board, `local` always allowed (R1.6)
- [x] 8. Local board-health answers from live telemetry at 0 credits, tested (R1.7)
- [x] 9. Single-use grants bound to the Kiro session and the prompt Kiro raised; resume consumes them or fails with `APPROVAL_NOT_GRANTED` (R4.1, R4.3, R4.4)
- [x] 10. Blocked actions get no approve token: `blocked_reason` set, no grant, cockpit shows "The board refuses this action: <reason>" and no usable Allow button (R4.2, R4.7)
- [x] 11. Approve token validation and shell approvals off by default (`KIRO_ALLOW_SHELL_APPROVAL`) (R4.6)
- [x] 12. Guardrails close split-flag, `su`, `--no-preserve-root` and secret-read bypasses, tested (R3.2 to R3.5)
- [x] 13. Guard hook in every project blocks commands inside Kiro runs; verified on the board with `systemctl stop kirodesk-agent` (R4.10)
- [x] 14. BFF scoping: session ids prefixed per user, approval listing forced to the caller's prefix, decision ownership check returns 404 (R5.7, R5.8)
- [x] 15. BFF allow-list for router, approvals and edge routes (R8.1)
- [x] 16.1 Withdraw R1.8: the BFF no longer checks a monthly credit limit (R1.8, removed 2026-12-02)
- [x] 16.2 `bulk_delete` guardrail class and hidden `.kd-upload-*` staging files; specified in `workspace-files-and-preview` and referenced by R3.3 and R7.2 (R3.3, R7.2)

## Open

- [ ] 16. Guardrail and hook parity (`git push` to `main`/`master` and `systemctl stop|disable|mask` of core services missing in guardrails; `su`, `doas`, `pkexec`, `--no-preserve-root`, `dd if=`, fork bomb missing in the hook). Owned by `kiro-engine` task 13 (one shared rule table plus a parity test); this spec only tracks R3.7 against it (R3.7)
- [ ] 17. Approval-resume run accounting. Owned by `kiro-engine` task 18. It matters only when an operator sets a cap above 0 (`KIRO_MAX_RUNS_PER_SESSION` and `KIRO_MAX_RUNS_PER_DAY` default to 0, no cap); the test case is a three-file task on a board with `KIRO_MAX_RUNS_PER_SESSION=3`, and the daily cap stays the hard bound (R4.9)
- [ ] 18. Show the routing decision in the cockpit with its reason: "answered locally, 0 cr" or "sent to Kiro", from the decision and the run result `credits_used` (R1.10)
- [ ] 19. Approval retention: prune and cap `ApprovalStore`, keep decided records for a set period, and test the limits (R5.9)
- [ ] 20. Approval audit log and owner view: record grant issued, consumed and refused, and queue decisions, with the actor from the session, never from the body, and no secrets or full command output (R5.10)
- [ ] 21. Hide or disable "Allow once" for shell prompts when `shell_approval_enabled` is false, using `GET /api/kiro/capabilities`, and show why. The cockpit work is `operator-cockpit-web` task 13 (R6.6); this task only tracks R4.8 against it (R4.8)
- [ ] 22. Decide the fate of the Approvals tab queue: label it as a manual record, link records to runs, or remove it. Update R5.6 and R5.11 to match (R5.6, R5.11)
- [ ] 23. Compaction in production: send the conversation history to `router/decide`, or document that `compress_history` is an API-only helper and drop R2.5 (R2.5)
- [ ] 24. Tests for the BFF: decision on another user's approval id returns 404, listing ignores a client `session_prefix`, the allow-list has no catch-all. Needs the web test runner owned by `operator-cockpit-web` task 6 (R5.7, R5.8, R8.1)
- [ ] 25. Tests for request validation of `/api/router/decide` (unknown field, bounds, role) and for the deny path in the cockpit (R1.9, R4.5)
- [ ] 26. Test that a queue decision does not change any run's trust list (R5.6)

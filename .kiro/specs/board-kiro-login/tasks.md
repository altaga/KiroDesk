# Board Kiro sign-in: tasks

## Done (verified in code)

- [x] 0. Check `kiro-cli login --use-device-flow` on the board and settle the open questions (R2, R7.1)
- [x] 1. Edge API: `kiro_login.py` manager (start, parse link and code, wait, expire, cancel) and `whoami` status (R2.1 to R2.6, R3.1, R3.2)
- [x] 2. Edge API routes: `GET /api/kiro/auth`, `POST /login`, `POST /login/cancel`, `POST /login/callback`, `POST /logout`, `GET /usage`, `POST /factory-reset` (R2, R3.3, R3.5)
- [x] 3. Tests with a fake `kiro-cli`: success, failure, expiry, one at a time, parse failure, input validation, test lock (`tests/test_kiro_login.py`) (R2, R6.6, R6.7)
- [x] 4. BFF: allow-list (incl. `/login/callback`) and member rules for `/api/kiro/auth*`: members read status and usage, connect only without `replace`, cancel and finish a sign-in; logout, factory reset and replace stay owner-only (R6.2, R6.3)
- [x] 5. Cockpit: `BoardWizard` with the Connect Kiro step (R1.1 to R1.3)
- [x] 5.1 "Kiro account" card in board Details (`Inspector.tsx` embeds `KiroConnect`) (R3.4)
- [x] 6. `whoami` reads the first JSON line, so Identity Center output with "Profile:" lines works; regression test added (R3.2)
- [x] 7. Organization (IAM Identity Center) sign-in with validated start URL and region; no method preselected; start URL and region remembered (R2.2, R2.3, R2.9, R2.10)
- [x] 8. Replace flow: `replace` flag, `409 KIRO_ALREADY_SIGNED_IN`, "Use another account" (R3.3, R3.4)
- [x] 9. Plan and credits: `GET /usage` with parser, 120 s cache, 30 min back-off, tests in `tests/test_kiro_usage.py` (R4.1 to R4.4)
- [x] 10. Cockpit plan display: plan line and free-plan warning after sign-in, top-bar credits left, "Kiro plan" card (R4.6, R4.7)
- [x] 11. Factory reset route with confirmation, fail-closed re-check, symlink-safe delete; BFF exposes it only through `resetBoard` on board removal; tests (R5.1 to R5.4, R5.6)
- [x] 12. Verification and rollout of the first release: web type check, web deployed, board edge API updated and `/api/kiro/auth` answering (R1, R2)
- [x] 12.1 Social sign-in (Google, GitHub): `kiro-cli login --social` with a private `BROWSER` script, `POST /login/callback`, pasted `localhost` address replayed on the board's loopback, paste step in `KiroConnect.tsx`; tests in `tests/test_kiro_social_login.py` (R2.11 to R2.19, R7.1)
- [x] 12.2 "Kiro is not signed in" banner above the chat (`KiroSignInBanner.tsx`, mounted in `DeskShell.tsx`) (R1.6)

## Open

- [ ] 13. Docs: README and `docs/EDGE_SETUP.md` describe signing a board in from the cockpit (Google, GitHub, Builder ID and Organization), the pasted `localhost` address step, and the plan display. `EDGE_SETUP.md` has no cockpit section today (R7.1)
- [ ] 14. Onboard the aarch64 board end to end with the wizard, using an Organization account, and record the result here (R1, R2, R4)
- [ ] 15. Revocation: confirm whether `kiro-cli logout` revokes the session at AWS or only deletes the local copy, then document the result and how an administrator revokes a board in IAM Identity Center (R7.2)
- [ ] 16. Before replacing an account, show which sign-in method the stored account used (Organization host or Builder ID) and require confirmation in `KiroConnect` (R3.6)
- [ ] 17. Add a "Sign out of Kiro" control with confirmation in the board Details card that calls `POST /api/kiro/auth/logout` (R3.7)
- [ ] 18. Show a "Connect Kiro" action (owners and members) when a run fails with `KIRO_AUTH_MISSING`; the web code has no handling of that code today, only the banner of R1.6 (R1.5)
- [ ] 19. Usage parsing resilience: add one `/usage` output fixture per supported kiro-cli version to `test_kiro_usage.py`, and track a structured usage source; switch `parse_usage` to it if kiro-cli adds one (R4.8)
- [ ] 20. Edge API tests for gaps: `POST /logout` route, `POST /login/cancel` route, usage cache cleared on logout, sign-in success and factory reset, `unavailable` back-off, factory reset without `kiro-cli` (R3.5, R4.4, R4.5, R5.5)
- [ ] 21. BFF tests for the member rules of R6.2 (allowed and refused paths and methods, `replace: true`, unparseable body) and that `factory-reset` is not in the allow-list. Needs the web test runner owned by `operator-cockpit-web` task 6 (R6.2, R6.3, R5.6)
- [ ] 22. Test of the wizard Connect Kiro step and the sign-in banner against a fake board API: pending code display, social paste step, success, failure, expiry, cancel, skip. Needs the web test runner owned by `operator-cockpit-web` task 6 (R1.1 to R1.3, R1.6, R2.7 to R2.9, R2.19)
- [ ] 23. Decide whether members should see only a connected / not connected flag without the email (today they read the whole `GET /api/kiro/auth` answer) and whether they may connect a board at all, then update R6.2 and R1.6 (Q2, Q3)
- [ ] 24. Tests for the social flow beyond the pure functions: start with a fake `kiro-cli` that calls `BROWSER` (R2.11, R2.12), callback replay to a local listener, `KIRO_CALLBACK_FAILED`, temporary folder removed (R2.16 to R2.18), and `422 INVALID_CALLBACK` through the route (R2.15). The BFF member rules (R6.2) and the banner (R1.6) are covered by `operator-cockpit-web` task 6, the web test runner

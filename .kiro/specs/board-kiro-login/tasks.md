# Board Kiro sign-in: tasks

- [x] 0. Check `kiro-cli login --use-device-flow` on the board (help text and output format) and settle the open questions in requirements.md
- [x] 1. Edge API: `kiro_login.py` manager (start, parse link and code, wait, expire) and status from `whoami -f json`
- [x] 2. Edge API: `GET /api/kiro/auth`, `POST /api/kiro/auth/login`, `POST /api/kiro/auth/login/cancel`, `POST /api/kiro/auth/logout`
- [x] 3. Tests with a fake `kiro-cli` (success, failure, expiry, one at a time, parse failure, input validation) — `tests/test_kiro_login.py`
- [x] 4. BFF: allowlist and owner-only (status included, since it shows the account email)
- [x] 5. Cockpit: `BoardWizard` (Name → Pair → Connect Kiro → Ready), opened from Add board and from the no-board screen
- [ ] 5.1 "Kiro account" row in board details, for changing the account after onboarding
- [ ] 6. Docs: README and EDGE_SETUP describe signing a board in from the cockpit
- [x] 7. Verification: pytest (167 passed), web type check, production build on Vercel
- [x] 8. Rollout: web deployed; board edge API updated (backup `~/kirodesk-api-backup-20261129-001053.tgz`) and `/api/kiro/auth` answering
- [ ] 9. Onboard the aarch64 board end to end with the wizard

# Board Kiro sign-in: tasks

- [ ] 0. Check `kiro-cli login --use-device-flow` on the board (help text and output format) and settle the open questions in requirements.md
- [ ] 1. Edge API: `kiro_login.py` manager (start, parse link and code, wait, expire) and status from `whoami -f json`
- [ ] 2. Edge API: `GET /api/kiro/auth`, `POST /api/kiro/auth/login`, `POST /api/kiro/auth/logout`
- [ ] 3. Tests with a fake `kiro-cli` (success, failure, expiry, one at a time, parse failure, input validation)
- [ ] 4. BFF: allowlist, owner-only writes, reduced status for members
- [ ] 5. Cockpit: "Connect Kiro" component; add-board dialog steps Name → Pair → Connect Kiro; "Kiro account" row in board details
- [ ] 6. Docs: README and EDGE_SETUP describe signing a board in from the cockpit
- [ ] 7. Verification: pytest, web type check, preview build
- [ ] 8. Rollout: deploy web, update the board's edge API, sign the board in from the cockpit

---
name: release-gate
description: Pre-delivery checklist for KiroDesk changes (security, tests, accessibility, no secrets). Use before committing, deploying or declaring work done.
---

# Release gate

Run through this list and report pass / fail for each line with evidence.

- No secrets, tokens or passwords in tracked files; `.env*` files are ignored.
- Every API route authenticates, then authorises (object ownership and role), then validates input.
- Browser code stores no auth tokens in localStorage, sessionStorage or IndexedDB.
- Type-check passes in `apps/web` and `apps/cloud` (`npm run typecheck`) and API tests pass (`npm run test:api` from the repo root, which runs `pytest` with `KIRO_ENGINE_MODE=local`).
- Production build succeeds (`npm run build` in `apps/web`).
- Interactive elements are keyboard reachable with a visible focus ring; targets are at least 24×24 px.
- Product UI and positioning copy stay on KiroDesk / Kiro, with no other products' branding. Docs and comments may name the real stack, models and vendors when that is factual.

End with GO or NO-GO and the list of blockers.

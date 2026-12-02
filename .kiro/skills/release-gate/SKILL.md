---
name: release-gate
description: Pre-delivery checklist for KiroDesk changes (security, tests, accessibility, no secrets). Use before committing, deploying or declaring work done.
---

# Release gate

Work out the scope first: the files changed (ask, or read the diff the operator names). Then report **pass / fail / not checked** for every line, with evidence (file and line, command output, or "not run: why"). Never mark a line as passed without evidence.

## Security

- No secrets, tokens or passwords in tracked files; `.env*` (except `*.example`), `secrets.env`, `.dev.vars`, `demo.md`, `demo-app/`, `context.md` and `.e2e/` are git-ignored and not staged.
- Every changed API route authenticates, then authorises (object ownership and role), then validates input; request models forbid extra fields.
- Every new browser-reachable edge path has an anchored entry in `ALLOWED_UPSTREAM_PATTERNS` (`apps/web/src/lib/bff.ts`) and an explicit role check; there is no catch-all pattern.
- Routes that write files, open a browser (App preview) or change the board's Kiro account are owner-only, except members connecting Kiro on a board that has no account.
- No changed code passes `--trust-all-tools`, adds `write`/`shell` to `KIRO_TRUST_TOOLS`, or adds `shell` to an agent.
- Commands blocked by `apps/api/app/chat/guardrails.py` still have no approval option; `.kiro/hooks/` is unchanged unless the operator changed it.
- Browser code stores no auth tokens in localStorage, sessionStorage or IndexedDB.
- No log line prints cookies, tokens, authorization headers, chat content or file contents.

## Tests and build

- `apps/api`: `pytest` passes with `KIRO_ENGINE_MODE=local` (`cd apps/api && .venv/bin/python -m pytest tests -q`, or `npm run test:api` from the root). New routes have tests for 401, wrong role or other user's object, bad input and the happy path.
- `apps/web`: `npm run typecheck`. If `apps/cloud` changed: `npm run typecheck` there too.
- `apps/web` production build succeeds (`npm run build`).
- There is no web or cloud test runner yet: say so instead of claiming tests passed.

## Product and UI

- Interactive elements are keyboard reachable with a visible focus ring; targets are at least 24×24 px; dialogs close with Escape and return focus.
- Copy does not claim more than `product.md` allows (chat history is in Cloud DB; Kiro mode sends prompts and read files to Kiro's models).
- Product UI and positioning copy stay on KiroDesk / Kiro, with no other products' branding. Docs and comments may name the real stack, models and vendors when that is factual.

## Specs

- Specs touched by the change are updated in the same change (status tags, tasks checked), following `specs.md`.

End with **GO** or **NO-GO**, then the blockers, then the non-blocking issues.

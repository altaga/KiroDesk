# Implementation Tasks — Operator Cockpit Web & Same-Origin BFF

## Done

- [x] 1. Create `@kiro-desk/shared` package with typed API contracts
  - Define shared DTOs in `packages/shared/src/types.ts` matching `apps/api`.
  - _Requirements: 1.1, 3.1_

- [x] 2. Configure Next.js 15 project and security middleware (`apps/web`)
  - Create `package.json`, `tsconfig.json`, `next.config.ts`, `.env.example`, and `src/middleware.ts`.
  - _Requirements: 1.1, 1.2_

- [x] 3. Implement `server-only` BFF proxy and `/api/desk/[...path]` route handler
  - Enforce `Sec-Fetch-Site` + `Origin` + `X-Requested-With` CSRF guard, static upstream path allowlist, server-held bearer injection, and unbuffered SSE streaming.
  - _Requirements: 1.2, 1.3, 1.4_

- [x] 4. Build Swiss industrial dark workstation UI (`DeskShell.tsx`)
  - Implement top telemetry bar, `.kiro/` inspector + host metrics rail, hybrid chat + live NDJSON timeline, and tabbed Approvals / Workspace Files rail with WCAG AA accessibility.
  - _Requirements: 2.1, 2.2, 3.1, 3.2, 4.1, 4.2, 5.1_

- [x] 5. Verify TypeScript, production Next.js build, and security hygiene
  - Run `npm install`, `npm run typecheck`, and `npm run build` in `apps/web`, then the `release-gate` skill checklist.
  - _Requirements: 1.1–5.1_

- [x] 5.1 Remove the KiroDesk credit limit: no usage check before runs in the BFF, `usageCheck` returns `limit: null`, usage stays metered for display (`lib/meter.ts`), the top bar and Usage card read the board's Kiro plan
  - _Requirements: 3.1 (removed), 3.2, 3.3, 3.4, 7.2_

- [x] 5.2 Owner-only BFF checks for `/api/edge/fs/*` and `/api/edge/preview`, member rules for `/api/kiro/auth*`, sidebar entries App preview and Files
  - _Requirements: 2.4, 2.5, 7.3, 7.7, 8.4_

## Open

- [ ] 6. Web test runner and BFF tests. This is the single owning task for the "no web test runner" gap; every other spec references it.
  - Add a runner (Vitest or similar) to `apps/web` with an `npm test` script that runs in CI.
  - Test `resetBoard` in `bff.ts`: reset, offline (no answer, `DEVICE_OFFLINE`, `DEVICE_TIMEOUT`, `503`, `504`), not found, old board `404`, failed, missing token.
  - Test the BFF guards: CSRF, allow-list with no catch-all, owner-only areas (`/api/kiro/projects`, agents, assets, memory, `mcp/servers`, `/api/edge/fs/*`, `/api/edge/preview`), the member rules for `/api/kiro/auth*` (`replace: true`, unparseable body, logout, factory reset), session scoping, approval ownership.
  - _Requirements: 10.1, 10.2, 10.5_

- [ ] 7. Test the `removeBoardCompletely` flow: confirmation, offline prompt then forced removal, error message, API-key notice. Depends on task 6.
  - _Requirements: 10.3_

- [ ] 8. Test the `KiroConnect` states (checking, unreachable, connected, sign-in form, pending code, social paste step, success, failure, expiry, cancel) and `KiroSignInBanner`. Depends on task 6.
  - _Requirements: 10.4_

- [ ] 9. Raise `maxDuration` in `apps/web/src/app/api/desk/[...path]/route.ts` from 300 to at least 420 seconds, after checking the host plan allows it (Q4)
  - _Requirements: 1.12_

- [ ] 10. Handle `KIRO_RUN_LIMIT_REACHED` and `KIRO_DAILY_LIMIT_REACHED` in the cockpit: plain message naming the cap, "New chat" action for the per-chat cap
  - _Requirements: 3.5_

- [ ] 11. Rename "Parallel crew", "Crew at work", "CREW", "Crew summary" and "Crew of N" in `Composer.tsx` and `Conversation.tsx` (and the Guide card) to "Parallel agents"
  - _Requirements: 5.4_

- [ ] 12. Show the producing agent in the answer's meta line (`Conversation.tsx`)
  - _Requirements: 6.2_

- [ ] 13. Read `shell_approval_enabled` from the capabilities and, on a shell approval card with it off, say so and keep "Allow once" disabled
  - _Requirements: 6.6_

- [ ] 14. Show "sandboxed" or "not sandboxed" in the answer details. Owned by `kiro-engine` task 16 (the engine must report it first); this task only adds the cockpit display once that exists
  - _Requirements: 6.7_

- [ ] 15. Define the focus order and screen-reader announcements for the Kiro account, Kiro plan and Remove board cards, including long plan reads
  - _Requirements: 9.4_

- [ ] 16. Audit the contrast of each colour token pair in `globals.css`, `desk.css` and `polish.css` and fix failures
  - _Requirements: 9.5_

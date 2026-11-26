# Implementation Tasks — Operator Cockpit Web & Same-Origin BFF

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

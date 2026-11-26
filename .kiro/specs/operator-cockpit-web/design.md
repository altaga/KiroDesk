# Design — Operator Cockpit Web & Same-Origin BFF

## Architecture

```text
packages/shared/src/
├── types.ts        # Shared DTOs aligned with apps/api responses
└── index.ts

apps/web/src/
├── middleware.ts                  # Strips x-middleware-subrequest, sets CSP + security headers
├── lib/bff.ts                     # server-only BFF proxy, path allowlist, CSRF guard, SSE stream
├── app/api/desk/[...path]/route.ts
├── app/globals.css                # Swiss industrial dark workstation tokens & layout
├── app/layout.tsx
├── app/page.tsx
└── features/desk/DeskShell.tsx    # 3-column operator cockpit
```

## Visual Language & Tokens

- **Surfaces:** Carbon layered surfaces (`#0B0C0E` canvas, `#121417` primary rail/card, `#171A1F` elevated surface), `1px` subtle borders (`#23272F`).
- **Ink:** Warm off-white (`#F4F3EF`) primary text, muted stone (`#9CA3AF`) secondary text.
- **Accent:** Single refined emerald (`#10B981`) for active controls and live healthy states, amber (`#F59E0B`) for pending approvals, muted crimson (`#EF4444`) for blocked/error states.
- **Geometry & Type:** Deliberate `3px` corner radius, crisp sans-serif (`Inter` / system UI), monospace (`JetBrains Mono` / `ui-monospace`) strictly for technical paths, telemetry, and NDJSON traces.
- **Asymmetrical 3-column workstation:** `260px` `.kiro/` + host telemetry rail · `1fr` spec chat + NDJSON timeline · `340px` tabbed Approvals & Workspace Files rail.

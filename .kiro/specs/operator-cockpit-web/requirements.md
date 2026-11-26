# Requirements — Operator Cockpit Web & Same-Origin BFF

## Overview

This specification defines the Next.js 15 operator cockpit (`apps/web`), shared TypeScript contracts (`packages/shared`), and the same-origin Backend-for-Frontend (`BFF`) proxy (`/api/desk/[...path]`) connecting the browser safely to the KiroDesk edge node API.

## Requirements

### Requirement 1: Same-Origin BFF & Credential Isolation
**User Story:** As an operator, I want the browser cockpit to communicate exclusively through a same-origin Next.js BFF so operator tokens and upstream node addresses never reach browser JavaScript or storage.

#### Acceptance Criteria
1. WHEN the browser requests edge API data, THE SYSTEM SHALL call `/api/desk/*` on the same origin without storing tokens in `localStorage`, `sessionStorage`, or `NEXT_PUBLIC_*` environment variables.
2. WHEN a mutating BFF route (`POST`, `PUT`, `PATCH`, `DELETE`) is called, THE SYSTEM SHALL reject requests where `Sec-Fetch-Site` is `cross-site`, `Origin` mismatches the host/configured origin, or the `X-Requested-With: KiroDesk-Cockpit` header is missing (`403`).
3. WHEN forwarding to the upstream edge API, THE SYSTEM SHALL restrict target paths to an explicit allowlist, validate `KIRODESK_API_URL` against explicit allowed origin/loopback rules, strip incoming `cookie`/`authorization`/`x-middleware-subrequest`/`x-forwarded-*` headers, and attach server-held `KIRODESK_OPERATOR_TOKEN`.
4. WHEN calling `/api/desk/kiro/runs/stream`, THE SYSTEM SHALL stream `text/event-stream` SSE chunks directly without buffering.

### Requirement 2: .kiro/ Workspace Inspector & Host Telemetry
**User Story:** As an operator, I want to inspect live `.kiro/` steering docs, specs, hooks, and MCP servers alongside real host telemetry from the connected edge node.

#### Acceptance Criteria
1. WHEN the cockpit loads, THE SYSTEM SHALL fetch `/api/desk/kiro/status`, `/api/desk/kiro/workspace`, and `/api/desk/edge/metrics`.
2. WHEN the operator selects any `.kiro/` entry, THE SYSTEM SHALL read `/api/desk/kiro/workspace/file` and render its Markdown/JSON content in an accessible detail viewer.

### Requirement 3: Spec-Driven Chat, Hybrid Routing, and NDJSON Timeline
**User Story:** As an operator, I want to choose an engine mode, preview hybrid routing savings, and watch real-time NDJSON progress events stream as a structured timeline.

#### Acceptance Criteria
1. WHEN the operator submits a prompt, THE SYSTEM SHALL preview the hybrid routing decision via `POST /api/desk/router/decide` and stream normalized `KiroProgressEvent` records from `POST /api/desk/kiro/runs/stream`.
2. WHEN `approval_required` events or mutating tool proposals arrive, THE SYSTEM SHALL surface them cleanly alongside the live execution timeline.

### Requirement 4: Human-in-the-Loop Approvals & Workspace File Browser
**User Story:** As an operator, I want to approve or reject pending actions and browse workspace files safely from the right-hand rail.

#### Acceptance Criteria
1. WHEN pending approval cards appear, THE SYSTEM SHALL allow the operator to submit `approved` or `rejected` decisions via `/api/desk/approvals/:id/decision` and reflect updated state immediately.
2. WHEN browsing workspace files, THE SYSTEM SHALL query `/api/desk/edge/files` and `/api/desk/edge/file` cleanly while propagating fail-closed `403` error messages if blocked paths are requested.

### Requirement 5: Visual Restraint & WCAG AA Accessibility
**User Story:** As an operator, I want a focused, high-contrast workstation interface with full keyboard navigation and reduced-motion support.

#### Acceptance Criteria
1. THE SYSTEM SHALL use semantic landmarks (`header`, `nav`, `main`, `aside`), keyboard-reachable tabs/buttons/links with visible `:focus-visible` outlines, `aria-live="polite"` for streaming updates, and `@media (prefers-reduced-motion: reduce)` CSS support.

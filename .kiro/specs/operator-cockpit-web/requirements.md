# Requirements — Operator Cockpit Web & Same-Origin BFF

## Overview

The operator cockpit (`apps/web`, Next.js 15) is what an operator sees and can do in the browser. It talks only to its own origin. A Backend-for-Frontend (BFF) turns those calls into requests to the cloud account service (Cloud Relay) and, through the relay, to the selected board's edge API. The cockpit never reaches a board directly.

This spec covers the cockpit-level behaviour: the BFF guards, the board, chat and run experience, the Details panel, the sidebar and accessibility. Other specs own these areas, and this one only references them:

- Kiro sign-in (Google, GitHub, AWS Builder ID, organization), plan and credits read from the board, and factory reset: `.kiro/specs/board-kiro-login/`.
- File explorer (browse, edit, upload, download) and App preview: `.kiro/specs/workspace-files-and-preview/`.
- Adding a board (onboarding wizard), pairing codes, and removing a board: `.kiro/specs/board-lifecycle/` (being written).
- What the edge API does with a run, an approval grant or a run cap: `.kiro/specs/kiro-engine/` and `.kiro/specs/hybrid-router-and-approvals/`.
- Sessions, login proofs and board access in the Cloud Relay: `.kiro/specs/security-hardening/`.

Status tags: **[built]** verified in code (listed files are in `design.md`). **[open]** not built yet; each has an open task in `tasks.md`. Requirements are numbered `R<n>.<m>`; tasks reference these ids.

Errors use the envelope `{ ok, error: { code, message, field, retryable }, meta }`.

## Requirements

### R1. Same-origin BFF and credential isolation
**User story:** As an operator, I want the browser to talk only to its own origin, so that tokens and board addresses never reach browser code or storage.

- R1.1 WHEN the browser needs data, THE SYSTEM SHALL call same-origin routes only (`/api/desk/*`, `/api/auth/*`, `/api/boards*`, `/api/chats*`, `/api/usage`). THE SYSTEM SHALL keep the session token in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie and SHALL NOT put tokens in `localStorage`, `sessionStorage` or `NEXT_PUBLIC_*` variables. The browser stores only non-secret choices in `localStorage` (selected board id, selected project id per board, sidebar section state). [built]
- R1.2 WHEN a request is not `GET`, `HEAD` or `OPTIONS`, THE SYSTEM SHALL reject it with `403` when `Sec-Fetch-Site` is `cross-site` (`CSRF_CROSS_SITE`), when `Origin` is present and differs from `APP_ORIGIN` (or the request origin when unset) (`CSRF_ORIGIN_MISMATCH`), or when `X-Requested-With: KiroDesk-Cockpit` is missing (`CSRF_HEADER_MISSING`). This check SHALL run first on `/api/desk/*`, `/api/auth/*` and every route that uses the shared `withUser` pipeline. [built]
- R1.3 WHEN a request reaches `/api/desk/*`, THE SYSTEM SHALL run the checks in this order: CSRF, session, upstream path. IF the session is missing or invalid THEN THE SYSTEM SHALL return `401 AUTH_REQUIRED`. IF the account service fails or times out THEN THE SYSTEM SHALL return `503 AUTH_UNAVAILABLE` and SHALL NOT fall back to any identity. [built]
- R1.4 THE SYSTEM SHALL forward only upstream paths that match an explicit allow-list, and SHALL reject any other path, an empty segment, `.`, `..` or a backslash with `403 FORBIDDEN_UPSTREAM_PATH`. THE SYSTEM SHALL NOT list `/api/kiro/auth/factory-reset` in the allow-list. [built]
- R1.5 WHEN the request carries `X-KD-Board`, THE SYSTEM SHALL validate it against `^[A-Za-z0-9_-]{1,64}$` (else `400 INVALID_BOARD`) and forward through the cloud relay (`/v1/devices/<id>/proxy`) with the caller's session in `X-KD-Session`, so the Cloud Relay checks board access. WHEN the header is absent, THE SYSTEM SHALL forward to the configured edge API URL (development fallback; see Open questions). [built]
- R1.6 WHEN forwarding, THE SYSTEM SHALL build the outbound headers itself (server-held operator bearer token, a new `X-Request-Id`, `Accept`, `Content-Type`) and SHALL NOT copy the client's `cookie`, `authorization` or `x-forwarded-*` headers. IF the operator token is not configured THEN THE SYSTEM SHALL return `503 BFF_TOKEN_UNCONFIGURED`. [built]
- R1.7 IF a configured upstream URL (`KIRODESK_API_URL`, `KIRODESK_AUTH_URL`) is not `http(s)` or points to a metadata or link-local host (`169.254.*`, `metadata.google.internal`, `metadata.goog`) THEN THE SYSTEM SHALL fail the request with `500 BFF_UPSTREAM_INVALID` and send nothing. [built]
- R1.8 WHEN a mutating request has a body, THE SYSTEM SHALL require `Content-Type: application/json` (else `415 UNSUPPORTED_MEDIA_TYPE`), a numeric `Content-Length` (else `400 INVALID_CONTENT_LENGTH`) and at most 262 144 bytes (else `413 PAYLOAD_TOO_LARGE`, checked on the header and on the real body). [built]
- R1.9 IF the upstream does not answer within 90 seconds (15 minutes for `POST /api/kiro/runs/stream`) THEN THE SYSTEM SHALL return `504 UPSTREAM_TIMEOUT`. IF it cannot be reached THEN THE SYSTEM SHALL return `502 UPSTREAM_UNREACHABLE`. Responses SHALL carry `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, the upstream `Content-Type` and `X-Request-Id`. [built]
- R1.12 THE SYSTEM SHALL set the maximum duration of the `/api/desk/*` route to at least the longest run the edge API allows (420 seconds for workflow runs, see `kiro-engine` R9.3), so the host does not end a run before the edge API's own timeout. The route sets 300 seconds today. [open]
- R1.10 WHEN `POST /api/kiro/runs/stream` succeeds, THE SYSTEM SHALL pass the `text/event-stream` body through without buffering. [built]
- R1.11 THE SYSTEM SHALL set a nonce-based Content-Security-Policy (`connect-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy and a restrictive Permissions-Policy on every page, and SHALL remove `x-middleware-subrequest` from incoming requests. WHEN a page request has no session cookie, THE SYSTEM SHALL redirect it to `/login`; this is a convenience, and every handler still authenticates for itself. [built]

### R2. Identity scoping and ownership
**User story:** As an owner, I want every user limited to their own sessions, approvals and chats, and members kept out of owner-only areas.

- R2.1 WHEN a request carries `session_id` in the query or in a JSON body, THE SYSTEM SHALL replace it with `u<first 12 characters of the user id>_<id without characters outside A-Z a-z 0-9 _ ->` (at most 48 characters), so run budgets and approvals never cross users. [built]
- R2.2 WHEN `GET /api/approvals` is forwarded, THE SYSTEM SHALL set `session_prefix` to the caller's prefix and SHALL discard any `session_prefix` the client sent, on every path. [built]
- R2.3 WHEN `POST /api/approvals/<id>/decision` arrives, THE SYSTEM SHALL first list the caller's own approvals, and IF the id is not among them THEN THE SYSTEM SHALL return `404 NOT_FOUND` without forwarding. IF that check cannot be completed THEN THE SYSTEM SHALL return `502 UPSTREAM_UNREACHABLE` (fail closed). [built]
- R2.4 IF a non-owner sends a mutating request (any method other than `GET`) to `/api/kiro/projects`, `/api/kiro/agents/*`, `/api/kiro/assets/*`, `/api/kiro/memory*` or `/api/kiro/mcp/servers*`, THEN THE SYSTEM SHALL return `403 FORBIDDEN`. Members SHALL keep read access to these areas. IF a non-owner sends a request with any method (including `GET`, so downloads too) to `/api/edge/fs/*` or to `/api/edge/preview`, THEN THE SYSTEM SHALL return `403 FORBIDDEN`; members keep read-only browsing through `/api/edge/files` and `/api/edge/file` (see `workspace-files-and-preview` R6). [built]
- R2.5 WHEN a non-owner sends a request to `/api/kiro/auth*`, THE SYSTEM SHALL allow only `GET /api/kiro/auth`, `GET /api/kiro/auth/usage`, `POST /api/kiro/auth/login/cancel`, `POST /api/kiro/auth/login/callback` and `POST /api/kiro/auth/login` without `replace: true`, and SHALL return `403 FORBIDDEN` for everything else (logout, factory reset, replacing an account). See `board-kiro-login` R6.2. [built]
- R2.6 WHEN a request reaches `/api/chats*` or `/api/usage`, THE SYSTEM SHALL identify the user from the session cookie only, SHALL reject a chat id outside `^[A-Za-z0-9_-]{1,64}$` with `404`, SHALL reject a body with an unlisted field or a body over its size limit with `422 VALIDATION_ERROR`, and SHALL map Cloud Relay failures to generic errors (`401`, `404`, `409`, `422`, `502`) without internal detail. [built]
- R2.7 WHEN a user has no access to a board, THE SYSTEM SHALL treat the board as not found (the Cloud Relay returns `404`), and the cockpit SHALL never list it. See `security-hardening` R4. [built]

### R3. Credit metering (display only)
**User story:** As an operator, I want to see how many credits my runs used and how many the board's Kiro account has left, without KiroDesk adding a limit of its own.

- R3.1 [removed 2026-12-02: KiroDesk sets no credit limit. Runs spend the credits of the Kiro account signed in on the board, and that plan's own limit applies. The BFF has no usage check before a run, `usageCheck` in `apps/cloud/src/chats.ts` returns `limit: null, exceeded: false`, and new members get `monthly_credit_limit` NULL.] Formerly: `402 CREDIT_LIMIT_REACHED` before a run when the monthly allowance was used up. [removed]
- R3.2 WHEN a run stream ends, fails or is cancelled by the browser, THE SYSTEM SHALL add up the `credits_used` of each `result` event (accepting a finite number from 0 to 100 per event) and record the total with the Cloud Relay for that session. The browser SHALL NOT report usage. [built]
- R3.3 WHILE the signed-in user is an owner AND the board's Kiro balance is available, THE SYSTEM SHALL show `<remaining> / <limit>` of the board's Kiro plan, bonus credits included, with "credits left" and a bar in the top bar. OTHERWISE THE SYSTEM SHALL show the credits the user used this month, and `/ <limit>` with a bar only when the usage response carries a limit (the Cloud Relay sends none today). Activating the meter SHALL open Details on the Chat tab. [built]
- R3.4 WHEN the board is selected and the user is an owner, THE SYSTEM SHALL load the balance without delaying the rest of the cockpit, and SHALL reload it (`refresh=true`) after a run reports more than 0 credits. Members SHALL NOT request it. [built]
- R3.5 IF the board refuses a run with `429 KIRO_RUN_LIMIT_REACHED` (per chat) or `429 KIRO_DAILY_LIMIT_REACHED` (per account and UTC day), which happens only when the operator set `KIRO_MAX_RUNS_PER_SESSION` or `KIRO_MAX_RUNS_PER_DAY` above 0 (default 0, no cap; see `kiro-engine` R6.2), THEN THE SYSTEM SHALL say in plain words which cap was reached and offer a "New chat" action when the per-chat cap is the cause. The web code has no handling of these codes today. [open]

### R4. Boards, projects and chats
**User story:** As an operator, I want to work on one board and project at a time, with chats that stay with their board.

- R4.1 WHILE the board list has not loaded, THE SYSTEM SHALL show only a neutral loading screen. IF the list cannot be loaded THEN THE SYSTEM SHALL show the error with a "Retry" button instead of the desk or onboarding. [built]
- R4.2 WHILE the user can use no board, THE SYSTEM SHALL offer only onboarding: the sidebar shows boards and the account menu, the main area shows "Connect your first board", and there is no composer, no board or project crumb, no credits meter and no Details panel. An owner SHALL see "Set up a board" (see `board-lifecycle`). A member SHALL see a message to ask the workspace owner for access. [built]
- R4.3 WHEN the cockpit loads, THE SYSTEM SHALL select the board in this order: the one already selected, the remembered one (`kd.board`), the first online board, the first board. THE SYSTEM SHALL remember the project per board in the same way. WHILE a run is streaming, THE SYSTEM SHALL NOT allow switching board, project or chat. WHEN the board or project changes, THE SYSTEM SHALL clear the conversation. [built]
- R4.4 WHEN a chat is created, THE SYSTEM SHALL store it with the selected board and project. THE SYSTEM SHALL list only the selected board's chats. WHEN the operator opens a chat on another board or project they can use, THE SYSTEM SHALL switch to it and restore the chat's agent, mode, model, tool servers and Kiro session. [built]
- R4.5 THE SYSTEM SHALL show in the top bar: the chat title ("New chat" or "Welcome" when none), a board crumb with an online dot that opens Details on the Board tab, the project name, the credits meter (R3.3) and a Details button. The Details button SHALL name the number of waiting approvals in its accessible label and show a dot. WHEN it is opened with approvals waiting, THE SYSTEM SHALL open the Approvals tab. [built]
- R4.6 WHEN the operator renames, pins or deletes a chat, THE SYSTEM SHALL call the chat routes, show an error banner if they fail, and ask for confirmation before deleting. [built]

### R5. Composer and runs
**User story:** As an operator, I want to choose how Kiro works on a request and watch it run.

- R5.1 THE SYSTEM SHALL offer an engine chip with Auto, Local and Kiro. Auto SHALL send no `mode_override`, so the board's `KIRO_ENGINE_MODE` decides (the router result only feeds the "saved by routing" total, R5.6), Local SHALL send `local`, and Kiro SHALL send `kiro_cli`. WHEN an agent, Spec mode, a tool server, a workflow or a resumed Kiro session is in use, THE SYSTEM SHALL send `kiro_cli` and label the chip "Kiro". [built]
- R5.2 THE SYSTEM SHALL offer an options popover with Agent (default plus the board's agents; custom ones marked), Mode (Chat or Spec), Tool servers (the MCP catalog), Effort and "Parallel crew" (see R5.3), and a model select beside the send button showing each model's rate multiplier. WHILE a Kiro session has started, THE SYSTEM SHALL lock agent, mode, tool servers and parallel crew; WHILE a run streams, it SHALL lock all of them including effort and model. THE SYSTEM SHALL summarise the active setup above the box with a "Reset" action when unlocked. [built]
- R5.3 WHEN two or more agents are selected and no Kiro session has started, THE SYSTEM SHALL run them at the same time as separate `kiro_cli` runs in the same chat, show one card per agent (steps, credits, time, or a note when it needs a decision), then, if more than one produced an answer, run a lead with no tools that merges them. THE SYSTEM SHALL save one assistant turn per agent plus the summary. This is KiroDesk's own parallel-agents feature and is not the Kiro Crew product. Every run in it counts as a live run in the board's run counts, and in the optional run caps when they are set. [built]
- R5.4 THE SYSTEM SHALL label the parallel-agents control and its cards "Parallel agents", never "crew", so it is not confused with Kiro Crew. [open]
- R5.5 WHEN the operator presses Enter without Shift, or the send button, THE SYSTEM SHALL send the message, unless it is empty, a run is streaming or a decision is waiting. WHILE a decision is waiting, THE SYSTEM SHALL disable the box with a hint to answer first. WHEN the operator presses Esc or the stop button during a run, THE SYSTEM SHALL abort the stream and say that anything already started on the board may still finish. [built]
- R5.6 WHEN a new run (not a resume) starts, THE SYSTEM SHALL ask `POST /api/desk/router/decide` and add its `estimated_credits_saved` to the "saved by routing" total. A failure of this call SHALL NOT block the run. [built]
- R5.7 WHILE a run streams, THE SYSTEM SHALL read each `data:` line as a progress event, show steps and text as they arrive, and ignore partial or non-JSON lines. WHEN the `result` event arrives, THE SYSTEM SHALL add its credits to the chat total, keep its Kiro session id for resuming, and show its pending decision if the status is `awaiting_input`. IF the stream ends without a result THEN THE SYSTEM SHALL show the last error event or a generic message, and offer "Retry run". [built]
- R5.8 WHEN a run produces a result, THE SYSTEM SHALL save the user message and the answer (each at most 19 000 characters, at most 120 steps of 160 characters) with the chat, and the Kiro session id for resuming. [built]
- R5.9 WHEN the home screen is shown, THE SYSTEM SHALL show the board name, a telemetry strip (online state, CPUs and load, RAM, temperature when known, free disk, specs and done/total tasks) that opens Details on the Board tab, four starter cards (Board health, New spec, Audit workspace, Release gate) and one button per workflow in `.kiro/workflows`. Each card except Release gate SHALL set up the chat and draft an editable prompt. Release gate SHALL start the `release-gate` workflow at once. WHEN a card is used while a chat has turns or a Kiro session, THE SYSTEM SHALL start a new chat first. [built]
- R5.10 WHEN a run fails to start, THE SYSTEM SHALL show the server's message in a banner with "Reload board" and "Dismiss", and "Retry run" when a run can be repeated. [built]

### R6. Timeline and decisions
**User story:** As an operator, I want to see what Kiro did and to decide each write or command it asks for.

- R6.1 THE SYSTEM SHALL show each answer with the board name, a meta line (model, credits, duration), a "N steps" toggle that lists the tool calls and events, the Markdown answer and a Copy button. WHILE a run streams, THE SYSTEM SHALL show the live steps and the streamed text; for a workflow run it SHALL show only the steps, because its sub-agents interleave text. [built]
- R6.2 THE SYSTEM SHALL show the agent that produced an answer in its meta line. [open]
- R6.3 WHEN a run ends waiting for a tool approval, THE SYSTEM SHALL show an alert card with the question, the requested action and two buttons. "Allow once" SHALL resume the Kiro session with only that approval token. "Deny" SHALL resume it with a denial message. Both SHALL be disabled while a run streams. [built]
- R6.4 IF the pending approval has no approve token (the board's guardrails refuse it), THEN THE SYSTEM SHALL keep "Allow once" disabled and show "The board refuses this action: <reason>", or "This action cannot be approved remotely." when no reason is given. [built]
- R6.5 WHEN a run ends with a question instead, THE SYSTEM SHALL show its options as buttons and a field for a free-text reply. [built]
- R6.6 IF a tool approval needs shell access AND the board has shell approval turned off (`shell_approval_enabled` is false in the capabilities), THEN THE SYSTEM SHALL say so on the card and keep "Allow once" disabled, instead of failing after the click. [open]
- R6.7 WHEN a run result reports whether the command sandbox was active, THE SYSTEM SHALL show it in the answer's details ("sandboxed" or "not sandboxed"). The engine does not report it yet; see `kiro-engine` R8.2 and R8.4. [open]
- R6.8 WHEN the operator scrolls away from the latest message, THE SYSTEM SHALL show a "Jump to live" (while streaming) or "Jump to latest" button, and SHALL keep following the conversation otherwise. [built]

### R7. Details panel
**User story:** As an operator, I want one panel for usage, the board, approvals and help.

- R7.1 THE SYSTEM SHALL offer a Details panel with the tabs Chat, Board, Approvals (with the pending count) and Guide, and a close button. [built]
- R7.2 WHEN the Chat tab is open, THE SYSTEM SHALL show, for owners, the Kiro plan card (plan name, credits left with a bar, bonus grants, reset date, "Change Kiro account" or "Connect Kiro" when signed out, and a link to manage the plan, or the reason the balance is unavailable), then the Usage card and the Context card (board, project, agent, workflow, tool servers, model). The Usage card SHALL show the credits used this month (against a limit and with a bar only when the usage response carries one, otherwise the note "No KiroDesk credit limit: runs use the board's own Kiro plan."), the credits of this chat, saved by routing, the engine, and "Runs in this chat" as `<remaining> of <cap> left` when a run cap is set, or `<used> (no limit)` when it is not. [built]
- R7.3 WHEN the Board tab is open, THE SYSTEM SHALL show, for owners, the "Kiro account" card (see `board-kiro-login`) and the "Remove board" card (see `board-lifecycle`). For everyone it SHALL show the Node card (CPU, memory, disk, thermals or uptime, OS and services with state and memory), spec progress, workflows, the `.kiro` workspace and the Files card (read-only for members). For owners it SHALL also show the App preview card. Both cards are specified in `workspace-files-and-preview` (R2 to R7). [built]
- R7.4 THE SYSTEM SHALL compute spec progress by counting the checked and unchecked task boxes in each spec's `tasks.md`. [built]
- R7.5 THE SYSTEM SHALL list the project's workflows, accept an optional input of at most 500 characters, start a run on request, list recent workflow runs and show the output of each step of a run. WHEN the board cannot report run history, THE SYSTEM SHALL hide that list. [built]
- R7.6 WHEN the operator selects a `.kiro` entry, THE SYSTEM SHALL read `/api/desk/kiro/workspace/file` and show it in a viewer with a Close action. For a project other than the main workspace, THE SYSTEM SHALL add the project to the workspace, capabilities, agents and workflows requests. [built]
- R7.7 WHEN the operator browses files, THE SYSTEM SHALL follow `workspace-files-and-preview` R2.1, R2.2, R2.8 and R6 (explorer, editing and upload for owners; read-only browsing through `/api/desk/edge/files` and `/api/desk/edge/file` for members) and show the board's error message when a path is refused. This spec keeps no further file requirement. [built]
- R7.8 WHEN the Approvals tab is open, THE SYSTEM SHALL list the caller's approval requests (tool, status, target, reason) with Approve and Reject on pending ones, update the item at once from the response, and show the error message when a decision fails. It SHALL also offer a "Manual check" form that asks the guardrails about an action and shows the refusal when the action is blocked. [built]
- R7.9 WHEN the Guide tab is open, THE SYSTEM SHALL show the starter cards, a glossary and the shortcuts (Ctrl Shift O new chat, Ctrl K search chats, Enter and Shift Enter, Esc stop). [built]

### R8. Sidebar and workspace tools
**User story:** As an operator, I want boards, projects, tools and chats within reach.

- R8.1 THE SYSTEM SHALL show the selected board (online state) and project in a button that expands a panel with all boards and all projects. A board row SHALL show a status pill (ONLINE, PAIRING or OFFLINE) and, for owners, Details with "New code", "Remove completely" and "Access". The creation of pairing codes and removal are specified in `board-lifecycle`. [built]
- R8.2 WHEN an owner opens "Access" for a board, THE SYSTEM SHALL list the other active and disabled members with a checkbox each, and save each change through `/api/boards/<id>/members`. Non-owners SHALL get `403` from that route. [built]
- R8.3 WHEN an owner has the right to create projects, THE SYSTEM SHALL offer "New project". Members SHALL NOT see it. [built]
- R8.4 THE SYSTEM SHALL offer the Workspace tools Workflows & specs, App preview, Files, Approvals (with the pending count), Agents, Project files, Tool servers and Memory. Workflows & specs, App preview and Files SHALL open the Board tab scrolled to that section (see `workspace-files-and-preview` R7.1). Members SHALL see Agents, Project files, Tool servers and Memory as read-only. [built]
- R8.5 THE SYSTEM SHALL group chats by date with pinned chats first, filter them by a search box, and offer New chat. THE SYSTEM SHALL disable these controls while a run streams, except for the current chat. [built]
- R8.6 WHEN the screen is 900 px wide or less, THE SYSTEM SHALL start with the sidebar closed and close it after a chat or tool is chosen. The operator SHALL be able to collapse and reopen it everywhere. [built]

### R9. Accessibility and visual restraint
**User story:** As an operator, I want a focused, high-contrast interface that works with a keyboard and a screen reader.

- R9.1 THE SYSTEM SHALL use the landmarks `header` (top bar), `nav` (workspace tools), `main` (conversation) and `aside` (sidebar and Details, each labelled), and a "Skip to conversation" link. [built]
- R9.2 THE SYSTEM SHALL show a visible `:focus-visible` outline on every control and SHALL turn off animations under `prefers-reduced-motion: reduce`. [built]
- R9.3 THE SYSTEM SHALL announce changes politely: the conversation (`aria-live="polite"`, `aria-busy` while opening a chat), the loading screen, the Kiro plan and sign-in status lines. THE SYSTEM SHALL mark the decision card and error banners as alerts. [built]
- R9.4 THE SYSTEM SHALL have a defined focus order and screen-reader announcements for the Kiro account, Kiro plan and Remove board cards, including long reads of the plan from Kiro. [open]
- R9.5 THE SYSTEM SHALL define colour, spacing and type in the shared stylesheets (`globals.css`, `desk.css`, `polish.css`) so that the interface stays one consistent, high-contrast workstation theme. Contrast of each token pair has not been audited yet. [built for the stylesheet layout; contrast audit is open, task 16]

### R10. Verification
**User story:** As a maintainer, I want the cockpit's security-relevant logic covered by automated tests.

- R10.1 THE SYSTEM SHALL have a test runner in `apps/web` with a script that runs in CI. This is the single owner of the "no web test runner" gap: other specs (`board-kiro-login` tasks 21 and 22, `workspace-files-and-preview` task 14, `security-hardening`) reference task 6 instead of repeating it. [open]
- R10.2 THE SYSTEM SHALL test `resetBoard` in `bff.ts`: reset, offline (no answer, `DEVICE_OFFLINE`, `DEVICE_TIMEOUT`, `503`, `504`), not found, an old board answering `404`, failed, and a missing token. [open]
- R10.3 THE SYSTEM SHALL test the `removeBoardCompletely` flow: confirmation, the offline prompt then forced removal, an error message, and the API-key notice. [open]
- R10.4 THE SYSTEM SHALL test the `KiroConnect` states: checking, unreachable, connected, sign-in form, pending code, success, failure, expiry and cancel. [open]
- R10.5 THE SYSTEM SHALL test the BFF guards: CSRF, path allow-list (no catch-all), owner-only routes (`/api/kiro/*` areas of R2.4, `/api/edge/fs/*`, `/api/edge/preview`), the member rules for `/api/kiro/auth*` (R2.5), session scoping and approval ownership. [open]

## Open questions

- Q1. Without `X-KD-Board`, the BFF forwards to the configured edge API without the relay's board check. Should production refuse that mode?
- Q2. The cockpit saves chat turns after a run ends. If the tab closes mid-run, credits are metered but the answer is not saved. Should the server save turns?
- Q3. "Release gate" starts a run at once, which can spend credits of the board's Kiro account. Should it ask first?
- Q4. The route allows 300 seconds (R1.12) while workflow runs can last 420 seconds. Does the hosting plan allow a longer `maxDuration`?

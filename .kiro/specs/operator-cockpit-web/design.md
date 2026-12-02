# Design — Operator Cockpit Web & Same-Origin BFF

Requirement ids (`R1.1` and so on) refer to `requirements.md`. Kiro sign-in, onboarding and removal are designed in `board-kiro-login` and `board-lifecycle`; this design only shows where they plug into the cockpit.

## Request path

```mermaid
flowchart LR
  B[Browser<br/>cockpit] -->|same origin| N[Next.js server<br/>BFF routes]
  N -->|operator token + X-KD-Session| W[Cloud Relay<br/>accounts, chats, usage]
  N -->|X-KD-Board: relay| R[Cloud Relay<br/>DeviceRelay]
  R -->|outbound WebSocket| A[Board agent]
  A --> E[Edge API]
  N -.->|no X-KD-Board: dev fallback| E
```

The browser never sees the operator token, the Cloud Relay URL or a board address. The BFF holds `KIRODESK_OPERATOR_TOKEN`, `KIRODESK_AUTH_URL` and `KIRODESK_API_URL` in server-side environment variables.

## Files

```text
packages/shared/src/               # @kiro-desk/shared: API types used by the cockpit

apps/web/src/
├── middleware.ts                  # CSP with nonce, security headers, x-middleware-subrequest strip, /login redirect
├── app/
│   ├── layout.tsx, page.tsx, login/
│   ├── globals.css, desk.css, polish.css    # tokens, layout, focus and reduced-motion rules
│   └── api/
│       ├── desk/[...path]/route.ts          # GET POST PUT DELETE -> proxyToEdgeApi (no PATCH)
│       ├── auth/[action]/route.ts           # status, session, login, register, account, logout, invites, users
│       ├── boards/route.ts                  # GET list, POST create (owner)
│       ├── boards/[id]/route.ts             # DELETE: reset then remove (owner)
│       ├── boards/[id]/members/route.ts     # GET, POST board access (owner)
│       ├── boards/[id]/code, claim, nearby  # pairing and onboarding (board-lifecycle)
│       ├── chats/route.ts                   # GET list, POST create
│       ├── chats/[id]/route.ts              # GET, PATCH, DELETE
│       ├── chats/[id]/turns/route.ts        # POST save turns
│       └── usage/route.ts                   # GET monthly usage
├── lib/
│   ├── bff.ts        # path allow-list, CSRF, proxyToEdgeApi, resetBoard
│   ├── auth.ts       # session cookie, scrypt proof, authCall, scopeSessionId, sessionPrefix
│   ├── guard.ts      # withUser pipeline, callForUser, readJsonBody, ok()
│   ├── meter.ts      # meterRunStream, recordUsage
│   └── board.ts      # client holder for the active board and project, boardHeaders(), withProject()
└── features/
    ├── desk/         # DeskShell, Sidebar, Conversation, Composer, Inspector, Guide, crew.ts, types.ts
    ├── boards/       # BoardsPanel, BoardWizard, KiroConnect, removeBoard.ts, parts.tsx, localBoard.ts
    ├── agents/ assets/ mcp/ memory/ projects/   # managers (owners write, members read)
    └── auth/         # LoginPanel, AccountMenu
```

## BFF pipeline for `/api/desk/*` (`proxyToEdgeApi`)

| Step | Check | Failure |
|---|---|---|
| 1 | CSRF boundary for non-read methods | `403 CSRF_*` |
| 2 | Session token resolves to a user (15 s in-memory cache, then Cloud Relay `sessions/verify`) | `401 AUTH_REQUIRED`, `503 AUTH_UNAVAILABLE` |
| 3 | Segments safe, path matches the allow-list | `403 FORBIDDEN_UPSTREAM_PATH` |
| 4 | Role checks: mutations on projects, agents, assets, memory and MCP servers are owner-only; `kiro/auth*` follows the member rules of R2.5; `edge/fs/*` and `edge/preview` are owner-only for every method | `403 FORBIDDEN` |
| 5 | Operator token present | `503 BFF_TOKEN_UNCONFIGURED` |
| 6 | `X-KD-Board` valid; base URL valid (relay or edge API) | `400 INVALID_BOARD`, `500 BFF_UPSTREAM_INVALID` |
| 7 | Scope `session_id` in the query; replace `session_prefix` for approvals | none |
| 8 | Body: JSON only, `Content-Length` valid, at most 262 144 bytes; scope `session_id` in the body (the `liveKiroRun` flag is still computed but drives no check) | `415`, `400`, `413` |
| 9 | Approval decision: caller must own the approval | `404`, `502` |
| 10 | Fetch with a timeout (90 s, or 15 min for runs); meter the run stream. There is no credit check: the board's Kiro plan limits runs | `504`, `502` |

Outbound headers are created from scratch (`authorization`, `x-request-id`, `accept`, `content-type`, and `x-kd-session` for relayed calls). The client's cookie and forwarding headers are not copied.

The allow-list is a list of anchored regular expressions in `bff.ts`. It covers health, Kiro status, capabilities, auth (`""`, `login`, `login/cancel`, `login/callback`, `logout`, `usage`), MCP catalog and servers, projects, agents, workspace and file, run stream, assets, memory, workflow runs, router decide, approvals, edge metrics and files, the owner-only `edge/fs/*` routes and `edge/preview` (see `workspace-files-and-preview`). `factory-reset` is called only by `resetBoard`, which `DELETE /api/boards/:id` uses, with the caller's session.

`withUser` (`guard.ts`) is the same pipeline for the other routes: CSRF for mutating methods, session, handler. It maps `AuthBackendError` to `503 AUTH_UNAVAILABLE` and any other error to `500 INTERNAL_ERROR`. `callForUser` calls a Cloud Relay route as the user and maps its failures to safe errors.

## Credit metering (`meter.ts`, display only)

KiroDesk sets no credit limit. `usageCheck` in `apps/cloud/src/chats.ts` returns `limit: null` and `exceeded: false`, and the BFF does not call it before a run. Metering feeds the "credits used" display only.

`meterRunStream` wraps the upstream body in a `ReadableStream` that forwards each chunk unchanged and parses `event:` and `data:` lines. For each `result` event it adds `payload.credits_used` when it is a finite number from 0 to 100. It records the total once, in `pull` on completion, on an upstream error and in `cancel` (browser gone), after cancelling the upstream reader. A failed record call is swallowed.

## Cockpit state (`DeskShell.tsx`)

`DeskShell` owns the state; the other components are mostly presentational.

| Concern | State and rule |
|---|---|
| Boards | `boards`, `boardsLoaded`, `boardId`. `refreshCockpit` loads `/api/boards`, picks a board (current, `kd.board`, first online, first), then loads projects, status, workspace tree, metrics, approvals, capabilities, chats and usage in parallel. Without a board it clears everything and shows onboarding. |
| Project | `projectId`, remembered as `kd.project.<board>`. `bffGet` adds `project=` to `kiro/(workspace|capabilities|agents|workflows)` requests. |
| Chat | `chatId`, `turns`, `kiroSessionId`, `pending`, `events`. `sessionId` is `chatId` or `desk-draft`. `ensureChat` creates the chat on the first run with board, project, agent, mode, model and tool servers. |
| Run | `executeRun` builds the request, reads the SSE stream, stores turns through `saveTurns`, and refreshes the chat list and (for owners) the balance. `modeOverride` is `kiro_cli` when an agent, workflow, Spec mode, tool server or resume is used. |
| Parallel agents | `runCrew` (`crew.ts` `streamAgent`) runs each selected agent in its own session `<chat>-c<i>`, then a lead run (`synthesisPrompt`) with no tools. The identifiers keep the old "crew" name; the visible label is still "Parallel crew" and changes in task 11. |
| Decisions | `pending` renders in `Conversation`. `handleInteractionAnswer` resumes with `resume_id` and `approve_tools`. |
| Approvals queue | `approvals` for the current session id, `handleApprovalDecision`, `handleCreateApproval` (manual guardrail check). These are the edge approval records, separate from Kiro's own tool approvals (`pending`). |
| Credits | `usage` (`/api/usage`), `kiroBalance` (owners, `kiro/auth/usage`), `creditsUsedTotal` (this chat), `creditsSavedTotal` (routing). |
| Layout | `sidebarOpen`, `inspectorOpen`, `inspectorTab`. Keyboard: Ctrl or Cmd K, Ctrl or Cmd Shift O, Esc (stops a stream when no dialog is open). |

## Components

- **Composer** (`Composer.tsx`): textarea (Enter sends), options popover (`role="dialog"`), engine menu (`role="menu"` with `menuitemradio`), model select, send and stop buttons. Props lock fields with `locked` (Kiro session started) and `isStreaming`. `ENGINE_CHOICES` in `types.ts` defines Auto, Local and Kiro.
- **Conversation** (`Conversation.tsx`): welcome and home screens, turn list, live turn, `CrewBoard` (parallel agents), decision card, "Jump to live". `Steps` renders `ActivityStep` lists.
- **Inspector** (`Inspector.tsx`): tabs, `KiroPlanCard`, Usage, Context, Node, spec progress, `WorkflowsCard`, `.kiro` workspace, Files, approvals queue, guide. Embeds `KiroConnect` and `removeBoardCompletely` for owners.
- **Sidebar** (`Sidebar.tsx`): board and project button, New chat, Workspace tools, chat list with search, footer with account and guide. Slots receive `BoardsPanel`, `ProjectsPanel`, the four managers and `AccountMenu`.
- **Guide** (`Guide.tsx`): `CAPABILITIES` (four starter cards), `GLOSSARY`, `CapabilityCards`. The ids `crew` and `workflow` exist in the code but are not in the card list.
- **Managers**: `AgentsManager`, `AssetsManager`, `McpManager`, `MemoryManager` take `isOwner` and render write controls only for owners. The BFF enforces the same rule (R2.4).

## Run stream (client)

The client reads the response body line by line, keeps lines that start with `data:`, parses them as `KiroProgressEvent` and ignores anything else. Event types used: `delta` (text), `result` (final payload with `credits_used`, `kiro_session_id`, `status`, `pending`), `error` and the step events (`progress`, `tool_call`, `interaction`). Steps are saved without `delta` and `result`.

## Error and message handling

| Source | What the operator sees |
|---|---|
| Non-OK start of a run | The envelope's `error.message` in the banner (`403`, `429`, `503`). R3.5 adds a dedicated message for run caps, which exist only when an operator sets them. |
| Stream without result | The last `error` event summary, else a generic message. |
| Abort | "Run stopped. Anything already started on the board may still finish." |
| Network failure | "The connection to the board was interrupted." |
| `401` from any call | Redirect to `/login`. |

## Requirement coverage

| Requirement | Component, route or file |
|---|---|
| R1.1 | `auth.ts` (`setSessionCookie`), `lib/board.ts`, all `fetch` calls use same-origin paths |
| R1.2 | `bff.ts` `validateCsrfBoundary`; `guard.ts` `withUser`; `auth/[action]/route.ts` |
| R1.3 | `bff.ts` `proxyToEdgeApi` steps 1 to 3 |
| R1.4 | `bff.ts` `ALLOWED_UPSTREAM_PATTERNS`, `resolveUpstreamPath` |
| R1.5 | `bff.ts` board header, `resolveAuthOrigin`, `resolveBaseOrigin` |
| R1.6 | `bff.ts` `outboundHeaders` |
| R1.7 | `bff.ts` `resolveBaseOrigin`, `resolveAuthOrigin`; `auth.ts` `authBase` |
| R1.8 | `bff.ts` body checks |
| R1.9 | `bff.ts` `UPSTREAM_TIMEOUT_MS`, `RUN_STREAM_TIMEOUT_MS`, response headers |
| R1.10 | `bff.ts` `isRunStream` branch, `meter.ts` `meterRunStream` |
| R1.11 | `middleware.ts` |
| R1.12 | `app/api/desk/[...path]/route.ts` `maxDuration` (open) |
| R2.1 | `auth.ts` `scopeSessionId`; `bff.ts` query and body scoping |
| R2.2 | `bff.ts` `sessionPrefix` handling for `GET /api/approvals` |
| R2.3 | `bff.ts` `decisionMatch` ownership check |
| R2.4 | `bff.ts` owner-only prefixes (projects, agents, assets, memory, MCP servers) and `edge/fs/*`, `edge/preview`; no test (task 6) |
| R2.5 | `bff.ts` `/api/kiro/auth` member rules; no test (task 6) |
| R2.6 | `chats/route.ts`, `chats/[id]/route.ts`, `chats/[id]/turns/route.ts`, `usage/route.ts`, `guard.ts` |
| R2.7 | Cloud Relay `canUseBoard` (security-hardening R4); `boards/route.ts` list |
| R3.1 | removed (no code; `bff.ts` has no usage check) |
| R3.2 | `meter.ts` `meterRunStream`, `recordUsage` |
| R3.3 | `DeskShell.tsx` top bar meter; `types.ts` `KiroBalance`, `UsageInfo` |
| R3.4 | `DeskShell.tsx` `loadKiroBalance`, `saveTurns` |
| R3.5 | `DeskShell.tsx` `executeRun` error handling, `Conversation.tsx` banner (open) |
| R4.1 | `DeskShell.tsx` `boardsLoaded` boot screen |
| R4.2 | `DeskShell.tsx` `noBoard`; `Sidebar.tsx` `noBoard` branch; `Conversation.tsx` hero |
| R4.3 | `DeskShell.tsx` `refreshCockpit`, `selectBoard`, `selectProject`, `resetConversation` |
| R4.4 | `DeskShell.tsx` `ensureChat`, `boardChats`, `selectChat`; `chats/route.ts` |
| R4.5 | `DeskShell.tsx` top bar; `Inspector.tsx` |
| R4.6 | `DeskShell.tsx` `togglePin`, `renameChat`, `deleteChat`; `Sidebar.tsx`; `chats/[id]/route.ts` |
| R5.1 | `Composer.tsx` engine menu; `types.ts` `ENGINE_CHOICES`; `DeskShell.tsx` `modeOverride` |
| R5.2 | `Composer.tsx` options popover and model select |
| R5.3 | `DeskShell.tsx` `runCrew`; `crew.ts`; `Conversation.tsx` `CrewBoard` |
| R5.4 | `Composer.tsx`, `Conversation.tsx`, `DeskShell.tsx`, `crew.ts` labels (open) |
| R5.5 | `Composer.tsx` `submit`, `onKeyDown`; `DeskShell.tsx` Esc handler, `stopRun` |
| R5.6 | `DeskShell.tsx` `executeRun` (`router/decide`) |
| R5.7 | `DeskShell.tsx` `executeRun` stream reader |
| R5.8 | `DeskShell.tsx` `saveTurns`; `chats/[id]/turns/route.ts` |
| R5.9 | `Conversation.tsx` home screen; `Guide.tsx` `CAPABILITIES`; `DeskShell.tsx` `applyCapability`, `boardFacts` |
| R5.10 | `DeskShell.tsx` banner, `failedRun` |
| R6.1 | `Conversation.tsx` `AssistantTurn`, `Steps`, live turn |
| R6.2 | `Conversation.tsx` `AssistantTurn` meta (open) |
| R6.3 | `Conversation.tsx` decision card; `DeskShell.tsx` `handleInteractionAnswer` |
| R6.4 | `Conversation.tsx` `blocked_reason` note |
| R6.5 | `Conversation.tsx` option buttons and reply field |
| R6.6 | `Conversation.tsx` decision card; `lib/types.ts` `shell_approval_enabled` (open) |
| R6.7 | `Conversation.tsx` turn details; engine result (open) |
| R6.8 | `Conversation.tsx` `kd-jump` |
| R7.1 | `Inspector.tsx` tab list |
| R7.2 | `Inspector.tsx` `KiroPlanCard`, Usage and Context cards |
| R7.3 | `Inspector.tsx` Board tab cards; `KiroConnect.tsx`; `removeBoard.ts` |
| R7.4 | `DeskShell.tsx` `specProgress` effect |
| R7.5 | `Inspector.tsx` `WorkflowsCard`; `DeskShell.tsx` `runWorkflow`, `loadWorkflowRuns` |
| R7.6 | `DeskShell.tsx` `inspectKiroFile`, `bffGet` project scoping |
| R7.7 | `Inspector.tsx` Files card (`features/files/FileExplorer.tsx`); see `workspace-files-and-preview` |
| R7.8 | `Inspector.tsx` approvals tab; `DeskShell.tsx` `handleApprovalDecision`, `handleCreateApproval` |
| R7.9 | `Inspector.tsx` guide tab; `Guide.tsx` |
| R8.1 | `Sidebar.tsx` context panel; `BoardsPanel.tsx`; `ProjectsPanel.tsx` |
| R8.2 | `BoardsPanel.tsx` `BoardAccess`; `boards/[id]/members/route.ts` |
| R8.3 | `ProjectsPanel.tsx` |
| R8.4 | `Sidebar.tsx` Workspace tools (incl. App preview and Files); managers in `features/{agents,assets,mcp,memory}` |
| R8.5 | `Sidebar.tsx` chat groups, search, `lib/time.ts` |
| R8.6 | `DeskShell.tsx` `matchMedia` handling; `Sidebar.tsx` |
| R9.1 | `DeskShell.tsx` skip link, header, main; `Sidebar.tsx` nav and aside; `Inspector.tsx` aside |
| R9.2 | `globals.css`, `polish.css`, `desk.css` |
| R9.3 | `Conversation.tsx`, `DeskShell.tsx` boot screen, `KiroConnect.tsx` |
| R9.4 | `KiroConnect.tsx`, `Inspector.tsx` cards (open) |
| R9.5 | `globals.css`, `desk.css`, `polish.css` |
| R10.1 | `apps/web/package.json` (open) |
| R10.2 | `bff.ts` `resetBoard` (open) |
| R10.3 | `removeBoard.ts` (open) |
| R10.4 | `KiroConnect.tsx` (open) |
| R10.5 | `bff.ts` `proxyToEdgeApi` (open) |

## Test coverage today

None in `apps/web` (task 6 owns the gap). `package.json` has only `dev`, `build`, `start` and `typecheck`, and no test dependency. The BFF behaviour was verified by hand and by end-to-end checks recorded in `security-hardening` task 7. The edge API side has pytest coverage.

## Known limits

- The desk route sets `maxDuration = 300` (seconds), while the BFF allows 15 minutes for a run and the edge API allows workflow runs at least 420 seconds. A host that enforces `maxDuration` ends a longer run early (R1.12).
- The BFF does not export `PATCH` on `/api/desk/*`. All current writes use `POST`, `PUT` and `DELETE`.
- Session lookups are cached for 15 seconds, so a revoked session can keep working that long on the same server instance.
- The `shell_approval_enabled` capability reaches the browser (`lib/types.ts`) and no component reads it.

## Not in scope

Kiro sign-in details (`board-kiro-login`), onboarding, pairing and removal (`board-lifecycle`), the engine, guardrails and run caps (`kiro-engine`, `hybrid-router-and-approvals`), and the Cloud Relay's account model (`security-hardening`).

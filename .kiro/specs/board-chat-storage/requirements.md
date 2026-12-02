# Board chat storage: requirements

Chat content moves from Cloud DB to the board that ran the chat. Cloud DB keeps only an index: which chat exists, on which board, for which user, whether it is pinned, and when it changed. The board keeps the conversation (title, prompts, answers, tool timelines) under the same chat id, separately for each user. Deleting a chat archives it on the board; nothing on the board is deleted except when the whole board is removed.

Status tags: **[open]** not built yet; tracked in `tasks.md`. Everything in this spec is open.

Components: edge API `apps/api` (new `app/chat/store.py`, `app/chat/titles.py`, `app/chat/store_routes.py`), board agent `apps/board-agent/desk_agent.py`, Cloud Relay `apps/cloud/src` (`chats.ts`, `index.ts`, `boards.ts`), Cloud DB migration `0011`, BFF `apps/web/src/app/api/chats/*` and `apps/web/src/lib/bff.ts`, cockpit `apps/web/src/features/desk` (`DeskShell.tsx`, `Sidebar.tsx`, `types.ts`), shared types `packages/shared`.

Related: this spec answers `board-lifecycle` R12.1 (chats of a removed board).

## Decisions from the owner

- D1. The board creates a short, fitting title from the first prompt, using the local model. [owner]
- D2. When a board is offline, its chats show as offline and do not load. Data stays on the board. [owner]
- D3. Deleting a chat removes it from Cloud DB and archives it on the board. The board never deletes chat files; it only archives them, so they can be used later. [owner]
- D4. Removing a board completely deletes its chat content, on the board and in Cloud DB. This is the only case where chat content is deleted. [owner]
- D5. The board keeps each user's chats separate. [owner]
- D6. Each user has their own workspace on the board, with their own settings (R12). [owner]
- D7. Inside their own workspace a user may delete whatever they want (agents, steering, skills, hooks, workflows, MCP servers, memories); those deletes are real. D3 still applies to chats. [owner; chat part to confirm]

## R1. Identity reaches the board

- R1.1 WHEN the Cloud Relay proxies a request to a board, THE SYSTEM SHALL add the header `X-KD-User` with the id of the user behind the session, and SHALL drop any `X-KD-User` value it received from its caller.
- R1.2 THE board agent SHALL forward `X-KD-User` to the edge API, in addition to `accept`, `content-type` and `x-request-id`.
- R1.3 IF a request to `/api/chats*` on the edge API has no `X-KD-User`, or the value does not match `^[A-Za-z0-9_-]{1,64}$`, THEN THE SYSTEM SHALL return 401 `USER_REQUIRED` before reading the body.
- R1.4 THE edge API SHALL check the operator token (existing middleware) before it reads `X-KD-User`.

## R2. Where chats are stored on the board

- R2.1 THE SYSTEM SHALL store chats under `KIRODESK_CHAT_ROOT`, by default `~/.local/share/kirodesk/chats`.
- R2.2 IF the resolved chat root is inside `KIRO_WORKSPACE_ROOT` or `KIRODESK_PROJECTS_ROOT`, or is a symlink, THEN every `/api/chats*` route SHALL return 503 `CHAT_STORE_UNSAFE`, so Kiro tools and the file explorer (`workspace-files-and-preview`) can never read chat content.
- R2.3 THE SYSTEM SHALL keep each user's chats in `users/<user id>/chats/<chat id>/`, with `meta.json` (title, title source, project, agent, mode, model, MCP servers, Kiro session id, created and updated times) and `turns.jsonl` (one turn per line).
- R2.4 THE SYSTEM SHALL build every path from ids that match `^[A-Za-z0-9_-]{1,64}$`, resolve it, and require it to stay inside the user's directory. IF the check fails, THEN it SHALL return 404 `NOT_FOUND`.
- R2.5 THE SYSTEM SHALL write `meta.json` atomically (temp file and replace), and SHALL append turns with a flush and fsync, holding one lock per chat while it writes.

## R3. Creating a chat and saving turns

- R3.1 WHEN the first run of a new chat starts, THE SYSTEM SHALL create the index row in Cloud DB (owner, board, project, created time; no title and no content) and then create the chat on the board with the same id.
- R3.2 IF creating the chat on the board fails, THEN THE SYSTEM SHALL delete the new Cloud DB row and show the error. The run SHALL NOT start.
- R3.3 WHEN a run ends, THE SYSTEM SHALL save its turns (1 to 4 per call) to the board, and SHALL update `updated_at` and the per-chat settings (agent, mode, model, MCP servers, Kiro session id) in Cloud DB.
- R3.4 THE SYSTEM SHALL keep today's limits on the board: content up to 20,000 characters, events up to 32,000 characters of JSON (dropped if larger, text kept), credits from 0 to 100, at most 500 turns per chat (409 `CHAT_FULL` beyond that).
- R3.5 THE SYSTEM SHALL NOT write titles, prompts, answers or tool timelines to Cloud DB for new chats.

## R4. Titles

- R4.1 WHEN the first user turn of a chat is saved, THE SYSTEM SHALL set a fallback title at once (the prompt, whitespace collapsed, cut to 60 characters) and then ask the local model for a short title.
- R4.2 THE title request SHALL use the board's Ollama model with a timeout of 10 seconds, at most 24 output tokens, and only the first 1,000 characters of the prompt.
- R4.3 THE SYSTEM SHALL accept a model title only when, after removing quotes, markdown and control characters, it is one line of 3 to 60 characters. Otherwise it SHALL keep the fallback title.
- R4.4 IF Ollama is unavailable or times out (for example on `board-emu`), THEN THE SYSTEM SHALL keep the fallback title and SHALL NOT fail the save.
- R4.5 IF the user renamed the chat before the model answered, THEN THE SYSTEM SHALL keep the user's title.
- R4.6 WHEN a user renames a chat, THE SYSTEM SHALL store the new title (1 to 80 characters) on the board only.

## R5. Listing and opening chats

- R5.1 WHEN the cockpit loads the chat list, THE SYSTEM SHALL read the index from Cloud DB (up to 200 rows, pinned first, newest first) and the titles from each online board, one request per board, for that user's chats only.
- R5.2 WHILE a chat's board is offline, THE SYSTEM SHALL show the chat with the board's name and "offline", and SHALL NOT let the user open it.
- R5.3 IF a board does not have a chat that Cloud DB lists (lost or archived outside KiroDesk), THEN THE SYSTEM SHALL show it as "content not found on <board>".
- R5.4 WHEN a user opens a chat, THE SYSTEM SHALL load its settings and its turns from the board in pages of at most 50 turns and at most 256 KB, newest page first, and SHALL load older pages when the user scrolls up.
- R5.5 THE SYSTEM SHALL search chat titles in the browser, over the titles it loaded. Titles of offline boards are not searchable.

## R6. Separation between users

- R6.1 THE SYSTEM SHALL serve a chat only to the user who created it. IF another user asks for it, THEN the board SHALL return 404 `NOT_FOUND`, as for a chat that does not exist.
- R6.2 THE SYSTEM SHALL keep applying the Cloud DB ownership check (`chats.user_id`) in the Cloud Relay and the board membership check in the relay. A board only answers for the user in `X-KD-User`.
- R6.3 WHEN a member loses access to a board, THE SYSTEM SHALL keep their chats on the board, and they SHALL NOT be able to open them through KiroDesk until access is given back.

## R7. Deleting (archiving) a chat

- R7.1 WHEN a user deletes a chat, THE SYSTEM SHALL mark its Cloud DB row as `archiving` (hidden from the list), ask the board to archive it, and remove the Cloud DB row once the board answers 200 or 404.
- R7.2 WHEN the board archives a chat, THE SYSTEM SHALL move its folder to `users/<user id>/archive/<chat id>/`, adding a UTC timestamp to the name if that folder exists, and SHALL NOT delete any file.
- R7.3 IF the board is offline, THEN THE SYSTEM SHALL keep the row as `archiving` and retry each time that user loads the chat list while the board is online, at most 10 chats per load.
- R7.4 THE SYSTEM SHALL NOT offer to open, restore or list archived chats in this version. Restoring is a later feature.

## R8. Removing a board

- R8.1 WHEN a board is removed completely, THE Cloud Relay SHALL delete every Cloud DB chat row of that board (and any `chat_turns` of those chats) in the same batch as the rest of the removal.
- R8.2 WHEN the board runs its factory reset, THE SYSTEM SHALL delete the whole chat root, archives included. This is the only path that deletes chat files.
- R8.3 THE removal dialog SHALL say that the board's chats are deleted.

## R9. Existing chats in Cloud DB

- R9.1 BEFORE moving existing chats, THE SYSTEM SHALL export the Cloud DB database to a backup file kept by the owner.
- R9.2 WHEN an owner starts the move, THE SYSTEM SHALL copy each chat whose board is online to that board (title, settings, turns, same id, same user), check that the board stored the same number of turns, and only then remove the title and turns from Cloud DB.
- R9.3 IF a chat's board is offline, THEN THE SYSTEM SHALL leave the chat in Cloud DB unchanged and report it. Running the move again SHALL skip chats already moved.
- R9.4 WHILE a chat is still in Cloud DB, THE SYSTEM SHALL open it from Cloud DB as today.
- R9.5 Chats without a board (`board_id` empty) or on a board that no longer exists SHALL stay in Cloud DB and be reported for a decision.

## R10. Product copy

- R10.1 THE SYSTEM SHALL update `product.md`, `structure.md`, `README.md` and the sign-in page so they say: chats stay on your board; KiroDesk's Cloud DB keeps only chat ids, board, owner, pin state and times.
- R10.2 Copy SHALL still say that in `kiro_cli` mode prompts and the files Kiro reads go to Kiro's models.

## R11. Safety

- R11.1 THE SYSTEM SHALL NOT log chat titles, prompts, answers or tool timelines on the board, in the agent, in the Cloud Relay or in the BFF.
- R11.2 Every new route SHALL return `X-Request-Id` and the standard envelope `{ ok, error: { code, message, field, retryable }, meta }`.
- R11.3 IF the chat store cannot be read or written, THEN THE SYSTEM SHALL return a generic error and SHALL NOT fall back to Cloud DB for new content.
- R11.4 Tests SHALL force `KIRO_ENGINE_MODE=local`, mock Ollama, and never call `kiro-cli` live.

## R12. A workspace per user

- R12.1 THE SYSTEM SHALL give every user of a board their own workspace at `KIRODESK_USERS_ROOT/<user id>/workspace`, created on first use with the `.kiro` skeleton of `create_project` and the guard hooks.
- R12.2 THE owner's workspace SHALL be the board's current workspace (`KIRO_WORKSPACE_ROOT`), so nothing the owner has today moves.
- R12.3 THE SYSTEM SHALL resolve every workspace-scoped request (files and the file explorer routes `/api/edge/files`, `/api/edge/file` and `/api/edge/fs/*`, the app preview `/api/edge/preview`, `.kiro` viewer, agents, steering, skills, hooks, workflows, MCP servers, memory, projects, runs) against the workspace of the user in `X-KD-User`, and SHALL return 404 for anything outside it. [open]
- R12.4 A user's projects SHALL live under `KIRODESK_USERS_ROOT/<user id>/projects/` (the owner's under `KIRODESK_PROJECTS_ROOT`). Users SHALL NOT see each other's projects.
- R12.5 THE SYSTEM SHALL let members change the settings of their own workspace. Owner-only SHALL remain: the board's Kiro account, removing the board, members and invitations.
- R12.6 Memories SHALL be stored with the user's workspace scope only. A member SHALL NOT create or see board-wide (`Global`) memories.
- R12.7 Shared by all users of a board, read-only for members: the board's Kiro account and credits, the `board` MCP server, telemetry and the guard hooks.
- R12.8 Kiro runs SHALL use the user's workspace (or one of the user's projects) as the working directory, so Kiro reads only that user's files.
- R12.9 UNTIL R12.3 is built, THE BFF SHALL keep `/api/edge/fs/*` and `/api/edge/preview` owner-only (403 for members, every method), because the workspace is shared and a member would change the owner's files. WHEN R12.3 ships, THE SYSTEM SHALL scope these routes to the caller's workspace and apply the decision of Q5 on member access. The owner-only rule exists today in `apps/web/src/lib/bff.ts` (see `workspace-files-and-preview` R6.1). [open]

## Open questions

- Q1. D7 says users may delete anything in their workspace. Should deleting a chat still archive it on the board (D3), or delete it for real like the rest?
- Q2. Should an owner be able to read members' chats on their own board? Today they cannot, and this spec keeps that.
- Q3. A member's new workspace: start empty (skeleton only), or start from a copy of the owner's steering and agents?
- Q5. Once workspaces are per user, may members edit, upload and delete files, and open the app preview, in their own workspace? Today those routes are owner-only (R12.9; `workspace-files-and-preview` Q1).
- Q4. kiro-cli keeps memory in the board account's home folder, shared by everyone who runs it. R12.6 relies on workspace scopes; check in task 26 that a member's run cannot read another workspace's memories.

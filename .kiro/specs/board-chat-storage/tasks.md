# Board chat storage: tasks

Order matters: each step must work while the next one is not deployed yet.

## Edge API and agent (board)

- [ ] 1. Check how the edge API runs on KiroFriend (one uvicorn worker? working directory, `KIRO_WORKSPACE_ROOT`, `KIRODESK_PROJECTS_ROOT`) and how code is installed there (open question Q3)
- [ ] 2. `KIRODESK_CHAT_ROOT` setting and the root safety check: not inside a workspace or projects root, not a symlink, 503 `CHAT_STORE_UNSAFE` (R2.1, R2.2)
- [ ] 3. `ChatStore`: per-user layout, id checks, atomic `meta.json`, fsynced `turns.jsonl`, per-chat lock, limits, paging by `seq` with 50 turns and 256 KB caps, partial-line tolerance (R2.3 to R2.5, R3.4, R5.4)
- [ ] 4. `require_chat_user` dependency and `/api/chats` routes: create, list by ids, get page, append turns, rename, archive, import (R1.3, R1.4, R3, R4.6, R5, R6.1, R7.2, R9.2)
- [ ] 5. Titles: fallback title, Ollama request with 10 s timeout and 24 tokens, `clean_title`, background replace only while `title_source` is `fallback` (R4.1 to R4.5)
- [ ] 6. Factory reset deletes the chat root and reports `chats_removed` (R8.2)
- [ ] 7. Agent forwards `x-kd-user` (R1.2)
- [ ] 8. Tests `test_chat_store.py`, `test_chat_titles.py`, agent header test. Add `get_chat_store` to the cache clears in `conftest.py` (R11.4)
- [ ] 9. Install on KiroFriend and restart `kirodesk-api` and `kirodesk-agent` (needs the owner's OK)

## Cloud Relay and Cloud DB

- [ ] 10. Back up the Cloud DB with the provider's export tool, then apply migration `0011` (needs the owner's OK) (R9.1)
- [ ] 11. `handleDeviceProxy` adds `x-kd-user` and never passes a caller's value (R1.1)
- [ ] 12. `chats.ts`: `create` for board chats, `list` with `storage` and `status`, `touch`, `delete` to `archiving`, `purge`, `archiving` list, `migrate-done`; legacy turns only for `d1` rows (R3.1, R3.5, R5.1, R7.1, R7.3, R9.2)
- [ ] 13. `boards.ts` `remove` batch deletes the board's chats and legacy turns (R8.1)
- [ ] 14. Deploy the Cloud Relay

## BFF and cockpit

- [ ] 15. `boardCall` helper in `bff.ts` with offline mapping
- [ ] 16. Rewrite `/api/chats`, `/api/chats/[id]` and `/api/chats/[id]/turns` to orchestrate the Cloud Relay and the board; add `POST /api/chats/migrate` (R3, R5, R7, R9)
- [ ] 17. Move `ChatSummary` and the turn DTOs to `packages/shared`; add `storage`, `state` and `board_name`
- [ ] 18. Sidebar offline and missing states; paged chat loading; title refresh after the first turn; no title sent on create (R4, R5.2, R5.3, R5.4)
- [ ] 19. "Move chats to boards" button with a result report (R9.2, R9.3, R9.5)
- [ ] 20. Removal dialog says the board's chats are deleted (R8.3)
- [ ] 21. `npx tsc --noEmit`, deploy to Vercel

## Copy and checks

- [ ] 22. Update `product.md`, `structure.md`, `README.md` and the sign-in page (R10)
- [ ] 23. Check on production: new chat gets a model title; chat content does not appear in Cloud DB (`SELECT title FROM chats` and `chat_turns` count); offline board shows offline rows; delete archives on the board (folder moved, nothing deleted); a second account cannot open the first account's chat (404); a long chat pages
- [ ] 24. Run the move for existing chats and review the report (R9)
- [ ] 25. Mark `board-lifecycle` R12.1 and task 16 as covered by this spec

## A workspace per user (R12)

- [ ] 26. Check how kiro-cli scopes memory with several workspaces on one board account; decide R12.6 (Q4)
- [ ] 27. `KIRODESK_USERS_ROOT` setting, `resolve_user_workspace(settings, user_id)` with the same id and path checks as the chat store; owner maps to `KIRO_WORKSPACE_ROOT` (R12.1, R12.2)
- [ ] 28. Route every workspace-scoped edge route through the user's workspace: files (`/api/edge/files`, `/api/edge/file`, `/api/edge/fs/*`), the app preview (`/api/edge/preview`), `.kiro` tree and viewer, agents, assets, MCP servers, memory, projects, runs. Until then the BFF keeps `fs/*` and `preview` owner-only; then apply Q5. `workspace-files-and-preview` task 11 depends on this task (R12.3, R12.4, R12.8, R12.9)
- [ ] 29. BFF: members may change their own workspace settings; keep owner-only for the Kiro account, board removal, members and invitations (R12.5)
- [ ] 30. Memory scope: members only get workspace-scoped memories (R12.6)
- [ ] 31. Tests: two users on one board cannot see each other's files, settings, projects or memories (404) (R12.3, R6.1)

## Found while checking the board

- [ ] 32. `kirodesk-api` on KiroFriend listens on `0.0.0.0:8000`; `docs/EDGE_SETUP.md` says `127.0.0.1` only. Change the unit to `--host 127.0.0.1` (the agent uses loopback) after the owner agrees

# Board chat storage: design

## Overview

Today the BFF writes chats straight to the Cloud Relay (`/v1/chats/*`), and Cloud DB holds titles and turns (`chats`, `chat_turns`). After this change:

```text
Browser ── /api/chats* ──> BFF ──┬─> Cloud Relay /v1/chats/*  (index only: id, user, board, pinned, times, settings)
                                 └─> Cloud Relay /v1/devices/{board}/proxy/api/chats*  ──> relay ──> agent ──> edge API
                                                                    (adds X-KD-User)            (forwards it)   (content)
```

The BFF stays the only orchestrator. The browser API (`/api/chats*`) keeps its paths, so most cockpit changes are in the data it reads back.

## Identity (R1)

- `handleDeviceProxy` in `apps/cloud/src/index.ts` builds the forwarded headers from scratch today (`x-request-id`, `content-type`, `accept`). It adds `x-kd-user: actor.id`. Because the headers are rebuilt, a browser or BFF value can never pass through.
- `desk_agent.py`: add `x-kd-user` to `_FORWARDED_REQ_HEADERS`.
- Edge API: a FastAPI dependency `require_chat_user(request) -> str` reads `x-kd-user`, checks the pattern and raises `KiroEngineError(code="USER_REQUIRED", status_code=401)`. The operator-token middleware already runs first, so only the agent (and loopback callers with the token) can set it.
- The direct BFF-to-edge path (`KIRODESK_API_URL`, used without a board) is not used for chats.

## Storage on the board (R2)

New setting `kirodesk_chat_root: Path = ~/.local/share/kirodesk/chats` in `config.py`.

```text
<chat root>/
  users/<user id>/
    chats/<chat id>/meta.json      # {"v":1,"title","title_source":"fallback|model|user","project","agent","mode","model",
                                   #  "mcp_servers","kiro_session_id","created_at","updated_at","turns":N}
    chats/<chat id>/turns.jsonl    # {"seq","role","content","events","credits","created_at"} per line
    archive/<chat id>[-<UTC stamp>]/
```

- `ChatStore` (`app/chat/store.py`), cached with `lru_cache` like the other stores (added to both clear lists in `tests/conftest.py`).
- Safety check on first use: resolve the root, refuse a symlink, and refuse if `is_relative_to` the workspace root or projects root (R2.2). The result is cached. A failure gives 503 `CHAT_STORE_UNSAFE`.
- The `KIRODESK_DB_PATH` data directory is not reused: on KiroFriend it sits inside the workspace (`apps/api/data`), which the file explorer and Kiro tools can read.
- Writes: `meta.json` through `tempfile.mkstemp` plus `os.replace` (the `assets._write_atomic` pattern). Turns are appended to `turns.jsonl`, then flushed and fsynced. `meta.turns` is updated after the append, so a crash mid-write leaves at most one partial last line, which the reader skips.
- One `asyncio.Lock` per `(user, chat)`, kept in a dict on the store. This assumes the edge API runs one worker process, as the systemd unit does today (check in task 1).
- Directories are created with mode 0700 and files with 0600.

## Edge API routes (`app/chat/store_routes.py`, prefix `/api/chats`)

All routes depend on `require_operator` and `require_chat_user`. Ids are path parameters with the pattern `^[A-Za-z0-9_-]{1,64}$`.

| Route | Body or query | Result |
|---|---|---|
| `POST /api/chats` | `{chat_id, project?, agent?, mode?, model?, mcp_servers?}` | 201 `{chat}`. Creating an existing id for the same user returns 200 (idempotent). |
| `GET /api/chats?ids=a,b,...` (max 200) | | `{chats:[{id,title,updated_at,turns}]}`. Unknown and archived ids are left out. |
| `GET /api/chats/{id}?before=<seq>&limit=50` | | `{chat: meta, turns:[...], next_before: seq or null}`. Pages are capped at 50 turns and 256 KB. |
| `POST /api/chats/{id}/turns` | `{turns:[1..4], kiro_session_id?, agent?, mode?, model?, mcp_servers?}` | 201 `{saved, title}`. |
| `PATCH /api/chats/{id}` | `{title}` | 200 `{chat}`. Sets `title_source = "user"`. |
| `POST /api/chats/{id}/archive` | | 200 `{archived:true}`. 404 when already archived or unknown. |
| `POST /api/chats/{id}/import` | `{title, created_at, settings, turns:[...]}` | Migration only (R9). It refuses (409) if the chat already exists with turns. |

Another user's chat id resolves to a different directory, so it returns 404 with no extra check (R6.1).

Pages are capped because the relay carries each answer in one WebSocket message, which the relay platform limits to 1 MiB, and a 500-turn chat can be several MB.

## Titles (`app/chat/titles.py`, R4)

- `fallback_title(prompt)`: collapse whitespace and cut to 60 characters.
- `async generate_title(settings, prompt) -> str | None`: one `httpx` POST to `{ollama_base_url}/api/generate` with `stream: false`, `options: {temperature: 0.2, num_predict: 24}`, a 10 s timeout, and the system prompt "Write a title of at most 6 words for this request. Reply with the title only." The prompt is cut to 1,000 characters.
- `clean_title(text)`: keep the first line, strip quotes, `#`, `*`, backticks and control characters, collapse whitespace, and accept 3 to 60 characters. Anything else gives `None`.
- On the first user turn, the append writes the fallback title with `title_source = "fallback"` and schedules `generate_title` as a FastAPI `BackgroundTask`. The task replaces the title only if `title_source` is still `"fallback"`.
- The model output is treated as untrusted text: it is never executed or used in a path.

## Cloud DB and Cloud Relay changes (migration `0011_board_chats.sql`)

```sql
ALTER TABLE chats ADD COLUMN storage TEXT NOT NULL DEFAULT 'd1' CHECK (storage IN ('d1','board'));
ALTER TABLE chats ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archiving'));
CREATE INDEX IF NOT EXISTS idx_chats_board ON chats(board_id);
```

- `title` stays `NOT NULL`. Board chats store `''`.
- `chats/create`: `board_id` becomes required for new chats. It inserts `storage='board'` and `title=''`, and accepts no title.
- `chats/list`: filters `status='active'` and returns `storage`. For `storage='board'`, it returns no title.
- `chats/turns` and the turn part of `chats/get` stay only for `storage='d1'` rows (legacy and migration). For board rows, `chats/turns` becomes `chats/touch`: it updates `updated_at` and the settings, and writes no content.
- `chats/delete`: sets `status='archiving'`. The new `chats/purge` hard-deletes a row (and its legacy turns) once the board has archived it. The new `chats/archiving` lists the caller's archiving rows (max 10) for the retry in R7.3.
- `chats/migrate-done`: for one chat, it sets `storage='board'`, `title=''`, and deletes its `chat_turns`, after the BFF verified the import.
- `boards/remove` batch: adds `DELETE FROM chat_turns WHERE chat_id IN (SELECT id FROM chats WHERE board_id=?)` and `DELETE FROM chats WHERE board_id=?` before deleting the device (R8.1).
- Every route keeps `AND user_id = actor.id`.

## BFF orchestration (`apps/web/src/app/api/chats/*`)

A server-only helper `boardCall(user, boardId, method, path, body)` in `bff.ts` calls `/v1/devices/{board}/proxy{path}` with the operator token and the user's session, the same way `resetBoard` does. It maps `DEVICE_OFFLINE`, 503 and timeouts to `BOARD_OFFLINE`.

| Browser call | BFF steps |
|---|---|
| `POST /api/chats` | Cloud Relay `create` gives an id, then board `POST /api/chats`. If the board fails, Cloud Relay `purge` the new row and return the error (R3.2). |
| `GET /api/chats` | Cloud Relay `list`. For `storage='board'` rows, group by board and call board `GET /api/chats?ids=` for each online board, in parallel with a 5 s timeout each. Merge in a `state` per row: `ok`, `offline` or `missing`. Then retry up to 10 `archiving` rows (R7.3). |
| `GET /api/chats/{id}` | Cloud Relay `get` (index). For `d1` rows, return as today. For `board` rows, call board `GET /api/chats/{id}` and pass `before` through. |
| `POST /api/chats/{id}/turns` | For `board` rows, board `turns`, then Cloud Relay `touch`. For `d1` rows, the legacy path. |
| `PATCH /api/chats/{id}` | `pinned` goes to the Cloud Relay. `title` goes to the board (for `d1` rows, the Cloud Relay). |
| `DELETE /api/chats/{id}` | Cloud Relay `delete` (archiving), board `archive`, and on 200 or 404, Cloud Relay `purge`. If offline, return 202 `{archiving:true}`. |
| `POST /api/chats/migrate` (owner) | For each `d1` row of the caller with an online board: Cloud Relay `get`, board `import`, then board `GET` to compare the turn count, then Cloud Relay `migrate-done`. Return counts and the skipped chats. |

Members migrate their own chats the same way. The Cloud Relay only ever acts for the session's user.

## Cockpit (`apps/web/src/features/desk`)

- `ChatSummary` gains `storage`, `state` (`ok`, `offline`, `missing`) and `board_name`. Move `ChatSummary` and the turn DTOs to `packages/shared`.
- `Sidebar.tsx`: offline and missing rows show the board name and the state, are disabled for opening, and keep pin and delete.
- `DeskShell.tsx`:
  - `ensureChat` no longer sends a title.
  - `saveTurns` is unchanged for the browser.
  - `selectChat` loads the first page and keeps `next_before`.
  - `Conversation` loads older pages at the top.
  - After the first turn, the list refreshes once after 12 s to pick up the model title.
- Removal dialog text (`removeBoard.ts`): add "Its chats are deleted."

## Factory reset (R8.2)

`kiro_factory_reset` in `app/kiro/kiro_login.py` deletes the resolved chat root after the Kiro sign-out succeeds, with `shutil.rmtree` and symlinks refused (the `_remove_identities` pattern). The reply adds `chats_removed: bool`.

## Migration runbook (R9)

1. Back up Cloud DB: export `kiro-desk` to `kiro-desk-<date>.sql` with the provider's database tool. Keep the file outside the repo.
2. Apply `0011` remotely.
3. Deploy the edge API and agent to the board, then the Cloud Relay, then the BFF and cockpit. Each step is backward compatible with the next one not deployed yet: the edge routes are new, and the Cloud Relay treats old rows as `d1`.
4. The owner runs "Move chats to boards" in the cockpit (a button in Account), and each member does the same for their own chats. Review the report.

## Testing

- `apps/api/tests/test_chat_store.py`:
  - create, append and page (limits, `CHAT_FULL`, events dropped over 32,000 characters)
  - idempotent create
  - per-user isolation (404)
  - bad ids (404 and 422)
  - missing or bad `X-KD-User` (401)
  - operator token required (401)
  - chat root inside the workspace (503) and a symlinked root (503)
  - archive moves the folder and never deletes anything, including with a second archive of the same id
  - partial last line skipped
  - import refuses an existing chat
  - factory reset removes the chat root (with `allow_in_tests`)
- `apps/api/tests/test_chat_titles.py`: Ollama mocked with `httpx.MockTransport` for a good title, noisy output cleaned, empty or too-long output (fallback), timeout and connection error (fallback, save still 201), and a user rename before the model answers (kept).
- `test_board_agent*.py`: `x-kd-user` is forwarded and other headers are still dropped.
- `apps/web`: `npx tsc --noEmit`. There is no web or Cloud Relay test runner (owned by `operator-cockpit-web` task 6 and `outbound-relay-and-agent` task 15), so the BFF and Cloud Relay flows are checked by hand on production after deploy (see `tasks.md`).

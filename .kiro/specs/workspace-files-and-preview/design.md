# Workspace files and app preview: design

## Routes (edge API, prefix `/api/edge`, operator token required)

| Route | Purpose |
|---|---|
| `GET /files?path=` | List a folder (`files.list_workspace_dir`) |
| `GET /file?path=` | Read a file, with `mtime_ns` and `binary` (`files.read_workspace_file`) |
| `PUT /fs/file` | Create or replace a text file (`file_admin.write_text_file`) |
| `POST /fs/mkdir` | Create a folder |
| `POST /fs/move` | Rename or move |
| `POST /fs/delete` | Delete a file or a small folder |
| `GET /fs/download?path=&offset=` | One base64 chunk |
| `POST /fs/upload/start` → `POST /fs/upload/{id}` → `POST /fs/upload/{id}/complete` / `DELETE /fs/upload/{id}` | Chunked upload |
| `GET /preview?port=&path=&width=&height=` | Screenshot of a loopback app |

Request bodies are Pydantic models with `extra="forbid"`.

## Path safety

`safe_target` resolves with `resolve_workspace_path` (traversal and sensitive names), compares the resolved path with the lexical one and walks each existing component for symlinks, then checks every name. `_check_writable` blocks the guard hooks and the audit trail. `_guard_tree` walks a folder before delete or move and stops at the first protected or sensitive entry, or when it passes 50 files or 20 MB.

## Writes

Text edits go to a temp file `.kd-upload-edit-*.part` in the same folder, fsync, chmod to the old mode, then `os.replace`. Uploads write `.kd-upload-<id>.part`, track the next expected offset in `UploadStore` (in memory, lock, 1-hour idle expiry, 8 active), and on `complete` verify size and SHA-256, re-check the target, then `os.replace`. A restart drops unfinished uploads; their part files stay hidden by R1.2.

## Preview

`PreviewService` starts one headless Chromium on first use (Playwright 1.65.1, `requirements-preview.txt`). Each capture opens a fresh context with service workers blocked, routes every request through `same_origin_only`, waits for `domcontentloaded` and for `#root`/`#app` to have children (6 s max), takes a JPEG and closes the context. Console templates (`%o %s`) are stripped from error text. One `asyncio.Lock` serialises captures; the whole capture is capped at 25 s.

## Cockpit

`FileExplorer` owns its state (current folder, open file, draft, uploads) and talks to `/api/desk/edge/*` with `X-KD-Board`. Uploads compute SHA-256 with WebCrypto and send chunks one at a time. `AppPreview` posts the port and path, shows the JPEG as a data URL and opens a `<dialog>` for the large view. `Inspector` scrolls its body to the section the sidebar asked for.

## Requirement coverage

| Requirements | Implemented in | Tests |
|---|---|---|
| R1.1, R1.2 | `files.resolve_workspace_path`, `_is_sensitive_parts` | `test_router_approvals_edge.py`, `test_file_admin.py::test_traversal_sensitive_protected_and_symlinks_are_refused` |
| R1.3, R1.4 | `file_admin.safe_target`, `_check_writable` | same test |
| R2.1, R2.2 | `files.list_workspace_dir`, `read_workspace_file` | `test_router_approvals_edge.py`, `test_file_admin.py::test_edit_roundtrip_with_conflict_check` |
| R2.3–R2.5 | `write_text_file` | `test_edit_roundtrip_with_conflict_check` |
| R2.6, R2.7 | `make_dir`, `move_path` | `test_mkdir_move_and_delete` |
| R2.8 | `FileExplorer.tsx` | none |
| R3.1–R3.4 | `delete_path`, `_guard_tree` | `test_mkdir_move_and_delete`, `test_large_protected_or_secret_holding_folders_cannot_be_deleted_or_moved` |
| R3.5 | `guardrails._BLOCKED_PATTERNS` (`bulk_delete`) | `test_chat_guardrails_block_bulk_deletes`, `test_single_file_delete_still_needs_approval_not_blocked` |
| R4.1–R4.6 | `UploadStore`, `read_chunk` | `test_chunked_upload_and_download_roundtrip`, `test_upload_rejects_wrong_offset_checksum_and_size` |
| R5.1–R5.5 | `preview.PreviewService`, `check_target` | `test_preview.py` (browser mocked) |
| R5.6, R7.1 | `AppPreview.tsx`, `Inspector.tsx`, `Sidebar.tsx` | none |
| R6.1–R6.3 | `bff.ts` allow-list and role checks | none (no web test runner) |
| R6.4 | not built | none |

# Workspace files and app preview: requirements

The owner manages the board's workspace files from the cockpit (browse, edit, create, rename, delete, upload, download) and sees an app running on the board through a screenshot taken by the board itself. Members keep read-only browsing. Large or protected folders can never be deleted, and the same rule blocks recursive deletes in chat.

Components: edge API `apps/api/app/edge/files.py` (browse, read), `app/edge/file_admin.py` (writes, uploads, downloads), `app/edge/preview.py` (app preview), `app/edge/routes.py`, `app/chat/guardrails.py` (`bulk_delete`), settings `KIRODESK_PREVIEW_PORTS` in `app/config.py`; BFF `apps/web/src/lib/bff.ts`; cockpit `apps/web/src/features/files/FileExplorer.tsx`, `AppPreview.tsx`, `features/desk/Inspector.tsx`, `Sidebar.tsx`. Tests: `apps/api/tests/test_file_admin.py`, `test_preview.py`, `test_router_approvals_edge.py`.

Related: `hybrid-router-and-approvals` (R7 read-only browsing, R3 guardrails), `operator-cockpit-web` (Details panel), `board-chat-storage` (R12, per-user workspaces).

## R1. Paths

- R1.1 THE SYSTEM SHALL resolve every path inside `KIRO_WORKSPACE_ROOT` and refuse absolute paths, traversal and NUL with 403 `INVALID_WORKSPACE_PATH`. [built, tested]
- R1.2 THE SYSTEM SHALL hide and refuse `.git`, `.venv`, `PrivateRules`, `.env`, `.env.*`, `secrets.env`, `.dev.vars`, `*.pem`, `*.key`, `*.p12`, `*.pfx` and `.kd-upload-*` staging files with 403 `SENSITIVE_PATH_BLOCKED`. [built, tested]
- R1.3 IF any part of a write path is a symlink, THEN THE SYSTEM SHALL refuse it with 403 `SYMLINK_BLOCKED`. [built, tested (skipped on Windows)]
- R1.4 THE SYSTEM SHALL keep `.kiro/hooks/guard.py`, `.kiro/hooks/audit.py`, `.kiro/hooks/security-guard.json` and `.kiro/audit/` read-only from the explorer (403 `PROTECTED_PATH`). [built, tested]

## R2. Browse and edit

- R2.1 WHEN a folder is listed, THE SYSTEM SHALL return its entries (name, path, type, size) folders first. [built, tested]
- R2.2 WHEN a file up to 131,072 bytes is opened, THE SYSTEM SHALL return its text, size, `mtime_ns` and a `binary` flag (binary if a NUL appears in the first 8 KB, with empty content). Larger files return 413 `WORKSPACE_FILE_TOO_LARGE`. [built, tested]
- R2.3 WHEN the owner saves a text file, THE SYSTEM SHALL write it atomically, keep its mode, and refuse it with 409 `FILE_CHANGED` if `mtime_ns` differs from `base_mtime_ns`. [built, tested]
- R2.4 THE SYSTEM SHALL refuse edits over 131,072 bytes of UTF-8 with 413. [built, tested]
- R2.5 WHEN a file is created with `create: true` and the name exists, THE SYSTEM SHALL return 409 `FILE_EXISTS`. [built, tested]
- R2.6 WHEN the owner creates a folder, THE SYSTEM SHALL create it (201) or return 409 if it exists and 404 if the parent is missing. [built, tested]
- R2.7 WHEN the owner renames or moves an entry, THE SYSTEM SHALL refuse an existing target (409) and moving a folder into itself (422). [built, tested]
- R2.8 THE cockpit SHALL warn before discarding unsaved edits and support Ctrl+S to save. [built]

## R3. Delete

- R3.1 WHEN the owner deletes a file, THE SYSTEM SHALL delete it for real (no backup). [built, tested]
- R3.2 IF a folder to delete or move is the workspace root, `.kiro` or `.kiro/hooks`, THEN THE SYSTEM SHALL refuse it with 403 `ACTION_BLOCKED` (`protected_folder`). [built, tested]
- R3.3 IF a folder holds more than 50 files or more than 20 MB, THEN THE SYSTEM SHALL refuse deleting or moving it with 403 `ACTION_BLOCKED` (`bulk_delete`). [built, tested]
- R3.4 IF a folder contains a sensitive or protected file (R1.2, R1.4), THEN THE SYSTEM SHALL refuse deleting or moving it with 403 `ACTION_BLOCKED` (`protected_files`). [built, tested]
- R3.5 THE chat guardrails SHALL block, without an approval option, recursive `rm` in any flag form, `find -delete`, `find -exec rm`, `git clean -d`, `shutil.rmtree`, `rimraf` and `Remove-Item -Recurse` (`bulk_delete`); a single-file `rm` still needs approval. [built, tested]

## R4. Upload and download

- R4.1 WHEN the owner uploads a file, THE SYSTEM SHALL accept it in base64 chunks of at most 131,072 bytes, in order, staged as a hidden `.kd-upload-<id>.part` next to the target. [built, tested]
- R4.2 THE SYSTEM SHALL accept uploads up to 100 MB (422 above), at most 8 at once (429), and drop an upload idle for 1 hour. [built, partly tested]
- R4.3 IF a chunk offset is wrong, THEN THE SYSTEM SHALL return 409 `UPLOAD_OFFSET_MISMATCH`; more data than declared returns 413; bad base64 returns 422. [built, tested]
- R4.4 WHEN an upload completes, THE SYSTEM SHALL check the size and the SHA-256 sent by the browser and only then replace the target; a mismatch returns 422 `UPLOAD_CHECKSUM_MISMATCH` and leaves the target unchanged. [built, tested]
- R4.5 IF the target exists and `overwrite` is false, THEN THE SYSTEM SHALL return 409 `FILE_EXISTS`; the cockpit asks before replacing. [built, tested]
- R4.6 WHEN a file is downloaded, THE SYSTEM SHALL return it in base64 chunks of 131,072 bytes with `eof`, and the cockpit SHALL join them into one file. [built, tested]

## R5. App preview

- R5.1 WHEN the owner asks for a preview of a port and path, THE board SHALL open `http://127.0.0.1:<port><path>` in its own headless Chromium and return one JPEG (quality 72) plus up to 10 console and page errors. [built, tested (mocked browser)]
- R5.2 IF the port is not in `KIRODESK_PREVIEW_PORTS` (default `5173`), THEN THE SYSTEM SHALL return 403 `PREVIEW_PORT_NOT_ALLOWED`. [built, tested]
- R5.3 THE board SHALL abort every request the page makes to another origin, so a preview cannot reach the internet, the edge API or another local service. [built]
- R5.4 IF nothing answers on the port, THEN THE SYSTEM SHALL return 502 `PREVIEW_UNREACHABLE`; a capture over 25 s returns 504 `PREVIEW_TIMEOUT`; without Playwright it returns 503 `PREVIEW_UNAVAILABLE`. [built, partly tested]
- R5.5 THE SYSTEM SHALL capture one preview at a time and reuse one browser process. [built]
- R5.6 THE cockpit SHALL show the screenshot, its console errors, an Expand view that fits the window, and Refresh. [built]

## R6. Access

- R6.1 THE BFF SHALL let only owners call `/api/edge/fs/*` and `/api/edge/preview` (403 `FORBIDDEN` for members), for every method including downloads. [built]
- R6.2 THE BFF SHALL list these paths with anchored patterns only. [built]
- R6.3 Members SHALL keep read-only browsing through `/api/edge/files` and `/api/edge/file`. [built]
- R6.4 WHEN per-user workspaces ship (`board-chat-storage` R12), THE SYSTEM SHALL scope these routes to the caller's workspace. [open]

## R7. Cockpit entry points

- R7.1 THE sidebar SHALL offer **App preview** and **Files**, each opening the Board tab scrolled to that section by scrolling only the panel body. [built]

## Open questions

- Q1. Should members get write access to their own workspace once R12 exists, or stay read-only?
- Q2. The preview runs on loopback only. Should projects be able to register their own preview port from `.kiro/settings`?
- Q3. Upload and download chunks (~175 KB base64) and screenshots cross the relay as single messages; this relies on the relay limits in `outbound-relay-and-agent`. Confirm a frame-size requirement there.

## Decisions

- Deletes are real, with no backup (owner, Dec 1).
- Uploads larger than one request are split into chunks by the browser (owner, Dec 1).
- Deleting a large folder must be blocked like `rm -r` in chat (owner, Dec 1).

# Workspace files and app preview: tasks

## Done

- [x] 1. Path safety for writes: `safe_target`, symlink refusal, protected hooks and audit (R1)
- [x] 2. Read with `mtime_ns` and `binary`; hide `.kd-upload-*` (R1.2, R2.1, R2.2)
- [x] 3. Edit, create, mkdir, rename/move with conflict and size checks (R2.3–R2.7)
- [x] 4. Delete with protected-folder, bulk and secret-holding guards (R3.1–R3.4)
- [x] 5. `bulk_delete` guardrail class in chat (R3.5)
- [x] 6. Chunked upload with offset and SHA-256 checks; chunked download (R4)
- [x] 7. App preview service, port allow-list, same-origin routing, error envelopes (R5.1–R5.5)
- [x] 8. Cockpit explorer, preview card and dialog, sidebar shortcuts (R2.8, R5.6, R7.1)
- [x] 9. BFF allow-list and owner-only checks (R6.1–R6.3)
- [x] 10. Tests: `test_file_admin.py`, `test_preview.py`

## Open

- [ ] 11. Scope files and preview to the caller's workspace once `board-chat-storage` R12 ships (R6.4; depends on that spec's tasks 27–28)
- [ ] 12. Test the upload limits (8 active → 429, idle expiry) and the preview failure codes 502/504/503 with a fake service (R4.2, R5.4)
- [ ] 13. Confirm relay frame limits for chunks and screenshots in `outbound-relay-and-agent` (Q3)
- [ ] 14. BFF tests for the owner-only checks: covered by the shared web test runner task (`operator-cockpit-web` task 6)

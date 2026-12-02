---
inclusion: fileMatch
fileMatchPattern: ["apps/api/**/*.py", "apps/cloud/src/**/*.ts", "apps/web/src/app/api/**/*.ts", "apps/web/src/lib/**/*.ts", "apps/board-agent/**/*.py", "apps/board-mcp/**/*.py"]
---

# Operator safety rules

These apply whenever backend, relay, BFF or board-agent code is touched.

## Request handling

- Order every request handler as authenticate, authorise, validate. Reject before parsing the body when auth fails.
- Check object ownership on every id taken from a request (chats, boards, sessions, approvals). Another user's id returns 404, not 403.
- Request models forbid extra fields (`extra="forbid"` / body allow-lists); never accept a role, user id or owner flag from a body.
- Every new browser-reachable edge route needs an anchored entry in `ALLOWED_UPSTREAM_PATTERNS` (`apps/web/src/lib/bff.ts`) and an explicit role decision there. Default to owner-only for anything that writes, opens a browser or changes the board's Kiro account.
- Cap every input: body size (262,144 bytes at the BFF and the edge), string lengths, list sizes, pagination limits.

## Files and paths

- Never trust a client-supplied project or path: resolve it against the allowed root and fail closed on traversal or symlinks.
- Workspace writes go through `app/edge/file_admin.py` (`safe_target`, `_check_writable`); do not add a second write path. The sensitive-name list in `app/edge/files.py` is shared by reads and writes.
- Write atomically (temp file in the same folder, then `os.replace`) and never leave partial files visible.

## Kiro and tools

- `write` and `shell` never go into trusted tool lists. Writes are allowed only inside operator-approved `write_paths`; secrets stay on the fixed deny list.
- A command blocked by `app/chat/guardrails.py` must never get an approval option. Keep it in line with `.kiro/hooks/guard.py` (rules may be stricter in guardrails, never looser).
- Child processes get the filtered environment from `build_child_env`; never pass operator tokens or cloud secrets to `kiro-cli`, Ollama or Playwright.

## Secrets, errors and outbound calls

- Never log cookies, tokens, passwords, authorization headers, chat content or file contents.
- When a security dependency fails or times out, deny and return a generic error in the standard envelope.
- Outbound calls go only to allow-listed hosts; block private and link-local ranges. Loopback is allowed only for the board's own services (Ollama, the preview port allow-list, `kiro-cli` login callbacks).

## Tests

- Every new route gets tests for: missing operator token (401), wrong role or other user's object (403/404), bad input (422), the happy path, and each documented refusal code.

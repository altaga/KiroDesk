---
inclusion: fileMatch
fileMatchPattern: ["apps/api/**/*.py", "apps/cloud/src/**/*.ts", "apps/web/src/app/api/**/*.ts", "apps/board-agent/**/*.py"]
---

# Operator safety rules

These apply whenever backend, relay, BFF or board-agent code is touched.

- Order every request handler as authenticate, authorise, validate. Reject before parsing the body when auth fails.
- Check object ownership on every id taken from a request (chats, boards, sessions, approvals). Another user's id returns 404, not 403.
- Never trust a client-supplied project or path: resolve it against the allowed root and fail closed on traversal or symlinks.
- `write` and `shell` never go into trusted tool lists. Writes are allowed only inside operator-approved `write_paths`; secrets stay on the fixed deny list.
- Never log cookies, tokens, passwords or authorization headers.
- When a security dependency fails or times out, deny and return a generic error.
- Outbound calls go only to allow-listed hosts; block private and link-local ranges.

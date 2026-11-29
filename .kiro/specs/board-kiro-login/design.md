# Board Kiro sign-in: design

## Flow

```mermaid
sequenceDiagram
  actor Owner
  participant UI as Cockpit (add-board dialog)
  participant BFF as BFF /api/desk/*
  participant Relay as Worker + relay
  participant API as Edge API
  participant CLI as kiro-cli (board)
  Owner->>UI: Add board, pair, board comes online
  UI->>BFF: GET kiro/auth
  BFF->>Relay: proxy (owner session)
  Relay->>API: GET /api/kiro/auth
  API->>CLI: kiro-cli whoami -f json
  API-->>UI: {signed_in, email, method, login: idle}
  Owner->>UI: Connect Kiro (Builder ID or IAM Identity Center)
  UI->>API: POST /api/kiro/auth/login
  API->>CLI: kiro-cli login --use-device-flow [--license ...]
  API-->>UI: {login: pending, verification_url, user_code, expires_in}
  Owner->>Owner: Opens link in browser, enters code, approves
  loop every 3 s
    UI->>API: GET /api/kiro/auth
  end
  CLI-->>API: exit 0
  API-->>UI: {signed_in: true, email, login: succeeded}
```

## Edge API (`apps/api/app/kiro/kiro_login.py`)

- `KiroLoginManager`, one per process: holds at most one running `login` subprocess and its state (`idle`, `pending`, `succeeded`, `failed`, `expired`), the parsed link and code, and the deadline.
- Starts the process with `build_child_env(None)` (no `KIRO_API_KEY`) and argv built without a shell. It reads stdout until it finds an `https://` link and a code (`[A-Z0-9]{4}-[A-Z0-9]{4}`), or times out at 20 s and fails closed.
- A background task waits for the process: exit 0 → `succeeded`; non-zero → `failed`; 10 minutes → kill and `expired`.
- Status combines that state with `kiro-cli whoami -f json` (timeout 5 s), reduced to `signed_in`, `email` and `method`.
- Routes (under the existing operator auth):
  - `GET /api/kiro/auth`
  - `POST /api/kiro/auth/login` `{method: "builder_id" | "identity_center", start_url?, region?}` (start URL must be `https://`, region must match `^[a-z]{2}-[a-z]+-\d$`)
  - `POST /api/kiro/auth/logout`

## BFF (`apps/web/src/lib/bff.ts`)

- Allow `/api/kiro/auth`, `/api/kiro/auth/login`, `/api/kiro/auth/logout`.
- Non-GET calls to these are owner-only. For members, the GET response is reduced to `{signed_in}`.

## Cockpit

- `BoardsPanel` add-board dialog becomes three steps: **Name** → **Pair** (code and command; polls the board list until the board is online) → **Connect Kiro** (status, method choice, link and code, polling, result). "Skip for now" closes it.
- Board details get a "Kiro account" row with the same component, for later changes.
- Runs refused for a missing session (`KIRO_AUTH_MISSING`) point owners to "Connect Kiro".

## Not in scope

Google or GitHub sign-in from the cockpit, and a shared workspace API key (option A of the earlier discussion).

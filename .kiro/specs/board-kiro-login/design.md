# Board Kiro sign-in: design

## Flow

```mermaid
sequenceDiagram
  actor Owner
  participant UI as Cockpit (KiroConnect)
  participant BFF as BFF /api/desk/*
  participant Relay as Cloud Relay
  participant API as Edge API (kiro_login.py)
  participant CLI as kiro-cli (board)
  Owner->>UI: Wizard reaches Connect Kiro, or opens board Details
  UI->>BFF: GET kiro/auth
  BFF->>Relay: proxy (owner session only)
  Relay->>API: GET /api/kiro/auth
  API->>CLI: kiro-cli whoami -f json
  API-->>UI: account + login snapshot
  alt signed in
    UI->>API: GET /api/kiro/auth/usage
    API->>CLI: kiro-cli chat --no-interactive /usage (empty temp dir)
    API-->>UI: plan, credits left, reset date
  else not signed in, or "Use another account"
    Owner->>UI: choose Sign in with Kiro, Organization or AWS Builder ID
    UI->>API: POST /api/kiro/auth/login {method, start_url?, region?, replace}
    API->>CLI: kiro-cli login --use-device-flow ... (social: login --social <provider>, see Social flow)
    API-->>UI: {state: pending, code, verification_url, expires_in}
    Owner->>Owner: open link, check code, approve
    loop every 3 s
      UI->>API: GET /api/kiro/auth
    end
    CLI-->>API: exit 0
    API-->>UI: state succeeded, account; UI reloads usage (refresh)
  end
```

## Edge API: `apps/api/app/kiro/kiro_login.py`

All routes are mounted at `/api/kiro/auth` behind `require_operator`.

| Route | Behaviour |
|---|---|
| `GET ""` | `{account: whoami(), login: manager.snapshot()}` |
| `POST /login` | Validates `KiroLoginRequest` (`extra="forbid"`, `start_url` and `region` patterns). Org method needs both fields. Calls `KiroLoginManager.start`. |
| `POST /login/cancel` | `manager.cancel()`: marks `cancelled` if pending, kills the process, removes the social temporary folder. |
| `POST /login/callback` | Body `KiroCallbackRequest` (`{url}`, `extra="forbid"`, 1 to 4096 characters). `manager.complete_callback`. See Social flow. |
| `POST /logout` | Cancel, `kiro-cli logout`, clear usage cache, return `whoami()`. |
| `GET /usage?refresh=` | `KiroUsageReader.read()`. |
| `POST /factory-reset` | Body `{"confirm": "RESET"}`. See below. |

### `whoami`
Runs `kiro-cli whoami -f json` (8 s timeout) and reads the first output line that is a JSON object after stripping ANSI codes (`_first_json_object`). Result: `signed_in`, `email` (max 254), `provider`, `account_type`, and `start_url` / `region` only when they match `START_URL_PATTERN` / `REGION_PATTERN`. No JSON object or no email means signed out.

### `KiroLoginManager`
- One instance per process (`get_login_manager`), one `asyncio.Lock`, at most one running login.
- `start`: refuses under pytest (`KIRO_TEST_LOCK`); returns the current snapshot if a login is pending; runs `whoami`; if signed in then `409 KIRO_ALREADY_SIGNED_IN` unless `replace`, in which case it runs `logout`. Builds argv without a shell: `--license free` for Builder ID, `--license pro --identity-provider <url> --region <r>` for Identity Center. Child env is `build_child_env(None)`.
- Reads stdout in 4 KiB chunks (the spinner never ends a line), keeps the last 16 KiB, ANSI-stripped, until `Code:` and `Open this URL:` both match, or 20 s pass. No match: kill, `failed`, `502 KIRO_LOGIN_UNAVAILABLE`.
- `_watch` task: exit 0 `succeeded` (and clears the usage cache), non-zero `failed`, 10 min `expired` (kill). States: `idle`, `pending`, `succeeded`, `failed`, `expired`, `cancelled`.
- `snapshot()` returns `code`, `verification_url` and `expires_in` only while `pending`.

### Social flow (Google and GitHub)
`LoginMethod` is `builder_id | identity_center | google | github`; `SOCIAL_METHODS` holds the last two. `_start_social` creates a `kd-social-*` folder (`0700`) holding an `open` script (writes `$1` to `url.txt`) and an `xdg-open` symlink to it, prepends the folder to `PATH`, sets `BROWSER`, and runs `kiro-cli login --social <provider>` with stdin closed and `build_child_env(None)`. It polls for `url.txt` until `START_TIMEOUT_SECONDS` (20 s), then `parse_signin_url` checks the host (`kiro.dev` or a subdomain, `https`) and takes the port from `redirect_uri` (loopback host, explicit port). The snapshot then carries `verification_url`, `callback_port` and `kind = social`.

`complete_callback(pasted)` needs a pending social login (else `409 KIRO_LOGIN_NOT_PENDING`), runs `callback_target` (else `422 INVALID_CALLBACK`, `field = url`), then makes one `GET` to `http://127.0.0.1:<port><path>?<query>` with `httpx` (10 s, no redirects, `trust_env=False`; failure is `502 KIRO_CALLBACK_FAILED`). It polls up to 30 times at 0.5 s for the state to leave `pending` and returns the snapshot. `_drop_social_dir` removes the folder when the login stops being pending or is cancelled. The whole flow reuses the 10 minute `_watch` task.

### `KiroUsageReader`
- `_fetch`: `whoami` first (signed out returns `signed_out` without running `chat`), then `kiro-cli chat --no-interactive /usage` from a temporary directory (30 s timeout) so no workspace agents, hooks or MCP servers load. `parse_usage` reads `Credits (X of Y covered in plan)` and `resets on DATE | PLAN`; `limit <= 0` or `used < 0` is rejected.
- Cache: 120 s for a good value; 30 min after `unreadable` or `unavailable`. `refresh=true` bypasses the cache only for a good value. `signed_out` is not cached. `clear()` runs on logout, successful sign-in and factory reset.
- Refuses under pytest unless `allow_in_tests`.

### Factory reset
`manager.cancel()`, `kiro-cli logout`, `whoami` again. Still signed in: `502 KIRO_RESET_FAILED`, nothing deleted. Missing binary counts as signed out. Then `_remove_identities()` deletes `~/.kiro/identities` (a symlink is unlinked, not followed), clears the usage cache and returns `kiro_signed_out`, `identities_removed`, `api_key_configured`. It cannot remove `KIRO_API_KEY`. Refused under pytest unless `allow_in_tests`.

## BFF: `apps/web/src/lib/bff.ts`
- Allow-list entries: `/api/kiro/auth`, `/login`, `/login/cancel`, `/login/callback`, `/logout`, `/usage`. `factory-reset` is not listed.
- For a non-owner, a path starting with `/api/kiro/auth` passes only as `GET` on `/api/kiro/auth` or `/usage`, `POST` on `/login/cancel` or `/login/callback`, or `POST /login` whose cloned JSON body parses and has no `replace: true`. Everything else returns `403 FORBIDDEN`. Owners pass every listed path.
- `resetBoard(boardId, sessionToken)` calls `factory-reset` through the relay with the operator token and the caller's session, with a 15 s timeout; used by `app/api/boards/[id]/route.ts` when an owner removes a board.

## Cockpit
- `features/boards/KiroConnect.tsx`: one component, `variant = "wizard" | "panel"`. States: checking, unreachable (retry or skip), connected (account kind, plan line, free-plan warning, "Use another account", "Continue" or "Refresh credits"), sign-in form (Organization first, Builder ID second, none selected), pending (code boxes, countdown, open link, copy, cancel). Polls status every 3 s while pending. Reloads the plan with `refresh=true` after success and calls `onChanged`.
- `KiroConnect.tsx` social path: the main button starts `method = google` (`KIRO_PAGE`), because the link is Kiro's general sign-in page. While pending with `kind = social` it shows the steps, the link, a paste field (`finishSocial` posts `{url}` to `kiro/auth/login/callback`) and "Cancel sign-in".
- `features/boards/KiroSignInBanner.tsx`: mounted in `DeskShell.tsx` when a board is selected and online. Calls `kiro/auth`, shows the banner only when `signed_in` is false, and opens `KiroConnect` (panel) in a `<dialog>`; re-checks on close and after a change.
- `features/boards/BoardWizard.tsx`: steps Discover, Name, Pair ID (USB) or Name, Pair (manual), then Connect Kiro, then Ready. Moves to Connect Kiro 1.2 s after the board is online. The Ready step lists the Kiro account or "Not connected".
- `features/desk/Inspector.tsx`: "Kiro plan" card in the Usage tab (`KiroPlanCard`, with reason texts and `manage_url`) and a "Kiro account" card in the board Details tab (owners only) that embeds `KiroConnect`.
- `features/desk/DeskShell.tsx`: loads the balance for owners only and shows "credits left" in the top bar.

## Requirement coverage

| Requirement | Component / file |
|---|---|
| R1.1, R1.3 | `BoardWizard.tsx` step flow |
| R1.2, R3.4 | `KiroConnect.tsx` connected view and replace form |
| R1.4 | `app/kiro/runner.py` (`KIRO_AUTH_MISSING`) |
| R1.5 | Open: run error handling in the cockpit (`DeskShell.tsx` / `Conversation.tsx`); no test |
| R1.6 | `KiroSignInBanner.tsx`, `DeskShell.tsx`; no test |
| R2.1 to R2.6 | `kiro_login.py` `KiroLoginManager`, `KiroLoginRequest`, `kiro_auth_login`, `kiro_auth_cancel`; `test_kiro_login.py` |
| R2.11, R2.12, R2.18 | `KiroLoginManager._start_social`, `parse_signin_url`, `_drop_social_dir`; `test_kiro_social_login.py` covers `parse_signin_url` only |
| R2.13 to R2.17 | `KiroLoginManager.complete_callback`, `callback_target`, `kiro_auth_callback`; `test_kiro_social_login.py` (`callback_target`, 401 and 409 on the route) |
| R2.19 | `KiroConnect.tsx` (`finishSocial`); no test |
| R2.7, R2.8 | `KiroConnect.tsx` polling effect and pending view |
| R2.9, R2.10 | `KiroConnect.tsx` form, `START_URL_RE`, `REGION_RE`, `ORG_STORE` |
| R3.1, R3.2 | `kiro_login.py` `whoami`, `_first_json_object`, `kiro_auth_status` |
| R3.3 | `KiroLoginManager.start` |
| R3.5 | `kiro_auth_logout` |
| R3.6, R3.7 | Open: `KiroConnect.tsx` (no logout control today) |
| R4.1 to R4.5 | `kiro_login.py` `KiroUsageReader`, `parse_usage`, `kiro_auth_usage` |
| R4.6 | `KiroConnect.tsx` plan line and `freePlan` warning |
| R4.7 | `Inspector.tsx` `KiroPlanCard`, `DeskShell.tsx` top bar |
| R4.8 | Open: `parse_usage` fixtures per kiro-cli version |
| R5.1 to R5.5 | `kiro_login.py` `kiro_factory_reset`, `_remove_identities` |
| R5.6 | `bff.ts` allow-list and `resetBoard`, `app/api/boards/[id]/route.ts` |
| R6.1 | `require_operator` dependency on the router |
| R6.2, R6.3 | `bff.ts` allow-list and member rules in `proxyToEdgeApi`; no test |
| R6.4, R6.5 | `kiro_login.py` `_run`, `build_child_env(None)`, response shaping |
| R6.6 | `KiroLoginManager.start` fail-closed branch, `parse_usage` |
| R6.7 | `is_test_environment()` checks in `kiro_login.py` |
| R7.1 | `KiroConnect.tsx`; `kiro_login.py` social sign-in |
| R7.2 | Open: `docs/EDGE_SETUP.md` |

## Test coverage today

- `apps/api/tests/test_kiro_login.py`: device flow, Identity Center argv, replace, one at a time, failure and expiry, unparseable output, test lock, route auth and validation, `whoami` organization and odd values, Identity Center output with profile lines, `_first_json_object`, factory reset (success, auth and confirmation, still signed in, symlink).
- `apps/api/tests/test_kiro_usage.py`: parser (real output, colour codes, thousands, overuse, rejects), cache and refresh, back-off on unreadable output, signed-out, test lock, route auth.
- `apps/api/tests/test_kiro_social_login.py`: `parse_signin_url`, `callback_target` (accepted and refused addresses), callback route (401, 409 `KIRO_LOGIN_NOT_PENDING`), `facebook` refused with 422.
- Not covered: logout route, usage cache clearing, `unavailable` back-off, cancel route, social start with a fake kiro-cli, callback replay, `INVALID_CALLBACK` through the route, BFF member rules, any cockpit behaviour.

## Not in scope

A shared workspace API key.

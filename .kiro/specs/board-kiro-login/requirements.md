# Board Kiro sign-in: requirements

Each board runs `kiro-cli` with its own Kiro session, and every KiroDesk user who can use that board spends that session's credits. This feature lets an owner sign a board in to Kiro from the cockpit (during onboarding and later), see which account and plan the board uses, and sign the board out. Kiro tokens stay in kiro-cli's own store on the board.

Status tags: **[built]** verified in code and, where noted, in tests. **[open]** not built yet; tracked in `tasks.md`.

Components: edge API `apps/api/app/kiro/kiro_login.py`; BFF `apps/web/src/lib/bff.ts`; cockpit `apps/web/src/features/boards/KiroConnect.tsx`, `KiroSignInBanner.tsx`, `BoardWizard.tsx`, `features/desk/Inspector.tsx`, `DeskShell.tsx`. Tests: `apps/api/tests/test_kiro_login.py`, `test_kiro_usage.py`, `test_kiro_social_login.py`.

Edge routes (all under `/api/kiro/auth`, operator-token protected): `GET ""`, `POST /login`, `POST /login/cancel`, `POST /login/callback`, `POST /logout`, `GET /usage`, `POST /factory-reset`.

Related: `operator-cockpit-web` (top bar, role checks), `board-lifecycle` (wizard, board removal).

## R1. Onboarding includes Kiro

- R1.1 WHEN a board comes online in the add-board wizard, THE SYSTEM SHALL continue to the "Connect Kiro" step before the "Ready" step. [built]
- R1.2 WHEN the board already has a Kiro session, THE SYSTEM SHALL show the account email, account kind, plan and credits left, and offer "Use another account" and "Continue". [built]
- R1.3 WHEN the owner chooses "Skip for now", or the board does not answer the status call, THE SYSTEM SHALL move to "Ready" and list Kiro as not connected. [built]
- R1.4 IF a run needs Kiro AND the board has neither `KIRO_API_KEY` nor a kiro-cli session, THEN THE SYSTEM SHALL refuse the run with `401 KIRO_AUTH_MISSING` before any process starts. [built, `runner.py`]
- R1.5 IF a run is refused with `KIRO_AUTH_MISSING`, THEN THE SYSTEM SHALL show the signed-in user (owner or member, because members may connect a board that has no account, R6.2) a "Connect Kiro" action that opens the sign-in card. [open]
- R1.6 WHILE the selected board is online AND `GET /api/kiro/auth` reports `signed_in = false`, THE SYSTEM SHALL show a banner above the chat, "Kiro is not signed in on <board>", with a "Sign in to Kiro" button that opens the sign-in card in a dialog. THE SYSTEM SHALL hide the banner when the board reports an account, while the status is unknown or the call fails, and re-check it when the dialog closes. It SHALL be shown to owners and members. [built, `KiroSignInBanner.tsx`; no web test runner]

## R2. Sign-in from the cockpit (device flow and social)

- R2.1 WHEN an owner starts a sign-in with `method = builder_id`, THE SYSTEM SHALL run `kiro-cli login --use-device-flow --license free`. [built, tested]
- R2.2 WHEN an owner starts a sign-in with `method = identity_center`, THE SYSTEM SHALL run `kiro-cli login --use-device-flow --license pro --identity-provider <start_url> --region <region>`. IF `start_url` or `region` is missing, THEN THE SYSTEM SHALL return `422 VALIDATION_ERROR` naming the field and start no process. [built, tested]
- R2.3 IF the request has an unknown field, a method other than `builder_id`, `identity_center`, `google` or `github`, a `start_url` that is not an `https://` URL of the allowed pattern, or a `region` outside the allowed pattern, THEN THE SYSTEM SHALL return `422` and start no process. [built, tested]
- R2.4 WHEN the login process prints a code and a verification URL within 20 seconds, THE SYSTEM SHALL return `state = pending` with only the code, the URL and the seconds left. IF it does not, THEN THE SYSTEM SHALL kill the process, set `state = failed` and return `502 KIRO_LOGIN_UNAVAILABLE` (retryable). [built, tested]
- R2.5 WHILE a sign-in is pending, THE SYSTEM SHALL answer a new start request with the current snapshot and start no second process. [built, tested]
- R2.6 WHEN the login process exits 0, THE SYSTEM SHALL set `succeeded`; WHEN it exits non-zero, `failed`; WHEN 10 minutes pass, kill it and set `expired`; WHEN an owner cancels, kill it and set `cancelled`. THE SYSTEM SHALL return the code and URL only while the state is `pending`. [built, tested except cancel through HTTP]
- R2.7 WHILE a sign-in is pending, THE SYSTEM SHALL poll `GET /api/kiro/auth` every 3 seconds in the cockpit until the state is no longer `pending`, then show the result or the error. [built]
- R2.8 WHILE a sign-in is pending, THE SYSTEM SHALL show the code, a countdown, a copy button, a cancel button and an "Open sign-in page" link that is rendered only when the URL starts with `https://`. [built]
- R2.9 WHEN the sign-in view opens, THE SYSTEM SHALL offer one "Sign in with Kiro" button and a secondary "Use AWS Builder ID or an organization" control. The secondary form SHALL list "Organization" first and "AWS Builder ID" second with neither selected, and keep its submit button disabled until a method is chosen and, for Organization, the start URL and region match the same patterns as the API. [built]
- R2.10 WHEN an owner starts an Organization sign-in, THE SYSTEM SHALL store the start URL and region (not secrets) in `localStorage` and prefill them next time. [built]
- R2.11 WHEN a sign-in starts with `method = google` or `github`, THE SYSTEM SHALL run `kiro-cli login --social <provider>` without a shell, with stdin closed, with `build_child_env(None)`, and with `BROWSER` and an `xdg-open` link pointing at a private script in a new `kd-social-*` temporary folder (mode `0700`) that only writes the link it receives to a file. THE SYSTEM SHALL open no browser on the board. [built]
- R2.12 WHEN the link file appears within 20 seconds, THE SYSTEM SHALL accept it only if it is `https` on `kiro.dev` or a subdomain and its `redirect_uri` is `http` on `localhost` or `127.0.0.1` with an explicit port. THE SYSTEM SHALL then return `state = pending` with `verification_url` and `callback_port` (the port is returned only while a social sign-in is pending). IF the link is missing or fails the check, THEN THE SYSTEM SHALL kill the process, set `failed` and return `502 KIRO_LOGIN_UNAVAILABLE` (retryable). [built, tested: `parse_signin_url` in `test_kiro_social_login.py`]
- R2.13 WHEN `POST /api/kiro/auth/login/callback` receives `{url}` (unknown fields refused, 1 to 4096 characters) AND a social sign-in is pending, THE SYSTEM SHALL accept the address only if it is `http` on `localhost` or `127.0.0.1` with the captured port, has a query, has no user name or password and no character below code 33, then request `http://127.0.0.1:<port><path>?<query>` once from the board with no redirects, no proxy from the environment and a 10 second timeout. [built, tested: `callback_target`]
- R2.14 IF no social sign-in is pending, THEN THE SYSTEM SHALL answer `/login/callback` with `409 KIRO_LOGIN_NOT_PENDING` and make no request. [built, tested]
- R2.15 IF the pasted address fails the R2.13 check, THEN THE SYSTEM SHALL answer `422 INVALID_CALLBACK` with `field = url` and make no request. [built, tested at the `callback_target` level]
- R2.16 IF the request to the board's listener fails, THEN THE SYSTEM SHALL answer `502 KIRO_CALLBACK_FAILED` (retryable). [built]
- R2.17 WHEN the callback was replayed, THE SYSTEM SHALL wait up to 15 seconds for the sign-in to leave `pending` and return the current snapshot. [built]
- R2.18 WHEN a social sign-in ends (success, failure, expiry or cancel), THE SYSTEM SHALL delete its temporary folder. [built]
- R2.19 WHILE a social sign-in is pending, THE SYSTEM SHALL show Kiro's sign-in link, the steps (choose Google or GitHub on Kiro's page, expect a `localhost` page that does not load, copy the address bar), a paste field, "Finish sign-in" (posts `{url}` to `login/callback`) and "Cancel sign-in". The main "Sign in with Kiro" button SHALL start `method = google`, because Kiro's page offers the provider choice. [built]

## R3. Account status, replacing and signing out

- R3.1 WHEN `GET /api/kiro/auth` is called, THE SYSTEM SHALL return `account` (`signed_in`, `email`, `provider`, `account_type`, `start_url`, `region`) and the `login` snapshot. [built, tested]
- R3.2 WHEN reading `kiro-cli whoami -f json`, THE SYSTEM SHALL use the first output line that is a JSON object, because IAM Identity Center prints JSON first and "Profile:" lines after it. IF no such line exists or it has no email, THEN THE SYSTEM SHALL report `signed_in = false`. THE SYSTEM SHALL return `start_url` and `region` only when they match the allowed patterns. [built, tested]
- R3.3 IF the board is signed in AND the start request has `replace = false`, THEN THE SYSTEM SHALL return `409 KIRO_ALREADY_SIGNED_IN`. WHEN `replace = true`, THE SYSTEM SHALL run `kiro-cli logout` first and then start the sign-in. [built, tested]
- R3.4 WHEN an owner chooses "Use another account", THE SYSTEM SHALL show the sign-in form and send `replace = true`; "Keep current account" SHALL return to the connected view without a request. [built]
- R3.5 WHEN `POST /api/kiro/auth/logout` is called, THE SYSTEM SHALL cancel any pending sign-in, run `kiro-cli logout`, clear the usage cache and return the fresh account state. [built; no route-level test]
- R3.6 WHEN an owner is about to replace a stored account, THE SYSTEM SHALL show which sign-in method that account used and require confirmation. [open]
- R3.7 WHEN an owner chooses to sign a board out of Kiro, THE SYSTEM SHALL ask for confirmation and then call `POST /api/kiro/auth/logout`. [open: no cockpit control calls the route]

## R4. Plan and credits

- R4.1 WHEN `GET /api/kiro/auth/usage` is called on a signed-in board, THE SYSTEM SHALL run `kiro-cli chat --no-interactive /usage` from an empty temporary directory and return `available`, `plan`, `resets_on`, `used`, `limit`, `remaining`, `manage_url` and `checked_at`. [built, tested]
- R4.2 IF the board is signed out, THEN THE SYSTEM SHALL return `available = false, reason = signed_out` and SHALL NOT run `chat`. [built, tested]
- R4.3 THE SYSTEM SHALL serve a good value from a 120 second cache. WHEN `refresh=true` is passed, THE SYSTEM SHALL re-read only if the cached value is good. [built, tested]
- R4.4 IF the output cannot be parsed (`unreadable`) or the command fails or times out after 30 seconds (`unavailable`), THEN THE SYSTEM SHALL return `available = false` with that reason and SHALL NOT run `chat` again for 30 minutes, including on `refresh=true`, because an unknown slash command could reach the model and spend credits. [built; `unreadable` tested, `unavailable` untested]
- R4.5 WHEN the board signs in successfully, signs out or is factory-reset, THE SYSTEM SHALL clear the usage cache. [built; not tested]
- R4.6 WHEN a sign-in succeeds, THE SYSTEM SHALL show the account kind (Organization with its host, or AWS Builder ID), the plan and the credits left. IF the plan name contains "free", THEN THE SYSTEM SHALL warn that an organization Pro plan is a different account. [built]
- R4.7 WHEN an owner has a board selected, THE SYSTEM SHALL show "credits left" in the top bar and a "Kiro plan" card in the Usage tab with "Change Kiro account" (or "Connect Kiro" when signed out), the reason text when no balance is available, and a link to `manage_url`. [built]
- R4.8 WHEN kiro-cli exposes a structured usage source, THE SYSTEM SHALL prefer it over parsing the `/usage` text; until then THE SYSTEM SHALL keep one parser fixture per supported kiro-cli version. [open]

## R5. Factory reset (board removal)

- R5.1 IF `POST /api/kiro/auth/factory-reset` does not carry exactly `{"confirm": "RESET"}`, THEN THE SYSTEM SHALL return `422` and delete nothing. [built, tested]
- R5.2 WHEN a valid reset arrives, THE SYSTEM SHALL cancel any sign-in, run `kiro-cli logout` and re-check `whoami`. IF the board is still signed in, THEN THE SYSTEM SHALL return `502 KIRO_RESET_FAILED` (retryable) and delete nothing. [built, tested]
- R5.3 WHEN the sign-out is confirmed, THE SYSTEM SHALL delete `~/.kiro/identities`. IF that path is a symlink, THEN THE SYSTEM SHALL remove only the link. [built, tested]
- R5.4 THE SYSTEM SHALL return `kiro_signed_out`, `identities_removed` and `api_key_configured`, and SHALL NOT remove `KIRO_API_KEY`. [built, tested]
- R5.5 IF `kiro-cli` is not installed, THEN THE SYSTEM SHALL treat the board as signed out and continue the reset. [built; untested]
- R5.6 THE SYSTEM SHALL NOT expose `factory-reset` through the generic BFF proxy; only the board-removal route (`resetBoard` in `bff.ts`) calls it, with the caller's session. [built]

## R6. Safety

- R6.1 IF a request to any `/api/kiro/auth*` route lacks a valid operator token, THEN THE SYSTEM SHALL return `401` before parsing the body. [built, tested for status, usage and factory-reset]
- R6.2 WHEN a non-owner calls a `/api/kiro/auth*` path through the BFF, THE SYSTEM SHALL allow only `GET /api/kiro/auth`, `GET /api/kiro/auth/usage`, `POST /api/kiro/auth/login/cancel`, `POST /api/kiro/auth/login/callback`, and `POST /api/kiro/auth/login` when its JSON body parses and does not have `replace: true`. THE SYSTEM SHALL answer every other method and path (`/logout`, `/factory-reset`, a login with `replace: true` or an unparseable body) with `403 FORBIDDEN`. The edge API refuses a sign-in over an existing account without `replace` (R3.3), so a member can connect a board only when it has no account. [built; no automated test]
- R6.3 THE SYSTEM SHALL list exactly `/api/kiro/auth`, `/login`, `/login/cancel`, `/login/callback`, `/logout` and `/usage` in the BFF allow-list and no other `/api/kiro/auth*` path. [built]
- R6.4 THE SYSTEM SHALL return from kiro-cli only the code, URL, email, provider, account type, organization start URL, region and plan figures, and SHALL NOT return or log tokens or raw output. [built]
- R6.5 THE SYSTEM SHALL start kiro-cli without a shell and with `build_child_env(None)`, so `KIRO_API_KEY` and unrelated secrets are not passed. [built]
- R6.6 IF output parsing fails or a timeout occurs, THEN THE SYSTEM SHALL fail closed: no code or URL is invented, and the state becomes `failed` or the balance `available = false`. [built, tested]
- R6.7 WHILE running under `pytest`, THE SYSTEM SHALL refuse sign-in, usage reads and factory reset with `403 KIRO_TEST_LOCK` unless a test sets `allow_in_tests`; tests use a fake kiro-cli. [built, tested]
- R6.8 WHEN a member or owner opens the Add board flow, THE SYSTEM SHALL start the wizard only for owners (existing board-ownership rules apply). [out of scope here; see `security-hardening` R4]

## R7. Known limits

- R7.1 WHEN a user presses "Sign in with Kiro", THE SYSTEM SHALL use the social flow of R2.11 to R2.19: open the returned `kiro.dev` page in a new tab and ask the user to paste back the `localhost` address the browser ends on. Google and GitHub need no SSH access to the board. AWS Builder ID and Organization use the device flow. [built]
- R7.2 THE SYSTEM SHALL document whether `kiro-cli logout` revokes the session at AWS or only deletes the local copy, and how an administrator revokes a board's access in IAM Identity Center. [open]

## Findings from the board (kiro-cli 3.5.0)

- `kiro-cli login --use-device-flow` asks nothing. It prints `Code: XXXX-XXXX` and `Open this URL: https://...`, then shows a "Logging in..." spinner (rewritten with `\r`, never ended) until the code is approved or expires.
- `kiro-cli login` refuses while a session exists, so replacing an account is logout followed by login.
- `--social google --use-device-flow` ignores `--social` and starts the AWS device flow.
- `--license free` is Builder ID; `--license pro` is IAM Identity Center and takes `--identity-provider` and `--region`.
- `kiro-cli whoami -f json` prints one JSON line for Builder ID. For IAM Identity Center it prints the JSON first, then plain "Profile:" lines. Reading the last line made a successful sign-in look failed; the first JSON line is the account.
- `kiro-cli chat --no-interactive /usage` prints `Estimated Usage | resets on YYYY-MM-DD | <PLAN>` and `Credits (X of Y covered in plan), N%`.

## Open questions

- Q1. Does `kiro-cli logout` revoke the session at AWS? (R7.2)
- Q2. Members now read `GET /api/kiro/auth` (the account email and plan included) and `/usage`. Should they see only a connected / not connected flag without the email? (R6.2, task 23)
- Q3. Should members be allowed to connect a board that has no account at all, or should the banner (R1.6) tell them to ask an owner? Code allows connecting today.
- Q4. On kiro-cli 3.8.1, `login --social google` and `login` with no arguments produce the same kind of `app.kiro.dev/signin` link, so the provider is chosen on Kiro's page. Choosing Builder ID or Organization on that page from a remote board is not verified (R7.1).

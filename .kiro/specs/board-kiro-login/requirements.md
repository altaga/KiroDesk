# Board Kiro sign-in: requirements

Each board runs `kiro-cli` with its own Kiro session, and every KiroDesk user who can use that board spends that session's credits. This feature lets an owner sign a board in to Kiro from the cockpit (during onboarding and later), see which account and plan the board uses, and sign the board out. Kiro tokens stay in kiro-cli's own store on the board.

Status tags: **[built]** verified in code and, where noted, in tests. **[open]** not built yet; tracked in `tasks.md`.

Edge routes (all under `/api/kiro/auth`, operator-token protected): `GET ""`, `POST /login`, `POST /login/cancel`, `POST /logout`, `GET /usage`, `POST /factory-reset`.

## R1. Onboarding includes Kiro

- R1.1 WHEN a board comes online in the add-board wizard, THE SYSTEM SHALL continue to the "Connect Kiro" step before the "Ready" step. [built]
- R1.2 WHEN the board already has a Kiro session, THE SYSTEM SHALL show the account email, account kind, plan and credits left, and offer "Use another account" and "Continue". [built]
- R1.3 WHEN the owner chooses "Skip for now", or the board does not answer the status call, THE SYSTEM SHALL move to "Ready" and list Kiro as not connected. [built]
- R1.4 IF a run needs Kiro AND the board has neither `KIRO_API_KEY` nor a kiro-cli session, THEN THE SYSTEM SHALL refuse the run with `401 KIRO_AUTH_MISSING` before any process starts. [built, `runner.py`]
- R1.5 IF a run is refused with `KIRO_AUTH_MISSING`, THEN THE SYSTEM SHALL show an owner a "Connect Kiro" action, and show a member a message to ask an owner. [open]

## R2. Sign-in from the cockpit (device flow)

- R2.1 WHEN an owner starts a sign-in with `method = builder_id`, THE SYSTEM SHALL run `kiro-cli login --use-device-flow --license free`. [built, tested]
- R2.2 WHEN an owner starts a sign-in with `method = identity_center`, THE SYSTEM SHALL run `kiro-cli login --use-device-flow --license pro --identity-provider <start_url> --region <region>`. IF `start_url` or `region` is missing, THEN THE SYSTEM SHALL return `422 VALIDATION_ERROR` naming the field and start no process. [built, tested]
- R2.3 IF the request has an unknown field, a method other than `builder_id` or `identity_center`, a `start_url` that is not an `https://` URL of the allowed pattern, or a `region` outside the allowed pattern, THEN THE SYSTEM SHALL return `422` and start no process. [built, tested]
- R2.4 WHEN the login process prints a code and a verification URL within 20 seconds, THE SYSTEM SHALL return `state = pending` with only the code, the URL and the seconds left. IF it does not, THEN THE SYSTEM SHALL kill the process, set `state = failed` and return `502 KIRO_LOGIN_UNAVAILABLE` (retryable). [built, tested]
- R2.5 WHILE a sign-in is pending, THE SYSTEM SHALL answer a new start request with the current snapshot and start no second process. [built, tested]
- R2.6 WHEN the login process exits 0, THE SYSTEM SHALL set `succeeded`; WHEN it exits non-zero, `failed`; WHEN 10 minutes pass, kill it and set `expired`; WHEN an owner cancels, kill it and set `cancelled`. THE SYSTEM SHALL return the code and URL only while the state is `pending`. [built, tested except cancel through HTTP]
- R2.7 WHILE a sign-in is pending, THE SYSTEM SHALL poll `GET /api/kiro/auth` every 3 seconds in the cockpit until the state is no longer `pending`, then show the result or the error. [built]
- R2.8 WHILE a sign-in is pending, THE SYSTEM SHALL show the code, a countdown, a copy button, a cancel button and an "Open sign-in page" link that is rendered only when the URL starts with `https://`. [built]
- R2.9 WHEN the sign-in view opens, THE SYSTEM SHALL offer one "Sign in with Kiro" button and a secondary "Use AWS Builder ID or an organization" control. The secondary form SHALL list "Organization" first and "AWS Builder ID" second with neither selected, and keep its submit button disabled until a method is chosen and, for Organization, the start URL and region match the same patterns as the API. [built]
- R2.10 WHEN an owner starts an Organization sign-in, THE SYSTEM SHALL store the start URL and region (not secrets) in `localStorage` and prefill them next time. [built]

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
- R6.2 IF a non-owner calls any `/api/kiro/auth*` path through the BFF, including `GET`, THEN THE SYSTEM SHALL return `403 FORBIDDEN`. Members therefore see no Kiro account information. [built; no automated test]
- R6.3 THE SYSTEM SHALL list `/api/kiro/auth`, `/login`, `/login/cancel`, `/logout` and `/usage` in the BFF allow-list and no other `/api/kiro/auth*` path. [built]
- R6.4 THE SYSTEM SHALL return from kiro-cli only the code, URL, email, provider, account type, organization start URL, region and plan figures, and SHALL NOT return or log tokens or raw output. [built]
- R6.5 THE SYSTEM SHALL start kiro-cli without a shell and with `build_child_env(None)`, so `KIRO_API_KEY` and unrelated secrets are not passed. [built]
- R6.6 IF output parsing fails or a timeout occurs, THEN THE SYSTEM SHALL fail closed: no code or URL is invented, and the state becomes `failed` or the balance `available = false`. [built, tested]
- R6.7 WHILE running under `pytest`, THE SYSTEM SHALL refuse sign-in, usage reads and factory reset with `403 KIRO_TEST_LOCK` unless a test sets `allow_in_tests`; tests use a fake kiro-cli. [built, tested]
- R6.8 WHEN a member or owner opens the Add board flow, THE SYSTEM SHALL start the wizard only for owners (existing board-ownership rules apply). [out of scope here; see `security-hardening` R4]

## R7. Known limits

- R7.1 WHEN an owner presses "Sign in with Kiro", THE SYSTEM SHALL start `kiro-cli login --social`, open the returned `kiro.dev` page in a new tab, and ask the owner to paste back the `localhost` address the browser ends on. The pasted-address path covers Google and GitHub; AWS Builder ID and Organization use the device flow. [built]
- R7.2 THE SYSTEM SHALL document whether `kiro-cli logout` revokes the session at AWS or only deletes the local copy, and how an administrator revokes a board's access in IAM Identity Center. [open]

## Findings from the board (kiro-cli 3.5.0)

- `kiro-cli login --use-device-flow` asks nothing. It prints `Code: XXXX-XXXX` and `Open this URL: https://...`, then shows a "Logging in..." spinner (rewritten with `\r`, never ended) until the code is approved or expires.
- `kiro-cli login` refuses while a session exists, so replacing an account is logout followed by login.
- `--social google --use-device-flow` ignores `--social` and starts the AWS device flow.
- `--license free` is Builder ID; `--license pro` is IAM Identity Center and takes `--identity-provider` and `--region`.
- `kiro-cli whoami -f json` prints one JSON line for Builder ID. For IAM Identity Center it prints the JSON first, then plain "Profile:" lines. Reading the last line made a successful sign-in look failed; the first JSON line is the account.
- `kiro-cli chat --no-interactive /usage` prints `Estimated Usage | resets on YYYY-MM-DD | <PLAN>` and `Credits (X of Y covered in plan), N%`.

## Open questions

- Does `kiro-cli logout` revoke the session at AWS? (R7.2)
- Should members see a connected / not connected flag without the email? Today the BFF hides everything under `/api/kiro/auth` from them (R6.2). Changing that is a scope decision for the owner.
- On kiro-cli 3.8.1, `login --social google` and `login` with no arguments produce the same kind of `app.kiro.dev/signin` link, so the provider is chosen on Kiro's page. Choosing Builder ID or Organization on that page from a remote board is not verified (R7.1).

# Board Kiro sign-in: requirements

Each board runs `kiro-cli` with its own Kiro session, and every KiroDesk user who can use that board spends that session's credits. Today a session can only be created over SSH. This feature lets an owner sign a board in to Kiro from the cockpit, as part of adding the board and at any time later. Kiro tokens never leave the board.

## R1. Onboarding includes Kiro

- R1.1 After an owner adds a board and the board connects, the add-board dialog SHALL continue with a "Connect Kiro" step instead of closing.
- R1.2 WHEN the board already has a Kiro session, THEN the step SHALL show the signed-in account and let the owner keep it or sign in with another account.
- R1.3 The owner MAY skip the step; the board then shows "Kiro not connected" and runs that need Kiro are refused with a clear message.

## R2. Sign-in from the cockpit (device flow)

- R2.1 An owner SHALL be able to start a Kiro sign-in on a board, choosing Builder ID or IAM Identity Center (start URL and region).
- R2.2 The board SHALL start `kiro-cli login --use-device-flow` and return only the verification link and the one-time code; the cockpit SHALL show both, with a button that opens the link.
- R2.3 The cockpit SHALL poll until the board reports success, failure or expiry, then show the result and the signed-in account.
- R2.4 Only one sign-in SHALL run per board at a time, and it SHALL stop after 10 minutes.
- R2.5 Google and GitHub sign-in SHALL NOT be offered in the cockpit (their callback goes to `localhost` on the board); the step SHALL link to the SSH procedure in `docs/EDGE_SETUP.md`.

## R3. Account status and sign-out

- R3.1 Every user who can use a board SHALL see whether its Kiro session is connected; only owners SHALL see the account email and the sign-in and sign-out controls.
- R3.2 An owner SHALL be able to sign a board out of Kiro, after confirming.

## R4. Safety

- R4.1 Starting, polling and ending a sign-in SHALL be owner-only in the BFF and SHALL go through the relay like every other board call.
- R4.2 The edge API SHALL never return or log anything from `kiro-cli` except the link, the code, the account email and the method.
- R4.3 The sign-in process SHALL run with the same minimal environment as Kiro runs (no unrelated secrets) and SHALL fail closed on any parse error.
- R4.4 Automated tests SHALL use a fake `kiro-cli` and never start a real sign-in.

## Findings from the board (kiro-cli 3.5.0)

- `kiro-cli login --use-device-flow` asks nothing. It prints `Code: XXXX-XXXX` and `Open this URL: https://view.awsapps.com/start/#/device?user_code=...`, then shows a "Logging in..." spinner until the code is approved or expires.
- `kiro-cli login` refuses while a session exists ("Already logged in, please logout with kiro-cli logout first"), so replacing an account is logout followed by login.
- `--social google --use-device-flow` ignores `--social` and starts the same AWS device flow. Google and GitHub accounts therefore cannot be connected from the cockpit (R2.5).
- `--license free` is Builder ID; `--license pro` is IAM Identity Center and takes `--identity-provider <start URL>` and `--region`.
- `kiro-cli whoami -f json` returns `accountType`, `email` and `provider` (for example `SocialGoogle`, `Google`).

## Open question

- Which sign-in the owner's Kiro Pro account uses. If it is Google or GitHub, the cockpit step cannot connect it, and that board must use the SSH procedure or an API key.

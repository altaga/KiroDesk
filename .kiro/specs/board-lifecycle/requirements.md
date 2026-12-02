# Board lifecycle: requirements

A board goes through one life in KiroDesk: unpaired, discovered, named, paired, (Kiro connected, see `board-kiro-login`), removed, and back to unpaired. This spec covers onboarding (USB link and network announcement), the remote command fallback, and removal (online and offline). It does not cover the Kiro sign-in itself; `board-kiro-login` owns that, including the edge factory-reset route that removal calls (its R5).

Status tags: **[built]** verified in code (and in tests where noted). **[open]** not built yet; tracked in `tasks.md`.

Components: board agent `apps/board-agent/desk_agent.py`, Cloud Relay `apps/cloud/src` (`boards.ts`, `index.ts`, `relay/DeviceRelay.ts`), Cloud DB migrations `0008` to `0010`, BFF `apps/web/src/app/api/boards` and `apps/web/src/lib/bff.ts`, cockpit `apps/web/src/features/boards` and `features/desk/Inspector.tsx`, edge API `apps/api/app/kiro/kiro_login.py`.

## R1. Lifecycle states

- R1.1 WHEN the agent starts and `DEVICE_TOKEN` or `CLOUD_RELAY_URL` is empty, THE SYSTEM SHALL enter setup mode. WHEN both are set, THE SYSTEM SHALL dial the relay. [built, `main`]
- R1.2 WHEN the agent loop returns because the board was removed and reset, THE SYSTEM SHALL evaluate R1.1 again and enter setup mode, without restarting the process. [built, `main`]
- R1.3 IF the agent is in setup mode AND `CLOUD_URL` is not set, THEN THE SYSTEM SHALL exit with the message "Not paired and CLOUD_URL is not set". [built, `setup_and_wait`; untested]

## R2. Setup mode on the board

- R2.1 WHILE the board is unpaired, THE SYSTEM SHALL serve `/setup` only on the hosts in `KIRODESK_SETUP_HOSTS` (default `192.168.55.1`, the USB gadget link, and `127.0.0.1`) on `KIRODESK_SETUP_PORT` (default 8800), and on no other interface. [built]
- R2.2 IF a configured setup host address does not exist yet (cable unplugged), THEN THE SYSTEM SHALL retry binding every 10 seconds. [built]
- R2.3 WHEN `GET /setup` is called, THE SYSTEM SHALL return `product`, `hostname` (the label from R3.2), `arch`, `name`, `paired`, `pair_status`, `code`, `expires_in` and `error`. IF the path is not `/setup`, THEN THE SYSTEM SHALL return 404. [built, tested]
- R2.4 THE SYSTEM SHALL send CORS headers (including `Access-Control-Allow-Private-Network`) only for origins listed in `KIRODESK_SETUP_ORIGINS`, and none for any other origin. [built, tested]
- R2.5 WHEN a POST arrives, THE SYSTEM SHALL read the body (at most 4096 bytes) before sending any reply, and only then apply these checks in order: path is not `/setup` gives 404; origin not allowed gives 403; board already paired gives 409; name invalid gives 400; cloud unreachable gives 502. [built; 403, 400 and 409 tested, read-before-reject not tested]
- R2.6 THE SYSTEM SHALL accept a name only when it has 1 to 64 characters, no control characters and no `<` or `>`. [built, tested]
- R2.7 IF a live Pair ID is already pending, THEN THE SYSTEM SHALL NOT ask the cloud for another one. [built, tested]

## R3. Announcing to KiroDesk

- R3.1 WHILE the board is unpaired and announcing, THE SYSTEM SHALL check every 5 seconds and, WHEN the pairing state is `idle` or `expired`, call `POST /v1/pair/start` with `name`, `hostname` and `arch`. IF the call fails, THEN THE SYSTEM SHALL retry on the next cycle. [built, tested]
- R3.2 THE SYSTEM SHALL identify an unpaired board as `<hardware model> · <tag>` and SHALL NOT use the hostname or an earlier name. [built, tested]
- R3.3 THE SYSTEM SHALL read the model from `/proc/device-tree/model`, else `/sys/class/dmi/id/product_name`, remove a leading "NVIDIA" and a trailing "Engineering", "Developer Kit", "Dev Kit", "Reference", "Module" or "Board" part, keep only letters, digits, space and `. _ + -` up to 40 characters, and use "Edge board" when no usable value exists. [built, tested]
- R3.4 THE SYSTEM SHALL compute the tag as the first 4 hex characters (upper case) of SHA-256 of `kirodesk-setup:` plus the OS machine id, so it is stable across reboots and resets and reveals nothing about the board. IF no machine id exists, THEN the tag SHALL be `0000`. [built, tested]
- R3.5 WHEN `/v1/pair/start` is called, THE SYSTEM SHALL allow at most 20 calls per 15 minutes per caller IP (hashed) and answer 429 `RATE_LIMITED` beyond that, run before parsing the body. [built; untested]
- R3.6 IF the start body has a field other than `name`, `hostname`, `arch`, THEN THE SYSTEM SHALL return 422. [built; untested]
- R3.7 WHEN a start is accepted, THE SYSTEM SHALL return `code` (`XXXX-XXXX`), a random `poll_token` and `expires_in = 600`; store only the SHA-256 of the poll token, the caller's network key and an expiry 10 minutes ahead; and delete requests that expired more than one hour ago. [built; untested]
- R3.8 IF the cloud answer has a malformed code or poll token, THEN the agent SHALL reject it and show no code. [built, tested]

## R4. Discovery

- R4.1 WHEN an owner calls `GET /api/boards/nearby`, THE SYSTEM SHALL return unclaimed, unexpired pair requests whose network key equals the caller's, newest first, at most 10, one per `hostname|arch` pair. IF the caller is not an owner, THEN THE SYSTEM SHALL return 403. [built; untested]
- R4.2 THE SYSTEM SHALL derive the network key as the SHA-256 of `net:` plus the IPv4 address or the IPv6 /64 prefix (IPv4-mapped IPv6 counts as IPv4). IF no valid IP is available, THEN THE SYSTEM SHALL return an empty list. [built; untested]
- R4.3 THE SYSTEM SHALL take the caller IP from `x-vercel-forwarded-for`, else `x-real-ip`, in the BFF, and pass it to the Cloud Relay as `client_ip`. [built]
- R4.4 WHEN the Discover step is open, THE SYSTEM SHALL scan every 5 seconds for (a) boards announced from the same network and (b) unpaired boards answering on the USB targets (default `http://192.168.55.1:8800` and `http://127.0.0.1:8800`, 2.5 s probe timeout), list one entry per board (network entries win over USB entries with the same label), and preselect the first. [built]
- R4.5 THE SYSTEM SHALL NOT list a board whose setup page reports `paired = true`. [built, `findLocalBoards`]
- R4.6 WHEN no board is found, THE SYSTEM SHALL explain the likely causes (local network permission, board online, USB cable, boot time, already paired). [built]

## R5. Naming and confirming (Pair ID)

- R5.1 WHEN the owner continues from Discover, THE SYSTEM SHALL suggest the announced label without its ` · XXXX` tag as the board name (max 64 characters). [built]
- R5.2 WHEN the chosen board was announced to KiroDesk, THE SYSTEM SHALL show its Pair ID and apply the chosen name at confirmation. WHEN it is only reachable on USB, THE SYSTEM SHALL post the name to the board's `/setup` and show the code the board returns. [built]
- R5.3 WHEN an owner confirms a code (`POST /v1/boards/claim`), THE SYSTEM SHALL validate the format `XXXX-XXXX`, reject at 50 boards with 409 `BOARD_LIMIT`, and in one batch mark the request claimed and create the board (name = chosen name, else announced name; arch default `unknown`; placeholder token hash). IF the code is unknown, expired or already claimed, THEN THE SYSTEM SHALL return 404 `PAIRING_INVALID` and create no board. [built; untested]
- R5.4 WHEN the board polls `POST /v1/pair/poll` with a valid 64-hex poll token, THE SYSTEM SHALL answer `pending` while unclaimed and live; 410 `PAIRING_EXPIRED` when unclaimed and expired; 404 `PAIRING_UNKNOWN` when unknown; and, once claimed, issue a new device token, store only its SHA-256, delete the request and return the token exactly once. [built; untested]
- R5.5 WHILE a Pair ID is pending, THE SYSTEM SHALL poll every 2 seconds for at least 30 seconds and until the code's expiry. WHEN the answer is 404 or 410 or the time is up, THE SYSTEM SHALL set `pair_status = expired` with "The Pair ID expired. Start again." [built, partly tested]
- R5.6 WHEN the board receives its token, THE SYSTEM SHALL write `CLOUD_RELAY_URL` and `DEVICE_TOKEN` to the agent env file with mode 0600, keep the other keys, report `paired`, stop serving `/setup` after a 4 second grace period and dial the relay. [built, tested]
- R5.7 WHEN a confirmed board comes online (the wizard checks `/api/boards` every 2.5 seconds), THE SYSTEM SHALL continue to the Connect Kiro step after 1.2 seconds. [built]
- R5.8 WHEN the setup page reports an expired code while the owner has not confirmed, THE SYSTEM SHALL tell the owner to go back for a new one. [built, USB-reachable boards only]

## R6. Remote command fallback

- R6.1 WHEN an owner chooses "Pair it with a command", THE SYSTEM SHALL create the board from a name of 1 to 64 characters (`POST /v1/boards/create`), show a one-time code `KD-XXXX-XXXX` valid for 15 minutes, and show the command `desk_agent.py --pair <code> --cloud-url <control plane> --name <name> --env-file <file>`. [built]
- R6.2 WHEN the code has expired, THE SYSTEM SHALL offer "New code", which replaces any unclaimed code of that board. [built]
- R6.3 WHEN `desk_agent.py --pair` runs, THE SYSTEM SHALL check the code format and the cloud URL (https, or http for loopback only) before any network call, redeem the code, write the env file with mode 0600, and print the board id but never the token. [built, tested]
- R6.4 WHEN `/v1/pairing/claim` receives a code, THE SYSTEM SHALL answer 429 after 10 failures in 15 minutes from one IP (hashed), consume the code atomically (single use, 15 minute lifetime), store only the SHA-256 of the new device token and return the token once. IF the code is invalid, expired or used, THEN THE SYSTEM SHALL return 404 `PAIRING_INVALID`. [built; agent side tested, Cloud Relay side untested]
- R6.5 WHEN the board comes online after the command, THE SYSTEM SHALL continue to the Connect Kiro step as in R5.7. [built]

## R7. Connection and visibility

- R7.1 WHEN the agent connects with a device token whose hash matches a board, THE SYSTEM SHALL mark it online and hand the socket to that board's `DeviceRelay`. [built]
- R7.2 THE SYSTEM SHALL list every board for an owner and only assigned boards for a member, with `online` taken from the relay. [built, `boards/list`]
- R7.3 THE SYSTEM SHALL restrict claim, nearby, create, code, remove, members and assign to owners (403 for others) and SHALL identify the caller from the session. [built, `handleBoardRoute`]

## R8. Removal when the board answers (online)

- R8.1 WHEN an owner chooses "Remove completely" (sidebar board Details, or the "Remove board" card in the board Details panel), THE SYSTEM SHALL ask for confirmation that lists what happens: Kiro sign-out and data deletion, pairing forgotten and setup mode, members lose access. [built]
- R8.2 IF the caller is not an owner, THEN `DELETE /api/boards/{id}` SHALL return 403 `FORBIDDEN`. IF the id does not match the id pattern, THEN it SHALL return 404. [built; untested]
- R8.3 BEFORE deleting anything in KiroDesk, THE SYSTEM SHALL call the board's `POST /api/kiro/auth/factory-reset` with `{"confirm":"RESET"}` through the relay, with the caller's session and a 15 second timeout. The relay SHALL check that the caller may use the board. [built]
- R8.4 WHEN the board answers 200, THE SYSTEM SHALL remove the board in the Cloud Relay (R10) and return `{ removed, reset: true, api_key_configured }`. [built; untested]
- R8.5 WHEN the board runs the reset, THE SYSTEM SHALL sign out of Kiro, verify the sign-out, and delete `~/.kiro/identities` (see `board-kiro-login` R5). IF the board is still signed in, THEN the edge API SHALL return 502 `KIRO_RESET_FAILED`. [built, tested]
- R8.6 IF the board answers anything other than 200 and other than the offline cases of R9.1 (including 502 `KIRO_RESET_FAILED`, and 404 from an older edge API), THEN THE SYSTEM SHALL return 502 `BOARD_RESET_FAILED` and delete nothing, with or without `force`. [built; untested]
- R8.7 IF the relay answers 404 `DEVICE_NOT_FOUND`, THEN THE SYSTEM SHALL return 404 `NOT_FOUND` and delete nothing. [built]
- R8.8 WHEN the reset reply says `api_key_configured` is true, THE SYSTEM SHALL tell the owner that `KIRO_API_KEY` was not removed and where it is set. [built]
- R8.9 WHEN the board's agent sees a 200 answer to its own factory-reset frame, THE SYSTEM SHALL send the reply, close the socket after 1 second, delete `DEVICE_TOKEN` and `CLOUD_RELAY_URL` from the env file and the process environment, and return to setup mode, even when the relay drops the socket instead of answering the close. [built, tested]
- R8.10 THE SYSTEM SHALL unpair the agent only for a 200 answer to `POST /api/kiro/auth/factory-reset`; no other frame or status SHALL do so. [built, tested]

## R9. Removal when the board does not answer (offline)

- R9.1 IF the reset call times out, fails to connect, or the relay answers `DEVICE_OFFLINE`, `DEVICE_TIMEOUT`, 503 or 504, THEN THE SYSTEM SHALL treat the board as offline. [built]
- R9.2 IF the board is offline AND the request does not carry `force=true`, THEN THE SYSTEM SHALL return 409 `BOARD_OFFLINE` and delete nothing. [built; untested]
- R9.3 WHEN the BFF returns `BOARD_OFFLINE`, THE SYSTEM SHALL ask the owner a second time ("Remove it anyway?") and explain that the board resets itself the next time it connects. WHEN the owner agrees, THE SYSTEM SHALL repeat the request with `?force=true`. [built]
- R9.4 WHEN the board is offline AND `force=true`, THE SYSTEM SHALL remove the board in the Cloud Relay and return `reset: false`. [built; untested]
- R9.5 WHEN `force=true` is sent AND the board answers, THE SYSTEM SHALL still run the reset first (R8.3). [built]

## R10. Removal in the Cloud Relay

- R10.1 WHEN `POST /v1/boards/remove` runs, THE SYSTEM SHALL in one batch insert the device's token hash into `revoked_devices`, then delete its pairing codes, usage ledger rows and board members, then delete the device. [built; untested]
- R10.2 IF no device row was deleted, THEN THE SYSTEM SHALL return 404 `NOT_FOUND`. [built]
- R10.3 WHEN the device is deleted, THE SYSTEM SHALL tell its `DeviceRelay` to `/disconnect`, which closes every agent socket with code 4410 "Board removed" and fails pending requests, so a still-connected board reconnects at once. IF that call fails, THEN the removal SHALL still stand. [built; untested]
- R10.4 WHEN a connection arrives with a token that matches no board but is in `revoked_devices`, THE SYSTEM SHALL answer 410 `BOARD_REMOVED` with the header `X-KD-Board-Removed: 1`. For any other unknown token THE SYSTEM SHALL answer 401 `DEVICE_UNAUTHORIZED`. [built; untested]

## R11. Board reset on its next connection

- R11.1 WHEN the relay answers a connection with 410 AND (the header `X-KD-Board-Removed` is `1` OR the body code is `BOARD_REMOVED`), THE SYSTEM SHALL post the factory reset to its own loopback edge API with the operator token. WHEN that returns 200, THE SYSTEM SHALL unpair and return to setup mode. [built, tested]
- R11.2 IF the Kiro sign-out fails, THEN THE SYSTEM SHALL keep its pairing and retry on the next connection with backoff from 1 to 30 seconds, so the board never unpairs while still signed in. [built, tested]
- R11.3 IF the relay answers 401, any other status, or the connection fails, THEN THE SYSTEM SHALL NOT reset the board and SHALL retry with the same backoff. [built, tested]
- R11.4 WHEN the board is back in setup mode, THE SYSTEM SHALL announce itself again with the same label and tag (R3), so it can be added again. [built]

## R12. Open: removal outcome, data and housekeeping

- R12.1 WHEN a board is removed, THE SYSTEM SHALL handle its chats (`chats` with that `board_id`, and their `chat_turns`) by a defined rule (delete or archive). Today the Cloud Relay leaves them. [open, decision needed]
- R12.2 THE SYSTEM SHALL delete `revoked_devices` rows after a defined retention period. Today they stay forever. [open]
- R12.3 WHEN a board was removed while offline, THE SYSTEM SHALL show "reset pending" until it has reset itself, and SHALL document how an administrator revokes its Kiro session in IAM Identity Center. [open]
- R12.4 WHEN a removal ends, THE SYSTEM SHALL show the result: "Kiro signed out, data deleted, pairing removed", or "resets when it reconnects". Today only the optional API key warning is shown. [open]
- R12.5 IF the first removal attempt deleted the board but its response was lost, THEN a repeated attempt SHALL end as a success, not as an error "Board not found". [open]
- R12.6 WHEN a board changes its announced label, THE SYSTEM SHALL NOT keep listing the old announcement. Today an old pair request stays in Discover until it expires (up to 10 minutes). [open]
- R12.7 WHEN a removal is tested end to end, THE SYSTEM SHALL do it against `apps/board-emu`. [open]

## R13. Safety

- R13.1 THE SYSTEM SHALL store only SHA-256 hashes of device tokens and poll tokens, and SHALL return a device token once. [built]
- R13.2 THE SYSTEM SHALL NOT log or print device tokens, poll tokens, operator tokens or session tokens, and reports about this feature SHALL write `[redacted]` for them. [built for `--pair` output; agent logs hold no tokens]
- R13.3 THE SYSTEM SHALL reach the board only through the relay (Browser, BFF, Cloud Relay, agent, edge API), apart from the setup page on the USB link and loopback in R2. [built]
- R13.4 IF the operator token for the BFF is missing, THEN THE SYSTEM SHALL fail the reset with `BOARD_RESET_FAILED` and delete nothing. [built]

## Open questions

- Chats of a removed board: delete or archive (R12.1)? It decides what members can still read.
- Should an owner be able to force-remove a board that answers the reset with an error (R8.6), for example an old edge API without the reset route?
- If the poll response that carries the device token is lost after the Cloud Relay stored the new hash and deleted the request (R5.4), the board never gets its token and the device row stays. Which recovery do we want?

## Reported, not verifiable in code

- An online removal and a fallback (offline) removal on the real board both ended with no Kiro sign-in, no pairing and the agent in setup mode. This comes from the operator; the spec has no automated test for it.

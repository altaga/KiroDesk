# Implementation Tasks — Outbound Relay, Board Agent, and Node Emulator

Onboarding (USB setup mode, Pair ID) and board removal flows are tracked in board-lifecycle.

## Done (verified in code)

- [x] 1. Agent: outbound WebSocket loop, loopback-only `LOCAL_API_URL`, `/health` + `/api/*` path allow-list, header allow-lists, operator bearer injection, bounded backoff (1 to 30 s), systemd unit
  - _Requirements: R1.1 to R1.7, R2.1 to R2.4_
- [x] 2. Cloud Relay: Cloud DB migrations, `crypto.ts` (SHA-256, constant-time compare), `http.ts` (envelopes, exact-origin CORS)
  - _Requirements: R4.2, R6.5_
- [x] 3. `DeviceRelay` and Cloud Relay routing: agent connect, operator proxy, `/status`
  - _Requirements: R4.1 to R4.7, R5.1 to R5.9, R5.11, R6.1 to R6.4_
- [x] 4. Docker `board-emu`: Dockerfile, entrypoint, compose (loopback publish, required operator token), `.env.example`
  - _Requirements: R10.1 to R10.4_
- [x] 5. Agent unit tests for loopback URL and path guards, header injection (`test_board_agent.py`); `tsc --noEmit` for `apps/cloud`
  - _Requirements: R1.1, R1.3, R1.5_
- [x] 6. Streaming frames: agent `stream_proxy_frame` (stream / chunk / end) and relay `TransformStream` response with 120 s idle abort
  - _Requirements: R3.1 to R3.5, R5.7_
- [x] 7. Agent serves frames concurrently; one failing handler does not drop the connection
  - _Requirements: R1.8, R1.9_
- [x] 8. Relay timeouts of 90 s for headers and 120 s of stream idleness (replaces the old 30 s)
  - _Requirements: R5.6, R5.7_
- [x] 9. Newest socket wins; pending requests fail only when the last socket goes
  - _Requirements: R5.2, R5.8_
- [x] 10. Removed-board signal: `revoked_devices` (migration 0010), `410 BOARD_REMOVED` with `X-KD-Board-Removed`, relay `/disconnect` with close code 4410
  - _Requirements: R4.4, R5.10, R7.1_
- [x] 11. Agent reset and unpair: factory-reset reply path, `BOARD_REMOVED` path, keep pairing on failure, `unpair` removes `DEVICE_TOKEN` and `CLOUD_RELAY_URL` (mode 0600) and returns to setup mode in-process; tests in `test_board_reset.py`
  - _Requirements: R7.2 to R7.6, R2.3_
- [x] 12. Unpair also when the relay drops the socket instead of answering the close (bug found on a board), with regression test
  - _Requirements: R7.4_

## Open

- [ ] 13. Agent tests: method guard (`405`), local failure (`502 LOCAL_API_UNREACHABLE`), header filtering both ways, streaming frames incl. `LOCAL_API_STREAM_FAILED`, concurrent serving, non-text and non-object messages ignored, `main` returns to setup mode after a reset
  - _Requirements: R1.4, R1.5 to R1.8, R3.1, R3.2, R7.6, R11.4_
- [ ] 14. Agent test of the backoff sequence (1, 2, 4, 8, 16, 30, 30 s), the reset to 1 s after a connect, and all `websockets.connect` arguments (`ping_interval=20`, `ping_timeout=10`, `close_timeout=3`, token header)
  - _Requirements: R2.1, R2.2, R11.4_
- [ ] 15. Cloud test runner (single owner of the "no `apps/cloud` test runner" gap; `board-lifecycle` task 23 and `security-hardening` task 15 reference it): add a Vitest setup with a local relay emulator to `apps/cloud` with a `test` script (today only `tsc --noEmit` runs)
  - _Requirements: R11.1_
- [ ] 16. Cloud Relay tests for `GET /v1/agent/connect`: `401` no token, `401` unknown token, `410` + `X-KD-Board-Removed` for a revoked token, `101` for a valid token, `426` without upgrade; and that a `401` never carries the removal header or code
  - _Requirements: R4.1 to R4.6, R11.1_
- [ ] 17. Cloud Relay tests for `DeviceRelay`: `/status`, `/disconnect` (close code 4410, pending rejected), `503` offline, `504` header timeout (fake timers), stream idle abort, replaced socket keeps new requests, streamed response order; and for the proxy route order (`401`, then `404 DEVICE_NOT_FOUND`)
  - _Requirements: R5.2 to R5.10, R6.1, R6.2, R11.2, R11.3_
- [ ] 18. Liveness: decide the signal (agent application heartbeat, protocol ping, or runtime auto-response timestamp) and the window; record last-seen in the relay so it survives hibernation; make `/status` and `/proxy` fail fast with `503 DEVICE_OFFLINE` on a dead socket and reject pending requests
  - _Requirements: R8.1, R8.2, R8.5_
- [ ] 19. Online state: derive the cockpit "online" flag only from the liveness-aware `/status`; update `last_seen_at` from the same signal; update or stop writing `devices.status` (today set at connect, never cleared, not read by `boards/list`)
  - _Requirements: R8.3, R8.4_
- [ ] 20. `revoked_devices` retention: owned by `board-lifecycle` task 17 (decision and cleanup). This task only adds the relay-side test that an expired row gives `401` and no reset, after that task ships
  - _Requirements: R9.1, R9.2_
- [ ] 21. Relay `HEAD` handling: the Cloud Relay forwards `HEAD` but the agent rejects it with `405`; either reject `HEAD` in the Cloud Relay or allow it in the agent. A stream that fails before its header frame returns `502` with an empty body; return the standard envelope instead
  - _Requirements: R1.4, R3.2, R6.3_
- [ ] 22. Emulator check: add a script or CI step that builds `board-emu` and confirms the entrypoint starts no agent without both relay variables
  - _Requirements: R10.3_

- [ ] 23. Frame size: find the real message and body size limits of the Cloud Relay and `DeviceRelay`, then either add a frame-size requirement with a body cap and an error code, or record the measured limits here. File explorer chunks (about 175 KB base64) and preview screenshots depend on it; `workspace-files-and-preview` task 13 references this task
  - _Requirements: R3.5, R5.5, R6.3 (new requirement to be written; Q1)_

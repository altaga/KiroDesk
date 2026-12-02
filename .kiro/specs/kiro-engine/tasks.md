# Implementation Tasks — Kiro Engine (`app/kiro/`)

Tasks 1–12 were checked against the code and tests on 2026-11-30. Tasks 13–20 are open. Tasks 13 (guard rule parity), 16 (sandbox status in the cockpit) and 18 (approval-resume run accounting) are the single owners of those gaps; `hybrid-router-and-approvals` and `operator-cockpit-web` reference them.

## Done

- [x] 1. Engine mode type and settings
  - `EngineMode` (`local`, `kiro_cli`) in `types.py`; `config.py` loads `KIRO_ENGINE_MODE` (default `local`), caps, trust tools, sandbox, timeouts with fail-closed validators.
  - _Requirements: R1.1, R1.2_

- [x] 2. Mode ceiling and test lock
  - `KiroRunner.resolve_mode` raises `KIRO_MODE_FORBIDDEN`; `is_test_environment` blocks live runs with `KIRO_TEST_LOCK` in preflight and in `SessionRunGuard.acquire`.
  - _Requirements: R1.3, R1.4, R1.5_

- [x] 3. Preflight checks
  - `_preflight_kiro_cli`: binary on `PATH`, `KIRO_API_KEY` or `whoami` exit code, known agent, guard hooks, approval tokens, all before `acquire`.
  - _Requirements: R2.1, R2.2, R2.3, R2.4, R2.5_

- [x] 4. Command line builder
  - `build_kiro_argv`: `chat --no-interactive --output-format stream-json`, `--agent-engine`, `--mode` (v3 only), `--model`, `--effort`, `--resume-id`, `--sandbox`, `--require-mcp-startup`, `--trust-workspace`, `--trust-tools`, `--agent`, prompt after `--`; wildcards raise `KIRO_UNSAFE_TOOL_POLICY`.
  - _Requirements: R3.1–R3.6, R4.2_

- [x] 5. Child environment and generated agents
  - `build_child_env` allow-list; stderr discarded; `cwd` is the project root; `kd-gen-*` agent for chat MCP selections.
  - _Requirements: R3.7, R3.8_

- [x] 6. Tool trust
  - `validate_trust_tools` rejects wildcards, options and write or shell tools; `_resolve_trust_tools` for agents and workflows; `validate_approval_tokens` with `SHELL_APPROVAL_DISABLED`.
  - _Requirements: R4.1, R4.3, R4.4, R4.5, R4.6_

- [x] 7. Stream normalizer
  - `ndjson.py` and `StreamNormalizer`: V3 updates to events, held prompts surfaced only when cancelled, metered credits, Kiro session id, plain lines kept.
  - _Requirements: R5.1, R9.1_

- [x] 8. Runner stream loop and failures
  - One deadline (workflows at least 420 s), 8 MiB lines, terminate-then-kill, `KIRO_TIMEOUT`, `KIRO_CLI_FAILED`, cancel handling, final `result` payload, SSE error mapping with `KIRO_INTERNAL` fallback.
  - _Requirements: R9.2–R9.7_

- [x] 9. Approval grants
  - `ApprovalGrantStore` (single use, 30 min, in memory); grant issued on a tool-approval prompt; guardrail-blocked prompts get `approve_token = null` and `blocked_reason`; `APPROVAL_NOT_GRANTED` consumes nothing.
  - _Requirements: R5.2–R5.6_

- [x] 10. Run caps
  - `SessionRunGuard` per session and per account per UTC day, persisted to `run-guard.json`, `local` uncounted. `KIRO_MAX_RUNS_PER_SESSION` and `KIRO_MAX_RUNS_PER_DAY` default to 0 (no cap, runs still counted, `remaining()` is `None`); a positive value turns the cap on; tests in `tests/test_run_caps.py`.
  - _Requirements: R6.1, R6.2, R6.3, R6.5, R6.6, R6.7_

- [x] 11. Guard hooks
  - `ensure_security_hooks` verifies the default workspace, installs and repairs project copies, raises `KIRO_GUARD_MISSING`; `guard.py` exits 2 on a match; audit hook writes `.kiro/audit/tools.jsonl` (confirmed on the board 2026-11-30).
  - _Requirements: R2.4, R7.1–R7.4_

- [x] 12. Workspace inspector, local engine and workflows
  - `specs_fs.py` path-safe listing and read (`INVALID_KIRO_PATH`); `_stream_local_ollama` with telemetry answers and `LOCAL_LLM_UNAVAILABLE`; workflow name check and `acp.py` run history.
  - _Requirements: R10.1–R10.3, R11.1–R11.3, R12.1–R12.4_

## Open

- [ ] 13. Shared guard rule table and parity test (single owner of the guardrails and hook parity gap; `hybrid-router-and-approvals` R3.7 and task 16 reference it). Progress 2026-12-02 (`d845d03`): `.kiro/hooks/guard.py` now blocks every recursive delete form that `guardrails.py` blocks (`rm -r/-R/--recursive`, `--no-preserve-root`, `find -delete`, `find -exec rm`, `git clean -d`, `shutil.rmtree`, `rimraf`, `Remove-Item -Recurse`) plus `su`/`doas`/`pkexec`, and fails closed on a payload that is not JSON. Still open: one shared rule table and an automated parity test.
  - Close the differences listed in design §7 (`git push` to `main|master`, `systemctl stop|disable|mask` of core services, `su|doas|pkexec`, `--no-preserve-root`, split `rm` flags, `dd if=`, fork bomb, `zsh|dash` pipes).
  - One stdlib-only rule table under `.kiro/hooks/`, read by `guard.py` and `guardrails.py`; a test runs every rule through both and also checks `guard.py` exits 2. Hook files are changed by the operator, not by an agent session.
  - _Requirements: R7.4, R7.5_

- [ ] 14. Record the sandbox status in the run result
  - Capture a real `sandboxStatus` line from the board to fix the JSON shape; parse it in `StreamNormalizer`; add `sandbox_active`, `sandbox_backend`, `sandbox_network` to the result payload and to `@kiro-desk/shared`.
  - _Requirements: R8.2_

- [ ] 15. Fail closed when the sandbox is inactive
  - With `KIRO_SANDBOX=true`, terminate and raise `KIRO_SANDBOX_INACTIVE` when the status is not active. Decide whether a missing status before the first tool call also fails, and update R8.3.
  - _Requirements: R8.3_

- [ ] 16. Show the sandbox status in the cockpit (single owner; `operator-cockpit-web` R6.7 and task 14 reference it)
  - Run details show the backend and network mode, or "Not sandboxed". Depends on task 14.
  - _Requirements: R8.4_

- [ ] 17. Runner test for `--sandbox` with a fake kiro-cli
  - Stub `create_subprocess_exec` with `KIRO_SANDBOX=true` and assert the spawned argv contains `--sandbox` (and omits it when false). Today only `build_kiro_argv` is tested directly.
  - _Requirements: R3.6, R8.1_

- [ ] 18. Decide run accounting for multi-approval tasks (single owner; `hybrid-router-and-approvals` R4.9 and task 17 reference it)
  - Matters only when an operator sets a cap above 0. With `KIRO_MAX_RUNS_PER_SESSION=3`, the first run and two approvals use every slot and the third approval is refused. Operator chooses option A, B or C from design §6 (option A, a higher default, no longer applies because the default is 0); then implement it, update R6.4, and add a test with three approvals in one session and a cap of 3.
  - _Requirements: R6.4_

- [ ] 19. Do not spend a cap slot on a rejected approval
  - Run `ApprovalGrantStore.consume` before `SessionRunGuard.acquire`, or release the slot when it raises; test that `APPROVAL_NOT_GRANTED` leaves `used` unchanged.
  - _Requirements: R2.6_

- [ ] 20. Tests for untested failure paths
  - Fake kiro-cli that hangs (`KIRO_TIMEOUT`, process killed), exits non-zero (`KIRO_CLI_FAILED`), and a cancelled stream; Ollama HTTP error (`LOCAL_LLM_UNAVAILABLE`); unknown workflow (`KIRO_WORKFLOW_NOT_FOUND`).
  - _Requirements: R9.3, R9.4, R9.5, R11.3, R12.1_

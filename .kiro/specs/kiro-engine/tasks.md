# Implementation Tasks — Kiro Engine (`app/kiro/`)

- [x] 1. Define core types and strict `EngineMode` validation
  - Create `apps/api/app/kiro/types.py` with `EngineMode` (`mock`, `local`, `kiro_cli`), `KiroRunRequest`, `KiroProgressEvent`, and `KiroRunResult`.
  - Wire `KIRO_ENGINE_MODE`, `KIRO_MAX_RUNS_PER_SESSION`, `KIRO_TRUST_TOOLS`, and `KIRO_TIMEOUT_SECONDS` into `apps/api/app/config.py`.
  - _Requirements: 1.1, 1.2_

- [x] 2. Implement session run guard and test-safety lock
  - Create `apps/api/app/kiro/guard.py` enforcing `KIRO_MAX_RUNS_PER_SESSION` in `kiro_cli` mode.
  - Detect `PYTEST_CURRENT_TEST` or test harness override to prevent accidental live `kiro-cli` invocation in automated tests.
  - _Requirements: 1.3, 4.1_

- [x] 3. Implement resilient `stream-json` parser
  - Create `apps/api/app/kiro/ndjson.py` (and `normalizer.py`) to parse `kiro-cli` stdout JSON Lines (ACP `stream-json` and flat NDJSON) incrementally and map them to `KiroProgressEvent`.
  - Handle partial writes, empty lines, and malformed JSON safely without dropping the stream.
  - _Requirements: 2.2, 2.3_

- [x] 4. Implement deterministic `MockKiroEngine`
  - Create `apps/api/app/kiro/mock.py` emitting realistic `KiroProgressEvent` sequences with `credits_used = 0`.
  - _Requirements: 3.1, 3.2_

- [x] 5. Implement headless `kiro-cli` subprocess runner
  - Create `apps/api/app/kiro/runner.py` using `asyncio.create_subprocess_exec` (`shell=False`) with `chat --no-interactive --output-format stream-json --trust-workspace` and an explicit `--trust-tools` allowlist (never `--trust-all-tools`).
  - Handle timeouts, non-zero exit codes and a missing binary.
  - _Requirements: 2.1, 2.4, 4.2, 4.3_

- [x] 6. Implement workspace `.kiro/` inspector and API route
  - Create `apps/api/app/kiro/specs_fs.py` and expose `GET /api/kiro/workspace` behind auth checks with strict path-traversal protection (`is_relative_to`).
  - _Requirements: 5.1, 5.2_

- [x] 7. Add unit and integration tests (`KIRO_ENGINE_MODE=mock`)
  - Test `EngineMode` fail-closed validation, `SessionRunGuard` limit enforcement, `stream-json` partial-line parsing, mock stream parity, subprocess argv construction (mocked `create_subprocess_exec`), and path-traversal rejection in `specs_fs.py`.
  - _Requirements: 1.1–5.2_

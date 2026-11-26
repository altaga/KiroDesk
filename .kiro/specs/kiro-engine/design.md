# Design — Kiro Engine (`app/kiro/`)

## Architecture Overview

`apps/api/app/kiro/` isolates all interaction with `kiro-cli` behind a uniform async streaming interface consumed by `app/router/hybrid.py` and `app/chat/turns.py`.

```text
app/kiro/
├── __init__.py
├── types.py       # EngineMode enum, KiroRunRequest, KiroProgressEvent, KiroRunResult
├── guard.py       # Per-session run counter, KIRO_MAX_RUNS_PER_SESSION, test lock
├── ndjson.py      # Resilient incremental parser for stdout stream-json / NDJSON lines
├── normalizer.py  # Stateful normalizer for kiro-cli stream-json (v2 and v3 engines)
├── mock.py        # Deterministic mock event stream matching kiro-cli schema
├── runner.py      # Async subprocess orchestrator for headless kiro-cli
└── specs_fs.py    # Path-safe reader for workspace .kiro/{steering,specs,hooks,settings}
```

## Normalized Event Envelope

Every backend (`mock`, `local`, `kiro_cli`) yields `KiroProgressEvent` records serialized onto SSE:

```json
{
  "type": "progress | tool_call | approval_required | delta | result | error",
  "mode": "mock | local | kiro_cli",
  "stage": "reading_spec | planning | tool_use | synthesizing | done",
  "tool": "read | glob | grep | patch | run | null",
  "summary": "Human-readable step summary",
  "timestamp": "2026-11-22T20:00:00Z",
  "payload": {}
}
```

## Subprocess Lifecycle (`runner.py`)

1. Validate `EngineMode`, verify binary presence + auth (`KIRO_API_KEY` or `kiro-cli whoami`), and evaluate `SessionRunGuard.acquire(session_id)` before spawning anything.
2. Resolve the read-only `--trust-tools` list from config (default: `fs_read,grep,glob`). Never emit `--trust-all-tools` or `-a`.
3. Launch `asyncio.create_subprocess_exec` with `--no-interactive --output-format stream-json --trust-workspace` (never `shell=True`), passing `KIRO_API_KEY` only when configured while preserving `HOME`/`XDG_*` for authenticated CLI sessions.
4. Read `stdout` line-by-line under `KIRO_TIMEOUT_SECONDS`, normalizing ACP `stream-json` and flat NDJSON events via `parse_ndjson_line`.
5. On timeout or cancellation, send `terminate()` -> grace period -> `kill()`.
6. Verify exit code `0`, accumulate output text, record `credits_used = 1`, and emit the final `result` event.

## Fail-Closed Error Handling

- Missing `kiro-cli` binary in `kiro_cli` mode returns `KIRO_BINARY_NOT_FOUND` (no silent fallback to paid external endpoints).
- Missing `KIRO_API_KEY` returns `KIRO_AUTH_MISSING`.
- Exceeding `KIRO_MAX_RUNS_PER_SESSION` returns `KIRO_RUN_LIMIT_REACHED` without launching a subprocess.
- Path traversal or symlink escape in `specs_fs.py` fails closed via `Path.resolve().is_relative_to(...)`.

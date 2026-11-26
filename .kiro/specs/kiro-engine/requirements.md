# Requirements — Kiro Engine (`app/kiro/`)

## Overview

The `kiro-engine` module enables `apps/api` to orchestrate engineering turns through three isolated execution backends (`mock`, `local`, and `kiro_cli`), stream real-time NDJSON progress events to the operator cockpit, inspect workspace `.kiro/` artifacts, and enforce hard per-session credit safeguards.

## Requirements

### Requirement 1: Strict Engine Mode Selection
**User Story:** As an operator, I want the edge API to run in an explicit engine mode (`mock`, `local`, or `kiro_cli`) so that development, automated tests, and low-complexity tasks never spend Kiro credits unintentionally.

#### Acceptance Criteria
1. WHEN `KIRO_ENGINE_MODE` is unset in local development, THE SYSTEM SHALL default to `mock`.
2. WHEN `KIRO_ENGINE_MODE` is set to an unrecognized value, THE SYSTEM SHALL fail closed and raise a configuration validation error at startup.
3. WHEN automated tests run under `pytest`, THE SYSTEM SHALL force `KIRO_ENGINE_MODE=mock` and prevent spawning the `kiro-cli` binary.

### Requirement 2: Headless `kiro-cli` Invocation & NDJSON Streaming
**User Story:** As an operator, I want complex tasks dispatched to headless `kiro-cli` with real-time progress visibility so I can observe specs read, tools requested, and outputs live in the desk UI.

#### Acceptance Criteria
1. WHEN a turn executes in `kiro_cli` mode, THE SYSTEM SHALL invoke `kiro-cli chat --no-interactive --output-format stream-json --trust-workspace` inside the configured workspace root without inheriting unrelated host secrets.
2. WHILE `kiro-cli` writes JSON Lines to stdout, THE SYSTEM SHALL parse each valid ACP/NDJSON line into normalized `KiroProgressEvent` payloads and emit them over the chat SSE stream.
3. IF a stdout line is malformed or plain text, THE SYSTEM SHALL buffer or ignore it safely without crashing the stream.
4. WHEN `kiro-cli` exceeds the configured execution timeout or exits non-zero, THE SYSTEM SHALL terminate the subprocess cleanly and emit a structured fail-closed error event.

### Requirement 3: Mock Engine Parity
**User Story:** As a developer, I want `mock` mode to emit realistic NDJSON progress events matching the live `kiro_cli` schema so the UI timeline, telemetry, and approval cards can be developed end-to-end with zero credit consumption.

#### Acceptance Criteria
1. WHEN a turn executes in `mock` mode, THE SYSTEM SHALL emit deterministic `KiroProgressEvent` sequences (spec discovery, tool planning, file inspection, and final response) using the identical schema as `kiro_cli` mode.
2. WHEN `mock` mode is active, THE SYSTEM SHALL record `credits_used = 0` in turn telemetry.

### Requirement 4: Per-Session Run Guard & Tool Trust Policy
**User Story:** As an operator with limited Kiro credits, I want a hard per-session run cap and strict tool permissions so runaway loops or unsafe unattended mutations cannot happen.

#### Acceptance Criteria
1. WHEN `KIRO_ENGINE_MODE=kiro_cli` and the active session reaches `KIRO_MAX_RUNS_PER_SESSION`, THE SYSTEM SHALL reject additional `kiro_cli` runs with a structured `KIRO_RUN_LIMIT_REACHED` error and suggest switching to `local` or `mock`.
2. WHEN invoking `kiro-cli`, THE SYSTEM SHALL pass an explicit `--trust-tools` allowlist for read-only inspection tools and SHALL NEVER pass `--trust-all-tools` unattended.
3. WHEN a proposed operation requires mutating workspace files or running shell commands outside the read-only allowlist, THE SYSTEM SHALL pause and emit an approval-required event for human confirmation in the cockpit.

### Requirement 5: Workspace `.kiro/` Inspector
**User Story:** As an operator, I want to browse the target workspace's `.kiro/` specs, steering docs, hooks, and MCP config directly from the desk API so I can verify what context the engine uses.

#### Acceptance Criteria
1. WHEN `GET /api/kiro/workspace` is called by an authenticated operator, THE SYSTEM SHALL return a structured tree of `.kiro/steering/`, `.kiro/specs/`, `.kiro/hooks/`, and `.kiro/settings/mcp.json` scoped strictly inside the configured workspace root.
2. IF a requested path attempts directory traversal outside `.kiro/`, THE SYSTEM SHALL reject the request with HTTP 400/403 (fail closed).

# Requirements — Hybrid Router, Guardrails, and Edge Surface

## Overview

This specification defines the hybrid routing layer (`app/router/`), safety guardrails and human-in-the-loop approvals (`app/chat/`), and edge host monitoring and file exploration (`app/edge/`) for the KiroDesk node API.

## Requirements

### Requirement 1: Hybrid Intent Routing & Credit Conservation
**User Story:** As an operator, I want lightweight prompts handled locally and heavy engineering prompts routed to `kiro_cli` (or `mock` in dev/test) so Kiro credits are conserved without manual micromanagement.

#### Acceptance Criteria
1. WHEN a caller specifies an explicit `mode_override`, THE SYSTEM SHALL select that requested mode and mark `was_manual_override = true`.
2. WHEN no override is supplied and the prompt is a short greeting, translation, or formatting request, THE SYSTEM SHALL classify `recommended_live_mode = local` and record `estimated_credits_saved = 1`.
3. WHEN no override is supplied and the prompt requests code architecture, debugging, refactoring, or spec-driven engineering, THE SYSTEM SHALL classify `recommended_live_mode = kiro_cli` and record `estimated_credits_saved = 0`.
4. WHEN `default_mode` is `mock` and no override is supplied, THE SYSTEM SHALL keep `target_mode = mock` while returning `recommended_live_mode` for routing telemetry.

### Requirement 2: Context Compression
**User Story:** As an operator, I want older conversation turns compacted before invoking remote engines so token and credit usage remains predictable.

#### Acceptance Criteria
1. WHEN total message characters exceed `max_chars`, THE SYSTEM SHALL preserve recent turns verbatim, compact older turns into a concise summary turn, and report `chars_saved > 0`.
2. WHEN total message characters are within `max_chars`, THE SYSTEM SHALL return the messages unchanged with `chars_saved = 0`.

### Requirement 3: Action Guardrails & Human-in-the-Loop Approvals
**User Story:** As an operator, I want catastrophic actions blocked immediately and mutating actions gated behind explicit approval decisions so an autonomous engine cannot damage the host.

#### Acceptance Criteria
1. WHEN an action matches catastrophic shell patterns (`rm -rf /`, `sudo`, `mkfs`, `dd if=`, `shutdown`, `reboot`, piped remote script execution `curl|bash` or `wget|sh`, or fork bombs), THE SYSTEM SHALL classify it as `blocked` and reject approval creation with HTTP `403` (`ACTION_BLOCKED`).
2. WHEN an action uses mutating tools (`patch`, `write`, `edit`, `delete`, `deploy`, `install`, `run`), THE SYSTEM SHALL classify it as `requires_approval` and create a `pending` approval request.
3. WHEN an operator submits `approved` or `rejected` for a `pending` approval request, THE SYSTEM SHALL persist the decision; IF the approval ID does not exist, THE SYSTEM SHALL fail closed with HTTP `404` (`APPROVAL_NOT_FOUND`); IF already decided, THE SYSTEM SHALL fail closed with HTTP `409` (`APPROVAL_ALREADY_DECIDED`).

### Requirement 4: Edge Node Metrics & Path-Safe Workspace Explorer
**User Story:** As an operator, I want real host telemetry and read-only file browsing inside the workspace while blocking traversal and secret files.

#### Acceptance Criteria
1. WHEN `GET /api/edge/metrics` is called by an authenticated operator, THE SYSTEM SHALL return real host OS, architecture, CPU count, Python version, and disk capacity metrics.
2. WHEN `GET /api/edge/files` or `GET /api/edge/file` receives a path escaping `workspace_root`, THE SYSTEM SHALL reject it with HTTP `403` (`INVALID_WORKSPACE_PATH`).
3. WHEN `GET /api/edge/file` targets `.env`, `.env.*`, `secrets.env`, `.git`, `.venv`, `PrivateRules`, or key/cert files (`*.pem`, `*.key`), THE SYSTEM SHALL deny access with HTTP `403` (`SENSITIVE_PATH_BLOCKED`).

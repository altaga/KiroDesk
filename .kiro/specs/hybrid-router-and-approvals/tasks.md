# Implementation Tasks — Hybrid Router, Guardrails, and Edge Surface

- [x] 1. Implement hybrid intent classifier and context compressor (`app/router/`)
  - Create `apps/api/app/router/intent.py`, `context.py`, and `routes.py` (`POST /api/router/decide`).
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2_

- [x] 2. Implement action guardrails (`app/chat/guardrails.py`)
  - Classify actions into `safe`, `requires_approval`, and `blocked` for catastrophic commands and piped remote script installs.
  - _Requirements: 3.1, 3.2_

- [x] 3. Implement human-in-the-loop approval store and API (`app/chat/approval.py`, `routes.py`)
  - Support `GET /api/approvals`, `POST /api/approvals`, and `POST /api/approvals/{approval_id}/decision` with fail-closed `403`, `404`, and `409` handling.
  - _Requirements: 3.2, 3.3_

- [x] 4. Implement real host metrics and path-safe workspace file explorer (`app/edge/`)
  - Create `monitor.py`, `files.py`, and `routes.py` blocking traversal and sensitive paths (`.env`, `.git`, `.venv`, `PrivateRules`, `secrets.env`, `*.pem`, `*.key`).
  - _Requirements: 4.1, 4.2, 4.3_

- [x] 5. Mount routers into `apps/api/app/main.py`
  - Include router, approval, and edge `APIRouter` instances cleanly.
  - _Requirements: 1.1, 3.3, 4.1_

- [x] 6. Add comprehensive unit and API integration tests
  - Create `apps/api/tests/test_router_approvals_edge.py` verifying all endpoints, guardrails, approval transitions, and security boundaries under `KIRO_ENGINE_MODE=local`.
  - _Requirements: 1.1–4.3_

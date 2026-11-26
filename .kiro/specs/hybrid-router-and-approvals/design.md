# Design — Hybrid Router, Guardrails, and Edge Surface

## Module Layout

```text
apps/api/app/
├── router/
│   ├── __init__.py
│   ├── intent.py       # RouteDecision + deterministic classify_intent
│   ├── context.py      # compress_history preserving recent turns
│   └── routes.py       # POST /api/router/decide
├── chat/
│   ├── __init__.py
│   ├── guardrails.py   # RiskLevel (safe | requires_approval | blocked) + evaluate_action
│   ├── approval.py     # Thread-safe ApprovalStore (pending -> approved | rejected)
│   └── routes.py       # GET/POST /api/approvals, POST /api/approvals/{id}/decision
└── edge/
    ├── __init__.py
    ├── monitor.py      # Real stdlib host OS/arch/CPU/disk metrics
    ├── files.py        # Path-safe workspace directory listing and bounded file read
    └── routes.py       # GET /api/edge/metrics, /api/edge/files, /api/edge/file
```

## Input Validation & Fail-Closed Contracts

- All Pydantic request DTOs enforce `ConfigDict(extra="forbid")` to reject unexpected fields (`422`).
- Every `/api/*` endpoint traverses the `Authenticate -> Authorize -> Validate` pipeline enforced by the application middleware (`require_operator` bearer verification) before body or query validation.
- Error envelopes follow `{ ok: false, error: { code, message, field, retryable }, meta: { request_id } }`.
- Expected domain error codes:
  - `ACTION_BLOCKED` (`403`)
  - `APPROVAL_NOT_FOUND` (`404`)
  - `APPROVAL_ALREADY_DECIDED` (`409`)
  - `INVALID_WORKSPACE_PATH` (`403`)
  - `SENSITIVE_PATH_BLOCKED` (`403`)
  - `WORKSPACE_FILE_NOT_FOUND` (`404`)
  - `WORKSPACE_FILE_TOO_LARGE` (`413`)

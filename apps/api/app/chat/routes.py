"""FastAPI endpoints for human-in-the-loop action approvals."""

from __future__ import annotations

from functools import lru_cache
from typing import Any, Literal

from fastapi import APIRouter, Depends, Path as ApiPath, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from app.chat.approval import ApprovalStore
from app.chat.guardrails import RiskLevel, evaluate_action
from app.kiro.routes import require_operator
from app.kiro.types import KiroEngineError


@lru_cache(maxsize=1)
def get_approval_store() -> ApprovalStore:
    """Return process-wide ApprovalStore."""
    return ApprovalStore()


router = APIRouter(
    prefix="/api/approvals",
    tags=["approvals"],
    dependencies=[Depends(require_operator)],
)


class CreateApprovalRequest(BaseModel):
    """Validated input payload to create a human approval request."""

    model_config = ConfigDict(extra="forbid")

    session_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    tool: str = Field(min_length=1, max_length=64)
    target: str = Field(min_length=1, max_length=4000)
    reason: str = Field(min_length=1, max_length=500)


class ApprovalDecisionRequest(BaseModel):
    """Validated decision payload for a pending approval request."""

    model_config = ConfigDict(extra="forbid")

    decision: Literal["approved", "rejected"]
    note: str | None = Field(default=None, max_length=500)


@router.get("")
def list_approvals(
    request: Request,
    session_id: str | None = Query(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$"),
    session_prefix: str | None = Query(default=None, pattern=r"^[A-Za-z0-9_-]{1,32}$"),
    store: ApprovalStore = Depends(get_approval_store),
) -> dict[str, Any]:
    """List approval requests, optionally narrowed to a session or an account prefix."""
    items = [
        item.model_dump()
        for item in store.list_requests(session_id=session_id, session_prefix=session_prefix)
    ]
    return {
        "ok": True,
        "data": {"approvals": items},
        "meta": {"request_id": getattr(request.state, "request_id", "")},
    }


@router.post("")
def create_approval(
    request: Request,
    body: CreateApprovalRequest,
    store: ApprovalStore = Depends(get_approval_store),
) -> dict[str, Any]:
    """Evaluate safety guardrails first and register a pending approval if allowed."""
    verdict = evaluate_action(body.tool, body.target)
    if verdict.risk == RiskLevel.BLOCKED:
        raise KiroEngineError(
            code="ACTION_BLOCKED",
            message=verdict.reason,
            status_code=403,
            field="target",
        )

    record = store.create_request(
        session_id=body.session_id,
        tool=verdict.tool,
        target=body.target,
        reason=body.reason,
        risk=verdict.risk,
    )
    return {
        "ok": True,
        "data": {"approval": record.model_dump()},
        "meta": {"request_id": getattr(request.state, "request_id", "")},
    }


@router.post("/{approval_id}/decision")
def decide_approval(
    request: Request,
    body: ApprovalDecisionRequest,
    approval_id: str = ApiPath(pattern=r"^[A-Za-z0-9_-]{1,64}$"),
    store: ApprovalStore = Depends(get_approval_store),
) -> dict[str, Any]:
    """Approve or reject a pending approval request."""
    updated = store.decide(approval_id, body.decision, note=body.note)
    return {
        "ok": True,
        "data": {"approval": updated.model_dump()},
        "meta": {"request_id": getattr(request.state, "request_id", "")},
    }

"""Thread-safe in-memory store for human-in-the-loop approval requests."""

from __future__ import annotations

import threading
import uuid
from datetime import datetime, timezone
from enum import Enum
from typing import Literal

from pydantic import BaseModel

from app.chat.guardrails import RiskLevel
from app.kiro.types import KiroEngineError


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class ApprovalStatus(str, Enum):
    """Lifecycle states for an operator approval request."""

    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"


class ApprovalRecord(BaseModel):
    """Tracked approval request awaiting or holding an operator decision."""

    id: str
    session_id: str
    tool: str
    target: str
    reason: str
    risk: RiskLevel
    status: ApprovalStatus
    created_at: str
    decided_at: str | None = None
    decision_note: str | None = None


class ApprovalStore:
    """Thread-safe approval registry with strict pending-only transitions."""

    def __init__(self) -> None:
        self._records: dict[str, ApprovalRecord] = {}
        self._lock = threading.Lock()

    def create_request(
        self,
        *,
        session_id: str,
        tool: str,
        target: str,
        reason: str,
        risk: RiskLevel,
    ) -> ApprovalRecord:
        """Create and store a new pending approval record."""
        record = ApprovalRecord(
            id=uuid.uuid4().hex[:12],
            session_id=session_id,
            tool=tool,
            target=target,
            reason=reason,
            risk=risk,
            status=ApprovalStatus.PENDING,
            created_at=_utc_now(),
        )
        with self._lock:
            self._records[record.id] = record
        return record

    def list_requests(
        self,
        *,
        session_id: str | None = None,
        session_prefix: str | None = None,
    ) -> list[ApprovalRecord]:
        """Return stored approval requests, optionally filtered by session."""
        with self._lock:
            items = list(self._records.values())
        if session_id is not None:
            items = [item for item in items if item.session_id == session_id]
        if session_prefix is not None:
            items = [item for item in items if item.session_id.startswith(session_prefix)]
        return items

    def decide(
        self,
        approval_id: str,
        decision: Literal["approved", "rejected"],
        *,
        note: str | None = None,
    ) -> ApprovalRecord:
        """Transition a pending approval request to approved or rejected (fail closed)."""
        with self._lock:
            record = self._records.get(approval_id)
            if record is None:
                raise KiroEngineError(
                    code="APPROVAL_NOT_FOUND",
                    message="Approval request was not found.",
                    status_code=404,
                    field="approval_id",
                )
            if record.status != ApprovalStatus.PENDING:
                raise KiroEngineError(
                    code="APPROVAL_ALREADY_DECIDED",
                    message=f"Approval request is already '{record.status.value}'.",
                    status_code=409,
                    field="approval_id",
                )

            updated = record.model_copy(
                update={
                    "status": ApprovalStatus(decision),
                    "decided_at": _utc_now(),
                    "decision_note": note,
                }
            )
            self._records[approval_id] = updated
            return updated

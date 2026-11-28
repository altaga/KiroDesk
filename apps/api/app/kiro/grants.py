"""Server-side approval grants that bind an operator approval to the exact prompt Kiro raised.

A run that stops on a tool-approval prompt records a grant. A follow-up run may only trust
that tool if it presents the same scoped session and Kiro session, once, before the grant
expires. The store lives in memory: a restart clears it, which fails closed.
"""

from __future__ import annotations

import secrets
import threading
import time
from dataclasses import dataclass

from app.kiro.types import KiroEngineError

GRANT_TTL_SECONDS = 30 * 60
_MAX_GRANTS = 2000


@dataclass
class ApprovalGrant:
    id: str
    session_id: str
    kiro_session_id: str | None
    token: str
    expires_at: float
    used: bool = False


class ApprovalGrantStore:
    """Thread-safe registry of single-use approval grants."""

    def __init__(self, ttl_seconds: int = GRANT_TTL_SECONDS) -> None:
        self._ttl = ttl_seconds
        self._grants: dict[str, ApprovalGrant] = {}
        self._lock = threading.Lock()

    def issue(self, *, session_id: str, kiro_session_id: str | None, token: str) -> ApprovalGrant:
        """Record a grant for a prompt the operator has not answered yet."""
        now = time.monotonic()
        grant = ApprovalGrant(
            id=secrets.token_hex(8),
            session_id=session_id,
            kiro_session_id=kiro_session_id,
            token=token,
            expires_at=now + self._ttl,
        )
        with self._lock:
            self._prune(now)
            self._grants[grant.id] = grant
        return grant

    def consume(self, *, session_id: str, resume_id: str | None, tokens: list[str]) -> None:
        """Mark one matching grant per token as used, or raise without consuming anything."""
        if not tokens:
            return
        now = time.monotonic()
        with self._lock:
            self._prune(now)
            chosen: list[ApprovalGrant] = []
            for token in tokens:
                match = next(
                    (
                        grant
                        for grant in self._grants.values()
                        if not grant.used
                        and grant not in chosen
                        and grant.token == token
                        and grant.session_id == session_id
                        and grant.kiro_session_id is not None
                        and grant.kiro_session_id == resume_id
                    ),
                    None,
                )
                if match is None:
                    raise KiroEngineError(
                        code="APPROVAL_NOT_GRANTED",
                        message="This approval does not match a pending request from Kiro. Run the task again and approve the new request.",
                        status_code=403,
                        field="approve_tools",
                    )
                chosen.append(match)
            for grant in chosen:
                grant.used = True

    def _prune(self, now: float) -> None:
        expired = [key for key, grant in self._grants.items() if grant.expires_at <= now or grant.used]
        for key in expired:
            del self._grants[key]
        if len(self._grants) > _MAX_GRANTS:
            oldest = sorted(self._grants.values(), key=lambda grant: grant.expires_at)
            for grant in oldest[: len(self._grants) - _MAX_GRANTS]:
                del self._grants[grant.id]

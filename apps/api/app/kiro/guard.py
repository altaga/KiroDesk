"""Per-session run budget enforcement and test-mode safety lock."""

from __future__ import annotations

import os
import threading

from app.kiro.types import EngineMode, KiroEngineError


def is_test_environment() -> bool:
    """Return True when executing inside an automated pytest session."""
    return bool(os.environ.get("PYTEST_CURRENT_TEST"))


class SessionRunGuard:
    """Enforces per-session run caps and prevents live CLI execution during tests."""

    def __init__(self, max_runs_per_session: int) -> None:
        if max_runs_per_session < 1:
            raise ValueError("max_runs_per_session must be at least 1.")
        self._max_runs = max_runs_per_session
        self._counts: dict[str, int] = {}
        self._lock = threading.Lock()

    @property
    def max_runs_per_session(self) -> int:
        """Return configured maximum live kiro_cli runs per session."""
        return self._max_runs

    def used(self, session_id: str) -> int:
        """Return number of live runs recorded for the given session."""
        with self._lock:
            return self._counts.get(session_id, 0)

    def remaining(self, session_id: str) -> int:
        """Return remaining live runs allowed for the given session."""
        with self._lock:
            return max(0, self._max_runs - self._counts.get(session_id, 0))

    def acquire(
        self,
        session_id: str,
        mode: EngineMode,
        *,
        allow_live_in_tests: bool = False,
    ) -> int:
        """Reserve one run slot when operating in kiro_cli mode."""
        if mode != EngineMode.KIRO_CLI:
            return 0

        if is_test_environment() and not allow_live_in_tests:
            raise KiroEngineError(
                code="KIRO_TEST_LOCK",
                message="Live kiro-cli execution is blocked during automated tests; use mock mode.",
                status_code=403,
            )

        with self._lock:
            current = self._counts.get(session_id, 0)
            if current >= self._max_runs:
                raise KiroEngineError(
                    code="KIRO_RUN_LIMIT_REACHED",
                    message=(
                        f"Session limit of {self._max_runs} kiro_cli runs reached; "
                        "switch to local or mock mode."
                    ),
                    status_code=429,
                    retryable=False,
                )
            updated = current + 1
            self._counts[session_id] = updated
            return updated

"""Run budget enforcement (per session and per account per day) and the test-mode safety lock."""

from __future__ import annotations

import json
import os
import re
import threading
from datetime import datetime, timezone
from pathlib import Path

from app.kiro.types import EngineMode, KiroEngineError

# Session ids scoped by the BFF start with `u<account id prefix>_`; anything else is one bucket.
_ACCOUNT_PREFIX = re.compile(r"^(u[A-Za-z0-9]{1,12}_)")
_DIRECT_ACCOUNT = "direct"
_MAX_TRACKED_SESSIONS = 5000


def is_test_environment() -> bool:
    """Return True when executing inside an automated pytest session."""
    return bool(os.environ.get("PYTEST_CURRENT_TEST"))


def account_of(session_id: str) -> str:
    match = _ACCOUNT_PREFIX.match(session_id)
    return match.group(1) if match else _DIRECT_ACCOUNT


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class SessionRunGuard:
    """Caps live kiro_cli runs per session and per account per day.

    With `state_path`, counts are saved to disk after every run, so restarting the edge API does
    not reset them, and rotating session ids does not get around the daily account cap.
    """

    def __init__(
        self,
        max_runs_per_session: int,
        *,
        max_runs_per_day: int | None = None,
        state_path: Path | None = None,
    ) -> None:
        if max_runs_per_session < 1:
            raise ValueError("max_runs_per_session must be at least 1.")
        if max_runs_per_day is not None and max_runs_per_day < 1:
            raise ValueError("max_runs_per_day must be at least 1.")
        self._max_runs = max_runs_per_session
        self._max_day = max_runs_per_day
        self._state_path = state_path
        self._counts: dict[str, int] = {}
        self._daily: dict[str, int] = {}
        self._lock = threading.Lock()
        self._load()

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
            left = self._max_runs - self._counts.get(session_id, 0)
            if self._max_day is not None:
                left = min(left, self._max_day - self._daily.get(self._day_key(session_id), 0))
            return max(0, left)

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
                message="Live kiro-cli execution is blocked during automated tests; use local mode.",
                status_code=403,
            )

        with self._lock:
            current = self._counts.get(session_id, 0)
            if current >= self._max_runs:
                raise KiroEngineError(
                    code="KIRO_RUN_LIMIT_REACHED",
                    message=(
                        f"Session limit of {self._max_runs} kiro_cli runs reached; "
                        "switch to local mode."
                    ),
                    status_code=429,
                    retryable=False,
                )
            day_key = self._day_key(session_id)
            if self._max_day is not None and self._daily.get(day_key, 0) >= self._max_day:
                raise KiroEngineError(
                    code="KIRO_DAILY_LIMIT_REACHED",
                    message=f"Daily limit of {self._max_day} Kiro runs reached for this account; try again tomorrow (UTC).",
                    status_code=429,
                    retryable=False,
                )
            updated = current + 1
            self._counts[session_id] = updated
            self._daily[day_key] = self._daily.get(day_key, 0) + 1
            self._save()
            return updated

    def _day_key(self, session_id: str) -> str:
        return f"{account_of(session_id)}|{_today()}"

    def _load(self) -> None:
        if self._state_path is None or not self._state_path.is_file():
            return
        try:
            data = json.loads(self._state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return  # A damaged file starts the counts again; the credit limit still applies.
        sessions = data.get("sessions") if isinstance(data, dict) else None
        daily = data.get("daily") if isinstance(data, dict) else None
        if isinstance(sessions, dict):
            self._counts = {str(k): int(v) for k, v in sessions.items() if isinstance(v, int) and v >= 0}
        if isinstance(daily, dict):
            today = _today()
            self._daily = {
                str(k): int(v)
                for k, v in daily.items()
                if isinstance(v, int) and v >= 0 and str(k).endswith(f"|{today}")
            }

    def _save(self) -> None:
        if self._state_path is None:
            return
        today = _today()
        self._daily = {k: v for k, v in self._daily.items() if k.endswith(f"|{today}")}
        if len(self._counts) > _MAX_TRACKED_SESSIONS:
            # Keep the most used sessions; old ones only lose their per-session count.
            keep = sorted(self._counts.items(), key=lambda item: item[1], reverse=True)[:_MAX_TRACKED_SESSIONS]
            self._counts = dict(keep)
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._state_path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"sessions": self._counts, "daily": self._daily}), encoding="utf-8")
            os.replace(tmp, self._state_path)
        except OSError:
            pass  # Counting still works in memory; the monthly credit limit is enforced in the cloud.

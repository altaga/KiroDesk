"""Run caps are off by default (like Kiro: only the account's credits limit usage); optional caps still work."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.config import Settings
from app.kiro.guard import SessionRunGuard
from app.kiro.types import EngineMode, KiroEngineError


def test_default_settings_have_no_run_caps() -> None:
    settings = Settings(_env_file=None)
    assert settings.kiro_max_runs_per_session == 0
    assert settings.kiro_max_runs_per_day == 0


def test_no_cap_counts_runs_but_never_blocks(tmp_path: Path) -> None:
    guard = SessionRunGuard(0, max_runs_per_day=0, state_path=tmp_path / "rg.json")
    for n in range(1, 251):
        assert guard.acquire("u1_chat", EngineMode.KIRO_CLI, allow_live_in_tests=True) == n
    assert guard.used("u1_chat") == 250
    assert guard.remaining("u1_chat") is None
    assert guard.max_runs_per_session == 0


def test_optional_caps_still_apply() -> None:
    guard = SessionRunGuard(2, max_runs_per_day=0)
    guard.acquire("u1_a", EngineMode.KIRO_CLI, allow_live_in_tests=True)
    guard.acquire("u1_a", EngineMode.KIRO_CLI, allow_live_in_tests=True)
    assert guard.remaining("u1_a") == 0
    with pytest.raises(KiroEngineError) as exc:
        guard.acquire("u1_a", EngineMode.KIRO_CLI, allow_live_in_tests=True)
    assert exc.value.code == "KIRO_RUN_LIMIT_REACHED"


def test_test_lock_still_applies_without_caps() -> None:
    guard = SessionRunGuard(0)
    with pytest.raises(KiroEngineError) as exc:
        guard.acquire("u1_a", EngineMode.KIRO_CLI)
    assert exc.value.code == "KIRO_TEST_LOCK"


def test_negative_caps_are_rejected() -> None:
    with pytest.raises(ValueError):
        SessionRunGuard(-1)

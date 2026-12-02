"""Shared pytest configuration forcing zero-credit local engine defaults."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from app.chat.routes import get_approval_store
from app.config import get_settings
from app.kiro.kiro_login import get_login_manager
from app.kiro.routes import get_grant_store, get_run_guard


@pytest.fixture(autouse=True)
def force_local_engine_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    """Ensure automated tests always default to local mode and never spend Kiro credits."""
    monkeypatch.setenv("KIRO_ENGINE_MODE", "local")
    monkeypatch.setenv("KIRODESK_LOCAL_INFERENCE", "on")
    monkeypatch.setenv("KIRODESK_DB_PATH", str(tmp_path / "kirodesk-test.db"))
    # Most tests use bare temporary workspaces; the guard-hook requirement is tested explicitly.
    monkeypatch.setenv("KIRO_REQUIRE_GUARD_HOOKS", "false")
    get_settings.cache_clear()
    get_run_guard.cache_clear()
    get_grant_store.cache_clear()
    get_approval_store.cache_clear()
    get_login_manager.cache_clear()
    yield
    get_settings.cache_clear()
    get_run_guard.cache_clear()
    get_grant_store.cache_clear()
    get_approval_store.cache_clear()

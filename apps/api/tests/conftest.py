"""Shared pytest configuration forcing zero-credit mock engine defaults."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from app.chat.routes import get_approval_store
from app.config import get_settings
from app.kiro.routes import get_run_guard


@pytest.fixture(autouse=True)
def force_mock_engine_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    """Ensure automated tests always default to mock mode and never spend Kiro credits."""
    monkeypatch.setenv("KIRO_ENGINE_MODE", "mock")
    monkeypatch.setenv("KIRODESK_DB_PATH", str(tmp_path / "kirodesk-test.db"))
    get_settings.cache_clear()
    get_run_guard.cache_clear()
    get_approval_store.cache_clear()
    yield
    get_settings.cache_clear()
    get_run_guard.cache_clear()
    get_approval_store.cache_clear()

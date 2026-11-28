"""Approval listings can be narrowed to one account's sessions via a session prefix."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.kiro.guard import SessionRunGuard
from app.kiro.routes import get_run_guard
from app.kiro.types import EngineMode
from app.main import create_app


def test_listing_by_session_prefix_isolates_accounts(tmp_path: Path) -> None:
    app = create_app()
    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.LOCAL,
        kiro_workspace_root=tmp_path,
        kirodesk_operator_token="op-secret-token",
    )
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_run_guard] = lambda: SessionRunGuard(max_runs_per_session=3)
    client = TestClient(app)
    auth = {"Authorization": "Bearer op-secret-token"}

    for session in ("uaaaaaaaaaaaa_chat1", "ubbbbbbbbbbbb_chat1"):
        res = client.post(
            "/api/approvals",
            headers=auth,
            json={"session_id": session, "tool": "patch", "target": "apps/api/x.py", "reason": "edit"},
        )
        assert res.status_code == 200

    everyone = client.get("/api/approvals", headers=auth).json()["data"]["approvals"]
    assert len(everyone) == 2  # unscoped listing is an operator-only view; the BFF never allows it

    mine = client.get("/api/approvals?session_prefix=uaaaaaaaaaaaa_", headers=auth).json()["data"]["approvals"]
    assert [a["session_id"] for a in mine] == ["uaaaaaaaaaaaa_chat1"]
    assert client.get("/api/approvals?session_prefix=unknown_", headers=auth).json()["data"]["approvals"] == []
    assert client.get("/api/approvals?session_prefix=bad%20prefix", headers=auth).status_code == 422

"""Tests for per-board projects: listing, strict resolution, creation, and project-scoped routes."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.kiro.guard import SessionRunGuard
from app.kiro.projects import create_project, list_projects, resolve_project_root
from app.kiro.routes import get_run_guard
from app.kiro.runner import KiroRunner
from app.kiro.types import EngineMode, KiroEngineError, KiroRunRequest
from app.main import create_app


def _board(tmp_path: Path, with_root: bool = True) -> Settings:
    default = tmp_path / "default-ws"
    (default / ".kiro" / "settings").mkdir(parents=True)
    (default / "apps" / "board-mcp").mkdir(parents=True)
    (default / "apps" / "board-mcp" / "server.py").write_text("# mcp", encoding="utf-8")
    (default / ".kiro" / "settings" / "mcp.json").write_text(
        json.dumps({"mcpServers": {"board": {"command": "python3", "args": ["apps/board-mcp/server.py"]}}}),
        encoding="utf-8",
    )
    projects = tmp_path / "projects"
    return Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.MOCK,
        kiro_workspace_root=default,
        kirodesk_projects_root=projects if with_root else None,
        kirodesk_operator_token="op-secret-token",
    )


def test_listing_shows_default_first_and_ignores_unsafe_entries(tmp_path: Path) -> None:
    settings = _board(tmp_path)
    root = settings.kirodesk_projects_root
    assert root is not None
    (root / "alpha").mkdir(parents=True)
    (root / "alpha" / ".kiro").mkdir()
    (root / "beta-2").mkdir()
    (root / "Bad Name").mkdir()
    (root / ".hidden").mkdir()
    (root / "afile.txt").write_text("x", encoding="utf-8")

    projects = list_projects(settings)
    assert [p["id"] for p in projects] == ["default", "alpha", "beta-2"]
    assert projects[0]["is_default"] is True
    assert {p["id"]: p["has_kiro"] for p in projects}["alpha"] is True

    assert [p["id"] for p in list_projects(_board(tmp_path / "other", with_root=False))] == ["default"]


def test_resolution_is_strict_and_fail_closed(tmp_path: Path) -> None:
    settings = _board(tmp_path)
    root = settings.kirodesk_projects_root
    assert root is not None
    (root / "alpha").mkdir(parents=True)

    assert resolve_project_root(settings, None) == settings.kiro_workspace_root.resolve()
    assert resolve_project_root(settings, "default") == settings.kiro_workspace_root.resolve()
    assert resolve_project_root(settings, "alpha") == (root / "alpha").resolve()

    for bad in ("../default-ws", "a/b", "ALPHA", "ghost", "", "alpha/../alpha", "..", "alpha\\x"):
        with pytest.raises(KiroEngineError) as exc:
            resolve_project_root(settings, bad)
        assert exc.value.code == "PROJECT_NOT_FOUND" and exc.value.status_code == 404

    outside = tmp_path / "outside"
    outside.mkdir()
    link = root / "escape"
    try:
        link.symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks need elevated privileges on this platform")
    with pytest.raises(KiroEngineError):
        resolve_project_root(settings, "escape")
    assert "escape" not in [p["id"] for p in list_projects(settings)]


def test_create_project_builds_a_skeleton_and_validates(tmp_path: Path) -> None:
    settings = _board(tmp_path)
    created = create_project(settings, "my-app")
    assert created["id"] == "my-app"
    base = settings.kirodesk_projects_root / "my-app" / ".kiro"  # type: ignore[operator]
    assert (base / "steering" / "product.md").read_text(encoding="utf-8").startswith("---")
    for sub in ("specs", "agents", "hooks", "settings"):
        assert (base / sub).is_dir()

    for bad, code in (("default", "INVALID_PROJECT_NAME"), ("Upper", "INVALID_PROJECT_NAME"), ("a", "INVALID_PROJECT_NAME"), ("../x", "INVALID_PROJECT_NAME"), ("my-app", "PROJECT_EXISTS")):
        with pytest.raises(KiroEngineError) as exc:
            create_project(settings, bad)
        assert exc.value.code == code

    with pytest.raises(KiroEngineError) as disabled:
        create_project(_board(tmp_path / "x", with_root=False), "fine-name")
    assert disabled.value.code == "PROJECTS_DISABLED"


def test_project_scoped_routes_agents_catalog_and_workspace(tmp_path: Path) -> None:
    settings = _board(tmp_path)
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_run_guard] = lambda: SessionRunGuard(max_runs_per_session=3)
    client = TestClient(app)
    auth = {"Authorization": "Bearer op-secret-token"}

    assert client.post("/api/kiro/projects", json={"name": "my-app"}).status_code == 401
    listing = client.get("/api/kiro/projects", headers=auth).json()["data"]
    assert listing["can_create"] is True and [p["id"] for p in listing["projects"]] == ["default"]

    created = client.post("/api/kiro/projects", headers=auth, json={"name": "my-app"})
    assert created.status_code == 201
    assert client.post("/api/kiro/projects", headers=auth, json={"name": "my-app"}).status_code == 409
    assert client.post("/api/kiro/projects", headers=auth, json={"name": "BAD"}).status_code == 422
    assert client.post("/api/kiro/projects", headers=auth, json={"name": "x-y", "extra": 1}).status_code == 422

    put = client.put(
        "/api/kiro/agents/reviewer?project=my-app",
        headers=auth,
        json={"description": "Reviews", "tools": ["read", "shell"], "mcp_servers": ["board"]},
    )
    assert put.status_code == 200
    saved = json.loads((settings.kirodesk_projects_root / "my-app" / ".kiro" / "agents" / "reviewer.json").read_text(encoding="utf-8"))  # type: ignore[operator]
    assert "shell" not in saved["allowedTools"] and "@board" in saved["allowedTools"]
    assert Path(saved["mcpServers"]["board"]["args"][0]).is_absolute()  # works from any project directory

    assert not (settings.kiro_workspace_root / ".kiro" / "agents" / "reviewer.json").exists()  # default workspace untouched
    default_caps = client.get("/api/kiro/capabilities", headers=auth).json()["data"]
    project_caps = client.get("/api/kiro/capabilities?project=my-app", headers=auth).json()["data"]
    assert all(a["name"] != "reviewer" for a in default_caps["agents"])
    assert any(a["name"] == "reviewer" for a in project_caps["agents"])
    for server in project_caps["mcp_catalog"]:
        assert not any(arg.startswith(("/", "C:", "\\")) for arg in server["args"])  # host paths are never exposed

    ws = client.get("/api/kiro/workspace?project=my-app", headers=auth).json()["data"]
    assert [s["name"] for s in ws["steering"]] == ["product.md"]

    assert client.get("/api/kiro/workspace?project=ghost", headers=auth).status_code == 404
    assert client.get("/api/kiro/workspace?project=..%2Fx", headers=auth).status_code == 422
    assert client.delete("/api/kiro/agents/reviewer?project=my-app", headers=auth).status_code == 200


@pytest.mark.asyncio
async def test_runner_executes_inside_the_selected_project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _board(tmp_path)
    settings = settings.model_copy(update={"kiro_engine_mode": EngineMode.KIRO_CLI})
    create_project(settings, "my-app")
    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: True)

    seen: dict[str, object] = {}

    class _Out:
        async def readline(self) -> bytes:
            return b""

    class _Proc:
        returncode = 0
        stdout = _Out()

        def terminate(self) -> None:
            pass

        def kill(self) -> None:
            pass

        async def wait(self) -> int:
            return 0

    async def fake_exec(*argv: str, **kwargs: object) -> _Proc:
        seen["cwd"] = kwargs.get("cwd")
        return _Proc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", AsyncMock(side_effect=fake_exec))
    runner = KiroRunner(settings, SessionRunGuard(max_runs_per_session=3))

    _ = [e async for e in runner.start_stream(KiroRunRequest(session_id="s", prompt="hi", project="my-app", mode_override=EngineMode.KIRO_CLI), allow_live_in_tests=True)]
    assert Path(str(seen["cwd"])) == (settings.kirodesk_projects_root / "my-app").resolve()  # type: ignore[operator]

    _ = [e async for e in runner.start_stream(KiroRunRequest(session_id="s2", prompt="hi", mode_override=EngineMode.KIRO_CLI), allow_live_in_tests=True)]
    assert Path(str(seen["cwd"])) == settings.kiro_workspace_root.resolve()

    with pytest.raises(KiroEngineError):
        runner.start_stream(KiroRunRequest(session_id="s3", prompt="hi", project="ghost", mode_override=EngineMode.KIRO_CLI), allow_live_in_tests=True)

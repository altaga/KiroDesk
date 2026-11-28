"""Tests for editable agents, the MCP catalog and per-chat generated agents."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.kiro.agent_admin import (
    AgentSpec,
    delete_agent,
    ensure_generated_agent,
    load_mcp_catalog,
    read_agent,
    save_agent,
)
from app.kiro.agents import list_agents
from app.kiro.guard import SessionRunGuard
from app.kiro.routes import get_run_guard
from app.kiro.runner import KiroRunner
from app.kiro.types import EngineMode, KiroEngineError, KiroRunRequest
from app.main import create_app


def _workspace(root: Path) -> Path:
    settings_dir = root / ".kiro" / "settings"
    settings_dir.mkdir(parents=True)
    (settings_dir / "mcp.json").write_text(
        json.dumps(
            {
                "mcpServers": {
                    "board": {"command": "python3", "args": ["apps/board-mcp/server.py"]},
                    "docs": {"command": "python3", "args": ["docs.py"]},
                    "off": {"command": "x", "disabled": True},
                    "../bad": {"command": "x"},
                }
            }
        ),
        encoding="utf-8",
    )
    return root


def test_catalog_only_exposes_enabled_valid_servers(tmp_path: Path) -> None:
    _workspace(tmp_path)
    assert sorted(load_mcp_catalog(tmp_path)) == ["board", "docs"]


def test_save_agent_never_grants_unattended_write_or_shell(tmp_path: Path) -> None:
    _workspace(tmp_path)
    spec = AgentSpec(
        description="Reviewer",
        prompt="Be strict.",
        tools=["read", "grep", "write", "shell", "thinking"],
        mcp_servers=["board"],
    )
    info = save_agent(tmp_path, "reviewer", spec)
    assert info["tools"] == ["read", "grep", "write", "shell", "thinking"]
    assert info["mcp_servers"] == ["board"]

    doc = json.loads((tmp_path / ".kiro" / "agents" / "reviewer.json").read_text(encoding="utf-8"))
    assert "write" in doc["tools"] and "shell" in doc["tools"]
    assert "write" not in doc["allowedTools"] and "shell" not in doc["allowedTools"]
    assert set(doc["allowedTools"]) == {"read", "grep", "thinking", "@board"}
    assert doc["includeMcpJson"] is False
    assert doc["mcpServers"]["board"]["command"] == "python3"  # copied from the catalog, not caller input
    assert [a["name"] for a in list_agents(tmp_path) if not a["builtin"]] == ["reviewer"]

    delete_agent(tmp_path, "reviewer")
    with pytest.raises(KiroEngineError) as gone:
        read_agent(tmp_path, "reviewer")
    assert gone.value.status_code == 404


def test_agent_input_is_validated_fail_closed(tmp_path: Path) -> None:
    _workspace(tmp_path)
    for bad in ("../escape", "Upper", "kiro_default", "kd-gen-abc", "a", "has space", "x" * 41):
        with pytest.raises(KiroEngineError) as exc:
            save_agent(tmp_path, bad, AgentSpec())
        assert exc.value.code == "INVALID_AGENT_NAME"

    with pytest.raises(ValidationError):
        AgentSpec(allowedTools=["write"])  # type: ignore[call-arg]  # mass assignment rejected
    with pytest.raises(ValidationError):
        AgentSpec(tools=["rm"])  # type: ignore[list-item]
    with pytest.raises(ValidationError):
        AgentSpec(mcp_servers=["../x"])

    with pytest.raises(KiroEngineError) as unknown:
        save_agent(tmp_path, "good-name", AgentSpec(mcp_servers=["not-in-catalog"]))
    assert unknown.value.code == "UNKNOWN_MCP_SERVER"
    assert not (tmp_path / ".kiro" / "agents" / "good-name.json").exists()


def test_generated_agent_is_idempotent_read_only_and_cleans_up(tmp_path: Path) -> None:
    _workspace(tmp_path)
    save_agent(tmp_path, "base-ops", AgentSpec(prompt="Ops.", tools=["read", "write"], mcp_servers=["docs"]))

    name1, info1 = ensure_generated_agent(tmp_path, "base-ops", ["board"])
    name2, _ = ensure_generated_agent(tmp_path, "base-ops", ["board"])
    assert name1 == name2 and name1.startswith("kd-gen-")
    assert info1["mcp_servers"] == ["docs", "board"]
    assert "write" not in info1["allowed_tools"] and "@board" in info1["allowed_tools"]

    doc = json.loads((tmp_path / ".kiro" / "agents" / f"{name1}.json").read_text(encoding="utf-8"))
    assert doc["prompt"] == "Ops."
    assert "write" in doc["tools"] and "write" not in doc["allowedTools"]
    assert all(a["name"] != name1 for a in list_agents(tmp_path))  # hidden from the UI list

    other, _ = ensure_generated_agent(tmp_path, None, ["board"])
    assert other != name1
    old = tmp_path / ".kiro" / "agents" / f"{name1}.json"
    stale_time = time.time() - 3 * 24 * 3600
    os.utime(old, (stale_time, stale_time))
    ensure_generated_agent(tmp_path, None, ["docs"])
    assert not old.exists()

    with pytest.raises(KiroEngineError):
        ensure_generated_agent(tmp_path, None, ["ghost"])


def test_runner_launches_generated_agent_for_chat_mcp_selection(tmp_path: Path) -> None:
    _workspace(tmp_path)
    settings = Settings(_env_file=None, kiro_engine_mode=EngineMode.KIRO_CLI, kiro_workspace_root=tmp_path)
    runner = KiroRunner(settings, SessionRunGuard(max_runs_per_session=3))

    req = KiroRunRequest(session_id="s", prompt="hi", mcp_servers=["board", "board"])
    assert req.mcp_servers == ["board"]
    name, info = runner._effective_agent(req)
    assert name is not None and name.startswith("kd-gen-")
    assert runner._resolve_trust_tools(req) is None  # agent allow-list governs until the operator approves

    approved = KiroRunRequest(session_id="s", prompt="hi", mcp_servers=["board"], approve_tools=["fs_write"])
    trust = runner._resolve_trust_tools(approved)
    assert trust is not None and "@board" in trust and "fs_write" in trust

    with pytest.raises(ValidationError):
        KiroRunRequest(session_id="s", prompt="hi", mcp_servers=["a b"])


def test_agent_routes_require_auth_and_reject_unexpected_fields(tmp_path: Path) -> None:
    _workspace(tmp_path)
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

    assert client.put("/api/kiro/agents/qa-bot", json={}).status_code == 401
    assert client.get("/api/kiro/mcp/catalog").status_code == 401

    catalog = client.get("/api/kiro/mcp/catalog", headers=auth).json()["data"]["servers"]
    assert [s["name"] for s in catalog] == ["board", "docs"]

    created = client.put(
        "/api/kiro/agents/qa-bot",
        headers=auth,
        json={"description": "QA", "prompt": "Test.", "tools": ["read", "shell"], "mcp_servers": ["board"]},
    )
    assert created.status_code == 200
    assert created.json()["data"]["mcp_servers"] == ["board"]

    forged = client.put("/api/kiro/agents/qa-bot", headers=auth, json={"allowedTools": ["shell"]})
    assert forged.status_code == 422

    assert client.put("/api/kiro/agents/kiro_default", headers=auth, json={}).status_code == 422
    assert client.get("/api/kiro/agents/qa-bot", headers=auth).json()["data"]["tools"] == ["read", "shell"]

    caps = client.get("/api/kiro/capabilities", headers=auth).json()["data"]
    assert caps["agent_tools"]["needs_approval"] == ["write", "shell"]
    assert any(a["name"] == "qa-bot" for a in caps["agents"])
    assert caps["mcp_catalog"][0]["name"] == "board"

    assert client.delete("/api/kiro/agents/qa-bot", headers=auth).status_code == 200
    assert client.delete("/api/kiro/agents/qa-bot", headers=auth).status_code == 404

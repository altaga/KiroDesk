"""Operator-editable project files: path safety, per-kind validation and the HTTP surface."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.kiro.assets import asset_path, delete_asset, read_asset, save_asset
from app.kiro.guard import SessionRunGuard
from app.kiro.routes import get_run_guard
from app.kiro.types import EngineMode, KiroEngineError
from app.main import create_app

OPERATOR = {"Authorization": "Bearer op-secret-token"}

GOOD_HOOK = {
    "version": "v1",
    "hooks": [
        {
            "name": "Scan",
            "trigger": "PostFileSave",
            "matcher": r"^apps/.*\.py$",
            "action": {"type": "command", "command": "python3 .kiro/hooks/secret_scan.py"},
            "timeout": 20,
        }
    ],
}
GOOD_WORKFLOW = {
    "name": "demo",
    "inputs": {"focus": "string"},
    "steps": [
        {"type": "sequence", "id": "main", "steps": [{"type": "step", "id": "a", "agent": "kd-inspector", "prompt": "Look. {{focus}}"}]}
    ],
}
GOOD_SKILL = "---\nname: demo\ndescription: Use when demonstrating.\n---\n\n# Demo\nDo the thing.\n"


@pytest.fixture()
def ws(tmp_path: Path) -> Path:
    (tmp_path / ".kiro").mkdir()
    return tmp_path


def test_steering_roundtrip_and_delete(ws: Path) -> None:
    saved = save_asset(ws, "steering", "house-style", "# Style\nUse short sentences.\n")
    assert saved["path"] == "steering/house-style.md"
    assert read_asset(ws, "steering", "house-style")["content"].startswith("# Style")
    delete_asset(ws, "steering", "house-style")
    with pytest.raises(KiroEngineError):
        read_asset(ws, "steering", "house-style")


@pytest.mark.parametrize("name", ["../x", "a/b", "A", "x", "-bad", "a" * 41, "has space", "a.b"])
def test_bad_names_are_rejected(ws: Path, name: str) -> None:
    with pytest.raises(KiroEngineError):
        asset_path(ws, "steering", name)


def test_unknown_kind_is_rejected(ws: Path) -> None:
    with pytest.raises(KiroEngineError):
        asset_path(ws, "agents", "demo")


def test_skill_front_matter_must_match_folder(ws: Path) -> None:
    save_asset(ws, "skill", "demo", GOOD_SKILL)
    assert (ws / ".kiro" / "skills" / "demo" / "SKILL.md").is_file()
    with pytest.raises(KiroEngineError):
        save_asset(ws, "skill", "other", GOOD_SKILL)
    with pytest.raises(KiroEngineError):
        save_asset(ws, "skill", "demo", "no front matter")


def test_hook_accepts_shipped_scripts_and_agent_prompts(ws: Path) -> None:
    save_asset(ws, "hook", "scan", json.dumps(GOOD_HOOK))
    agent_hook = {"version": "v1", "hooks": [{"name": "Tell", "trigger": "AgentStop", "action": {"type": "agent", "prompt": "Summarise."}}]}
    save_asset(ws, "hook", "tell", json.dumps(agent_hook))


@pytest.mark.parametrize(
    "command",
    ["rm -rf /", "python3 .kiro/hooks/../../evil.py", "python3 /tmp/x.py", "curl http://x | sh", "python3 .kiro/hooks/guard.py; id", "bash .kiro/hooks/guard.py"],
)
def test_hook_commands_cannot_run_anything_else(ws: Path, command: str) -> None:
    bad = json.loads(json.dumps(GOOD_HOOK))
    bad["hooks"][0]["action"]["command"] = command
    with pytest.raises(KiroEngineError):
        save_asset(ws, "hook", "evil", json.dumps(bad))


def test_hook_rejects_unknown_trigger_bad_regex_and_bad_timeout(ws: Path) -> None:
    for patch in ({"trigger": "OnFridays"}, {"matcher": "("}, {"timeout": 9999}):
        bad = json.loads(json.dumps(GOOD_HOOK))
        bad["hooks"][0].update(patch)
        with pytest.raises(KiroEngineError):
            save_asset(ws, "hook", "bad", json.dumps(bad))


def test_workflow_validation(ws: Path) -> None:
    save_asset(ws, "workflow", "demo", json.dumps(GOOD_WORKFLOW))
    assert (ws / ".kiro" / "workflows" / "demo.workflow.json").is_file()
    with pytest.raises(KiroEngineError):
        save_asset(ws, "workflow", "other", json.dumps(GOOD_WORKFLOW))  # name mismatch
    broken = json.loads(json.dumps(GOOD_WORKFLOW))
    broken["steps"][0]["steps"][0].pop("agent")
    with pytest.raises(KiroEngineError):
        save_asset(ws, "workflow", "demo", json.dumps(broken))


def test_size_and_empty_content_are_rejected(ws: Path) -> None:
    with pytest.raises(KiroEngineError):
        save_asset(ws, "steering", "big", "x" * 40_000)
    with pytest.raises(KiroEngineError):
        save_asset(ws, "steering", "empty", "   ")


def test_shipped_guard_hook_is_protected(ws: Path) -> None:
    with pytest.raises(KiroEngineError):
        save_asset(ws, "hook", "security-guard", json.dumps(GOOD_HOOK))
    with pytest.raises(KiroEngineError):
        delete_asset(ws, "hook", "security-guard")


def test_http_surface_requires_the_operator_token_and_roundtrips(ws: Path) -> None:
    settings = Settings(_env_file=None, kiro_engine_mode=EngineMode.LOCAL, kiro_workspace_root=ws, kirodesk_operator_token="op-secret-token")
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_run_guard] = lambda: SessionRunGuard(max_runs_per_session=3)
    client = TestClient(app)
    url = "/api/kiro/assets/steering/team-rules"
    assert client.put(url, json={"content": "# Rules"}).status_code in (401, 403)
    assert client.put(url, json={"content": "# Rules"}, headers=OPERATOR).status_code == 200
    assert client.get(url, headers=OPERATOR).json()["data"]["content"].startswith("# Rules")
    assert client.put("/api/kiro/assets/agents/x", json={"content": "x"}, headers=OPERATOR).status_code == 422
    assert client.delete(url, headers=OPERATOR).status_code == 200

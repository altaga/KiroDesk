"""Workflow runs: ACP read helpers, run-mode trust list and route guards."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.kiro.acp import acp_call, inspect_workflow_run, list_workflow_runs
from app.kiro.guard import SessionRunGuard
from app.kiro.routes import get_run_guard
from app.kiro.runner import WORKFLOW_TRUST_TOOLS, KiroRunner
from app.kiro.types import EngineMode, KiroEngineError, KiroRunRequest
from app.main import create_app

OPERATOR = {"Authorization": "Bearer op-secret-token"}

FAKE_ACP = r'''
import json, sys
for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get("method")
    if method == "initialize":
        out = {"protocolVersion": 1}
    elif method == "_kiro/workflow/list":
        out = {"runs": [
            {"workflowId": "wf_aaaaaaaaaaaaaaaa", "workflowName": "demo", "status": "completed", "createdAt": "2026-01-01T00:00:00Z", "secret": "x"},
            {"workflowId": "wf_bbbbbbbbbbbbbbbb", "workflowName": "demo", "status": "failed", "createdAt": "2026-01-02T00:00:00Z"},
        ]}
    elif method == "_kiro/workflow/inspect":
        out = {"state": {"workflowName": "demo", "status": "completed", "inputs": {"focus": "x"}, "capturedOutputs": {"a": "hello"}}}
    else:
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "nope"}}) + "\n"); sys.stdout.flush(); continue
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "method": "noise", "params": {}}) + "\n")
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": out}) + "\n"); sys.stdout.flush()
'''


@pytest.fixture()
def fake_cli(tmp_path: Path) -> str:
    script = tmp_path / "fake_acp.py"
    script.write_text(FAKE_ACP, encoding="utf-8")
    if sys.platform == "win32":
        wrapper = tmp_path / "fake-kiro.cmd"
        wrapper.write_text(f'@echo off\r\n"{sys.executable}" "{script}"\r\n', encoding="utf-8")
    else:
        wrapper = tmp_path / "fake-kiro"
        wrapper.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}"\n', encoding="utf-8")
        wrapper.chmod(0o755)
    return str(wrapper)


@pytest.mark.asyncio
async def test_list_runs_is_sorted_and_stripped(fake_cli: str, tmp_path: Path) -> None:
    runs = await list_workflow_runs(fake_cli, tmp_path)
    assert [r["workflowId"] for r in runs] == ["wf_bbbbbbbbbbbbbbbb", "wf_aaaaaaaaaaaaaaaa"]
    assert all("secret" not in r for r in runs)


@pytest.mark.asyncio
async def test_inspect_returns_step_outputs(fake_cli: str, tmp_path: Path) -> None:
    data = await inspect_workflow_run(fake_cli, tmp_path, "wf_aaaaaaaaaaaaaaaa")
    assert data["status"] == "completed"
    assert data["steps"] == {"a": "hello"}


@pytest.mark.asyncio
async def test_inspect_rejects_bad_ids_before_spawning(tmp_path: Path) -> None:
    with pytest.raises(KiroEngineError):
        await inspect_workflow_run("does-not-exist", tmp_path, "../../etc/passwd")


@pytest.mark.asyncio
async def test_rpc_error_becomes_acp_error(fake_cli: str, tmp_path: Path) -> None:
    with pytest.raises(KiroEngineError) as info:
        await acp_call(fake_cli, tmp_path, "unknown/method", {})
    assert info.value.code == "KIRO_ACP_FAILED"


def test_workflow_trust_list_has_no_write_or_shell(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    (ws / ".kiro" / "settings").mkdir(parents=True)
    (ws / ".kiro" / "settings" / "mcp.json").write_text(
        json.dumps({"mcpServers": {"board": {"command": "python3"}, "off": {"command": "x", "disabled": True}}}),
        encoding="utf-8",
    )
    settings = Settings(_env_file=None, kiro_engine_mode=EngineMode.LOCAL, kiro_workspace_root=ws)
    runner = KiroRunner(settings, SessionRunGuard(max_runs_per_session=3))
    request = KiroRunRequest(session_id="s1", prompt="run", workflow="board-health-review")
    trust = runner._resolve_trust_tools(request)
    assert trust is not None
    assert set(WORKFLOW_TRUST_TOOLS) <= set(trust)
    assert "@board" in trust and "@off" not in trust
    assert not {"fs_write", "write", "execute_bash", "shell"} & set(trust)


def test_workflow_name_is_validated() -> None:
    with pytest.raises(ValueError):
        KiroRunRequest(session_id="s1", prompt="x", workflow="../etc")


def test_runs_route_reports_unavailable_without_kiro_cli(tmp_path: Path) -> None:
    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.LOCAL,
        kiro_workspace_root=tmp_path,
        kirodesk_operator_token="op-secret-token",
    )
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_run_guard] = lambda: SessionRunGuard(max_runs_per_session=3)
    client = TestClient(app)
    res = client.get("/api/kiro/workflows/runs", headers=OPERATOR)
    assert res.status_code == 200
    assert res.json()["data"] == {"runs": [], "available": False}
    assert client.get("/api/kiro/workflows/runs/not-an-id", headers=OPERATOR).status_code == 422


@pytest.mark.asyncio
async def test_runner_reads_json_lines_longer_than_the_asyncio_default(tmp_path: Path) -> None:
    """A single 200 KiB line (as workflow runs emit) must not crash the stream reader."""
    import asyncio

    from app.kiro.runner import STREAM_LINE_LIMIT_BYTES

    script = tmp_path / "long.py"
    script.write_text("import sys; sys.stdout.write('x' * 200000 + chr(10)); sys.stdout.flush()", encoding="utf-8")
    proc = await asyncio.create_subprocess_exec(
        sys.executable, str(script), stdout=asyncio.subprocess.PIPE, limit=STREAM_LINE_LIMIT_BYTES
    )
    assert proc.stdout is not None
    line = await proc.stdout.readline()
    await proc.wait()
    assert len(line) > 64 * 1024


def test_response_language_defaults_to_english_and_can_be_disabled() -> None:
    assert Settings(_env_file=None).kirodesk_response_language == "English"
    assert Settings(_env_file=None, kirodesk_response_language="").kirodesk_response_language == ""
    with pytest.raises(ValueError):
        Settings(_env_file=None, kirodesk_response_language="English; rm -rf /")

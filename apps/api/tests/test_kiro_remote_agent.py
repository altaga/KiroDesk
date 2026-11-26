"""Tests for the remote-agent surface: v3 stream normalization, gating, agents and approvals."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.kiro.agents import (
    list_agents,
    require_known_agent,
    trust_token_for_tool,
    validate_approval_tokens,
)
from app.kiro.guard import SessionRunGuard
from app.kiro.mock import MockKiroEngine
from app.kiro.normalizer import StreamNormalizer
from app.kiro.routes import get_run_guard
from app.kiro.runner import KiroRunner, build_kiro_argv
from app.kiro.types import EngineMode, KiroEngineError, KiroEventType, KiroRunRequest
from app.main import create_app

SID = "sess_11111111-2222-3333-4444-555555555555"


def _update(update: dict[str, object]) -> str:
    return json.dumps({"type": "sessionUpdate", "data": {"sessionId": SID, "update": update}})


def _info(kind: str, **fields: object) -> str:
    return _update({"sessionUpdate": "session_info_update", "_meta": {"kiro": {"kind": kind, **fields}}})


def _workspace(root: Path) -> Path:
    agents = root / ".kiro" / "agents"
    agents.mkdir(parents=True)
    (agents / "kd-board-ops.json").write_text(
        json.dumps(
            {
                "name": "kd-board-ops",
                "description": "Board operator",
                "tools": ["read", "@board"],
                "allowedTools": ["read", "@board"],
                "mcpServers": {"board": {"command": "python3"}},
            }
        ),
        encoding="utf-8",
    )
    (agents / "broken.json").write_text("{not json", encoding="utf-8")
    (agents / "badname.json").write_text(json.dumps({"name": "../escape"}), encoding="utf-8")
    return root


def test_normalizer_collapses_v3_stream_and_meters_real_credits() -> None:
    norm = StreamNormalizer()
    lines = [
        json.dumps({"type": "runStarted", "data": {"engine": "v3"}}),
        _update({"sessionUpdate": "config_option_update", "configOptions": []}),
        _info("context_usage", contextUsage={"usagePercentage": 4.5}),
        _info("steering_inclusion", steeringDocuments=["file:///w/.kiro/steering/product.md"]),
        _update({"sessionUpdate": "tool_call", "toolCallId": "t0", "title": "Tool Load", "rawInput": {"id": "x"}}),
        _update({"sessionUpdate": "tool_call_update", "toolCallId": "t0", "status": "completed"}),
        _update({"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "@board/edge_metrics", "rawInput": {}}),
        _update({"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "in_progress"}),
        _update({"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed", "rawOutput": {"ok": 1}}),
        _update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "50 C"}}),
        _info("turn_completion", promptTurnSummaries=[{"usage": 0.0654, "usedTools": ["@board/edge_metrics"]}]),
        json.dumps({"type": "runFinished", "data": {"sessionId": SID, "status": "success", "finalText": "50 C"}}),
    ]
    events = [ev for line in lines for ev in norm.feed(line)]

    types = [ev.type for ev in events]
    assert types.count(KiroEventType.TOOL_CALL) == 2  # call + completed; Tool Load and in_progress dropped
    assert all(ev.tool != "Tool Load" for ev in events)
    assert any(ev.summary == "Applied steering: product.md" for ev in events)
    assert norm.session_id == SID
    assert norm.final_text == "50 C"
    assert norm.final_status == "success"
    assert norm.credits == pytest.approx(0.0654)
    assert norm.context_pct == pytest.approx(4.5)
    assert norm.interaction is None


def test_normalizer_surfaces_question_and_tool_approval_as_interactions() -> None:
    norm = StreamNormalizer()
    def _cancel(tool_id: str) -> str:
        return _info("interaction_resolved", toolCallId=tool_id, outcome="cancelled")

    question_pending = norm.feed(
        _info(
            "pending_interaction",
            pendingInteraction={
                "toolCallId": "q1",
                "interactionType": "user_input",
                "question": "New feature or bugfix?",
                "options": [
                    {"optionId": "q1-option-0", "name": "Build a Feature", "kind": "allow_once"},
                    {"optionId": "q1-option-1", "name": "Fix a Bug", "kind": "allow_once"},
                ],
                "_meta": {"kiro": {"askKind": "question"}},
            },
        )
    )
    assert question_pending == []  # held until the prompt resolves
    question = norm.feed(_cancel("q1"))
    assert len(question) == 1 and question[0].type == KiroEventType.INTERACTION
    assert question[0].payload["options"][0]["name"] == "Build a Feature"
    assert question[0].payload["approve_token"] is None
    assert question[0].tool is None and question[0].payload["tool_title"] is None

    norm.feed(
        _update(
            {
                "sessionUpdate": "tool_call",
                "toolCallId": "w1",
                "title": "Write File",
                "rawInput": {"path": "/w/.kiro/specs/x/requirements.md", "text": "x"},
            }
        )
    )
    norm.feed(
        _info(
            "pending_interaction",
            pendingInteraction={
                "toolCallId": "w1",
                "interactionType": "tool_approval",
                "question": "Write File",
                "options": [{"optionId": "accept", "name": "Allow", "kind": "allow_once"}],
                "_meta": {"kiro": {"askKind": "tool_call_approval"}},
            },
        )
    )
    approval = norm.feed(_cancel("w1"))[0]
    assert approval.payload["interaction_type"] == "tool_approval"
    assert approval.payload["approve_token"] == "fs_write"
    assert "requirements.md" in approval.payload["tool_input"]
    assert norm.interaction == approval.payload


def test_normalizer_ignores_prompts_that_trusted_tools_resolve_themselves() -> None:
    norm = StreamNormalizer()
    pending = _info(
        "pending_interaction",
        pendingInteraction={"toolCallId": "w9", "interactionType": "tool_approval", "question": "Write File", "options": []},
    )
    assert norm.feed(pending) == []
    assert norm.feed(_info("interaction_resolved", toolCallId="w9", outcome="selected")) == []
    assert norm.interaction is None and norm.flush() == []

    # A prompt still unresolved when the stream ends is surfaced by flush().
    norm.feed(pending)
    flushed = norm.flush()
    assert len(flushed) == 1 and flushed[0].type == KiroEventType.INTERACTION


def test_normalizer_reads_v2_metering_and_ignores_plain_text() -> None:
    norm = StreamNormalizer()
    assert norm.feed('{"type":"metadata","data":{"sessionId":"abc","meteringUsage":[{"value":0.037,"unit":"credit"}]}}') == []
    assert norm.feed("plain banner line") == []
    assert norm.session_id == "abc"
    assert norm.credits == pytest.approx(0.037)
    assert norm.plain_lines == ["plain banner line"]


def test_argv_supports_engine_mode_model_effort_resume_and_isolates_prompt() -> None:
    argv = build_kiro_argv(
        "kiro-cli",
        "--trust-all-tools",
        None,
        agent="kd-board-ops",
        engine="v3",
        mode="spec",
        model="claude-haiku-4.5",
        effort="low",
        resume_id=SID,
    )
    assert argv[-2:] == ["--", "--trust-all-tools"]
    assert "--trust-tools" not in argv and "--trust-tools=" not in argv
    for flag, value in (
        ("--agent-engine", "v3"),
        ("--mode", "spec"),
        ("--model", "claude-haiku-4.5"),
        ("--effort", "low"),
        ("--resume-id", SID),
        ("--agent", "kd-board-ops"),
    ):
        assert argv[argv.index(flag) + 1] == value

    with pytest.raises(KiroEngineError) as exc:
        build_kiro_argv("kiro-cli", "hi", ["fs_read"], engine="v2", mode="spec")
    assert exc.value.code == "KIRO_INVALID_ENGINE_MODE"

    for bad in ("@*", "fs_*", "all"):
        with pytest.raises(KiroEngineError) as unsafe:
            build_kiro_argv("kiro-cli", "hi", [bad])
        assert unsafe.value.code == "KIRO_UNSAFE_TOOL_POLICY"


def test_agent_registry_is_fail_closed(tmp_path: Path) -> None:
    _workspace(tmp_path)
    names = [a["name"] for a in list_agents(tmp_path)]
    assert "kd-board-ops" in names and "kiro_default" in names
    assert "../escape" not in names and len(names) == 4  # 3 built-ins + 1 valid workspace agent

    info = require_known_agent(tmp_path, "kd-board-ops")
    assert info is not None and info["mcp_servers"] == ["board"]
    assert require_known_agent(tmp_path, None) is None
    with pytest.raises(KiroEngineError) as exc:
        require_known_agent(tmp_path, "ghost")
    assert exc.value.code == "UNKNOWN_AGENT" and exc.value.status_code == 400


def test_approval_tokens_are_narrow_and_shell_is_opt_in() -> None:
    assert trust_token_for_tool("Write File") == "fs_write"
    assert trust_token_for_tool("@board/edge_metrics") == "@board/edge_metrics"
    assert trust_token_for_tool("Run Command") == "execute_bash"
    assert trust_token_for_tool("Mystery") is None
    assert trust_token_for_tool(None) is None

    assert validate_approval_tokens(["fs_write", "fs_write", "@board"], allow_shell=False) == ["fs_write", "@board"]
    for bad in ("*", "@*", "fs_read; rm", "all", "@a/b/c"):
        with pytest.raises(KiroEngineError) as exc:
            validate_approval_tokens([bad], allow_shell=True)
        assert exc.value.code == "INVALID_APPROVAL_TOKEN"
    with pytest.raises(KiroEngineError) as shell:
        validate_approval_tokens(["execute_bash"], allow_shell=False)
    assert shell.value.code == "SHELL_APPROVAL_DISABLED"
    assert validate_approval_tokens(["execute_bash"], allow_shell=True) == ["execute_bash"]


def test_trust_resolution_defers_to_agent_until_operator_approves(tmp_path: Path) -> None:
    _workspace(tmp_path)
    settings = Settings(_env_file=None, kiro_engine_mode=EngineMode.KIRO_CLI, kiro_workspace_root=tmp_path)
    runner = KiroRunner(settings, SessionRunGuard(max_runs_per_session=3))

    plain = KiroRunRequest(session_id="s", prompt="hi")
    assert runner._resolve_trust_tools(plain) == ["fs_read", "grep", "glob"]

    with_agent = KiroRunRequest(session_id="s", prompt="hi", agent="kd-board-ops")
    assert runner._resolve_trust_tools(with_agent) is None

    approved = KiroRunRequest(session_id="s", prompt="hi", agent="kd-board-ops", approve_tools=["fs_write"])
    trust = runner._resolve_trust_tools(approved)
    assert trust is not None
    assert {"fs_read", "grep", "glob", "read", "@board", "fs_write"} <= set(trust)
    assert "*" not in trust


@pytest.mark.asyncio
async def test_runner_halts_on_question_and_reports_resumable_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _workspace(tmp_path)
    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: True)

    question = _info(
        "pending_interaction",
        pendingInteraction={
            "toolCallId": "q1",
            "interactionType": "user_input",
            "question": "Which workflow?",
            "options": [{"optionId": "a", "name": "Requirements", "kind": "allow_once"}],
        },
    )
    after_question = _update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "SHOULD NOT APPEAR"}})

    class _Stdout:
        def __init__(self) -> None:
            self._lines = [
                (json.dumps({"type": "runStarted", "data": {"engine": "v3"}}) + "\n").encode(),
                (_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Thinking."}}) + "\n").encode(),
                (question + "\n").encode(),
                (_info("interaction_resolved", toolCallId="q1", outcome="cancelled") + "\n").encode(),
                (after_question + "\n").encode(),
            ]

        async def readline(self) -> bytes:
            return self._lines.pop(0) if self._lines else b""

    class _Proc:
        returncode: int | None = None
        stdout = _Stdout()
        terminated = False

        def terminate(self) -> None:
            _Proc.terminated = True
            _Proc.returncode = -15

        def kill(self) -> None:
            pass

        async def wait(self) -> int:
            return -15

    captured: list[str] = []

    async def _fake_exec(*argv: str, **_kwargs: object) -> _Proc:
        captured.extend(argv)
        return _Proc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", AsyncMock(side_effect=_fake_exec))

    settings = Settings(_env_file=None, kiro_engine_mode=EngineMode.KIRO_CLI, kiro_workspace_root=tmp_path)
    guard = SessionRunGuard(max_runs_per_session=3)
    runner = KiroRunner(settings, guard)
    req = KiroRunRequest(
        session_id="gate",
        prompt="Feature: utc",
        mode_override=EngineMode.KIRO_CLI,
        mode="spec",
        agent="kd-board-ops",
    )
    events = [ev async for ev in runner.start_stream(req, allow_live_in_tests=True)]

    assert _Proc.terminated is True
    kinds = [ev.type for ev in events]
    assert KiroEventType.INTERACTION in kinds
    result = events[-1]
    assert result.type == KiroEventType.RESULT
    assert result.payload["status"] == "awaiting_input"
    assert result.payload["kiro_session_id"] == SID
    assert result.payload["pending"]["question"] == "Which workflow?"
    assert "SHOULD NOT APPEAR" not in result.payload["output"]
    assert "--agent-engine" in captured and captured[captured.index("--agent-engine") + 1] == "v3"
    assert "--trust-tools" not in captured  # agent allow-list governs when nothing was approved
    assert guard.used("gate") == 1


@pytest.mark.asyncio
async def test_runner_rejects_unknown_agent_and_shell_approval_before_spending(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _workspace(tmp_path)
    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: True)
    settings = Settings(_env_file=None, kiro_engine_mode=EngineMode.KIRO_CLI, kiro_workspace_root=tmp_path)
    guard = SessionRunGuard(max_runs_per_session=3)
    runner = KiroRunner(settings, guard)

    for kwargs, code in (
        ({"agent": "ghost"}, "UNKNOWN_AGENT"),
        ({"approve_tools": ["execute_bash"]}, "SHELL_APPROVAL_DISABLED"),
        ({"approve_tools": ["*"]}, "INVALID_APPROVAL_TOKEN"),
    ):
        req = KiroRunRequest(session_id="bad", prompt="x", mode_override=EngineMode.KIRO_CLI, **kwargs)
        with pytest.raises(KiroEngineError) as exc:
            runner.start_stream(req, allow_live_in_tests=True)
        assert exc.value.code == code
    assert guard.used("bad") == 0


@pytest.mark.asyncio
async def test_mock_engine_gates_spec_mode_then_resumes_to_completion() -> None:
    engine = MockKiroEngine()
    first = [ev async for ev in engine.stream(KiroRunRequest(session_id="m1", prompt="Feature", mode="spec"))]
    assert first[-1].payload["status"] == "awaiting_input"
    assert any(ev.type == KiroEventType.INTERACTION for ev in first)
    resume_id = first[-1].payload["kiro_session_id"]

    second = [
        ev
        async for ev in engine.stream(
            KiroRunRequest(session_id="m1", prompt="Build a Feature", mode="spec", resume_id=resume_id)
        )
    ]
    assert second[-1].payload["status"] == "completed"
    assert second[-1].payload["kiro_session_id"] == resume_id

    write = [ev async for ev in engine.stream(KiroRunRequest(session_id="m2", prompt="Draft", agent="kd-spec-writer"))]
    gate = next(ev for ev in write if ev.type == KiroEventType.INTERACTION)
    assert gate.payload["approve_token"] == "fs_write"
    approved = [
        ev
        async for ev in engine.stream(
            KiroRunRequest(session_id="m2", prompt="Approved", agent="kd-spec-writer", approve_tools=["fs_write"])
        )
    ]
    assert approved[-1].payload["status"] == "completed"


def test_capabilities_route_lists_agents_models_and_policy(tmp_path: Path) -> None:
    _workspace(tmp_path)
    app = create_app()
    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.MOCK,
        kiro_workspace_root=tmp_path,
        kirodesk_operator_token="op-secret-token",
    )
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_run_guard] = lambda: SessionRunGuard(max_runs_per_session=3)
    client = TestClient(app)

    assert client.get("/api/kiro/capabilities").status_code == 401
    resp = client.get("/api/kiro/capabilities", headers={"Authorization": "Bearer op-secret-token"})
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["engine"] == "v3"
    assert {"default", "spec"} == set(data["modes"])
    assert any(a["name"] == "kd-board-ops" for a in data["agents"])
    assert any(m["id"] == "auto" for m in data["models"])
    assert data["shell_approval_enabled"] is False

    ws = client.get("/api/kiro/workspace", headers={"Authorization": "Bearer op-secret-token"}).json()["data"]
    assert ws["agents"] == [{"name": "kd-board-ops", "description": "Board operator"}]
    assert {"name": "board", "disabled": False, "agent": "kd-board-ops"} in ws["mcp_servers"]

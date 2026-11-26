"""Unit and integration tests for the KiroDesk Kiro engine and API."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.edge.monitor import get_node_metrics
from app.kiro.guard import SessionRunGuard
from app.kiro.mock import MockKiroEngine
from app.kiro.ndjson import parse_ndjson_line, tail_ndjson_file
from app.kiro.routes import get_run_guard
from app.kiro.runner import KiroRunner, build_child_env, build_kiro_argv
from app.kiro.specs_fs import list_kiro_workspace, read_kiro_file
from app.kiro.types import EngineMode, KiroEngineError, KiroEventType, KiroRunRequest
from app.main import create_app


def _make_workspace(root: Path) -> Path:
    kiro = root / ".kiro"
    (kiro / "steering").mkdir(parents=True)
    (kiro / "steering" / "product.md").write_text("# Product", encoding="utf-8")
    (kiro / "specs" / "kiro-engine").mkdir(parents=True)
    (kiro / "specs" / "kiro-engine" / "requirements.md").write_text("# Req", encoding="utf-8")
    (kiro / "hooks").mkdir(parents=True)
    (kiro / "hooks" / "security-guard.json").write_text('{"version":"v1","hooks":[]}', encoding="utf-8")
    (kiro / "settings").mkdir(parents=True)
    (kiro / "settings" / "mcp.json").write_text('{"mcpServers":{"demo":{"command":"npx"}}}', encoding="utf-8")
    return root


def test_settings_default_mock_and_fail_closed_on_invalid_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("KIRO_ENGINE_MODE", raising=False)
    settings = Settings(_env_file=None)
    assert settings.kiro_engine_mode == EngineMode.MOCK
    assert settings.trust_tools_list() == ["fs_read", "grep", "glob"]

    monkeypatch.setenv("KIRO_ENGINE_MODE", "unknown_mode")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)

    monkeypatch.setenv("KIRO_ENGINE_MODE", "mock")
    monkeypatch.setenv("KIRO_TRUST_TOOLS", "fs_read,*")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_session_run_guard_test_lock_and_limit() -> None:
    guard = SessionRunGuard(max_runs_per_session=2)

    assert guard.acquire("sess-1", EngineMode.MOCK) == 0
    assert guard.acquire("sess-1", EngineMode.LOCAL) == 0

    with pytest.raises(KiroEngineError) as exc_lock:
        guard.acquire("sess-1", EngineMode.KIRO_CLI)
    assert exc_lock.value.code == "KIRO_TEST_LOCK"

    assert guard.acquire("sess-1", EngineMode.KIRO_CLI, allow_live_in_tests=True) == 1
    assert guard.acquire("sess-1", EngineMode.KIRO_CLI, allow_live_in_tests=True) == 2
    assert guard.remaining("sess-1") == 0

    with pytest.raises(KiroEngineError) as exc_limit:
        guard.acquire("sess-1", EngineMode.KIRO_CLI, allow_live_in_tests=True)
    assert exc_limit.value.code == "KIRO_RUN_LIMIT_REACHED"
    assert exc_limit.value.status_code == 429


def test_ndjson_parser_handles_flat_and_acp_stream_json() -> None:
    assert parse_ndjson_line("") is None
    assert parse_ndjson_line("{partial json") is None
    assert parse_ndjson_line("[1, 2, 3]") is None

    read_ev = parse_ndjson_line('{"type":"tool_call","tool":"fs_read","summary":"Reading spec"}')
    assert read_ev is not None
    assert read_ev.type == KiroEventType.TOOL_CALL
    assert read_ev.tool == "fs_read"

    patch_ev = parse_ndjson_line('{"type":"tool_call","tool":"fs_write","summary":"Edit main.py"}')
    assert patch_ev is not None
    assert patch_ev.type == KiroEventType.APPROVAL_REQUIRED

    acp_delta = parse_ndjson_line(
        json.dumps(
            {
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": {"type": "text", "text": "Hello from ACP"},
                    }
                },
            }
        )
    )
    assert acp_delta is not None
    assert acp_delta.type == KiroEventType.DELTA
    assert acp_delta.payload["text"] == "Hello from ACP"


@pytest.mark.asyncio
async def test_tail_ndjson_file_handles_partial_writes(tmp_path: Path) -> None:
    progress_file = tmp_path / "progress.ndjson"
    stop_event = asyncio.Event()

    progress_file.write_text('{"type":"progress","summary":"step 1"}\n{"type":"prog', encoding="utf-8")

    async def _finish_write() -> None:
        await asyncio.sleep(0.08)
        with progress_file.open("a", encoding="utf-8") as fh:
            fh.write('ress","summary":"step 2"}\n')
        await asyncio.sleep(0.08)
        stop_event.set()

    writer = asyncio.create_task(_finish_write())
    events = [ev async for ev in tail_ndjson_file(progress_file, stop_event, poll_interval=0.02)]
    await writer

    assert [ev.summary for ev in events] == ["step 1", "step 2"]


@pytest.mark.asyncio
async def test_mock_engine_emits_schema_parity_and_zero_credits() -> None:
    engine = MockKiroEngine()
    req = KiroRunRequest(session_id="demo_1", prompt="Build health check")
    events = [ev async for ev in engine.stream(req)]

    assert len(events) >= 4
    assert events[-1].type == KiroEventType.RESULT
    assert events[-1].payload["credits_used"] == 0
    assert events[-1].payload["exit_code"] == 0


def test_build_kiro_argv_and_sanitized_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNRELATED_SECRET", "top-secret-value")

    argv = build_kiro_argv(
        "/home/operator/.local/bin/kiro-cli",
        "Inspect specs",
        ["fs_read", "grep", "glob"],
        agent="architect",
    )
    assert "--trust-all-tools" not in argv
    assert "-a" not in argv
    assert "--no-interactive" in argv
    assert "--output-format" in argv
    assert "stream-json" in argv
    assert "--trust-workspace" in argv
    assert "--trust-tools" in argv
    assert "fs_read,grep,glob" in argv
    assert "--agent" in argv
    assert "architect" in argv

    with pytest.raises(KiroEngineError) as exc:
        build_kiro_argv("kiro-cli", "hi", ["fs_read", "*"])
    assert exc.value.code == "KIRO_UNSAFE_TOOL_POLICY"

    child_env = build_child_env("kiro-test-key")
    assert child_env["KIRO_API_KEY"] == "kiro-test-key"
    assert "UNRELATED_SECRET" not in child_env


@pytest.mark.asyncio
async def test_runner_fail_closed_auth_and_missing_binary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    guard = SessionRunGuard(max_runs_per_session=3)
    req = KiroRunRequest(session_id="s1", prompt="Analyze repo", mode_override=EngineMode.KIRO_CLI)

    # Missing binary
    monkeypatch.setattr("shutil.which", lambda _bin: None)
    settings_no_bin = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.KIRO_CLI,
        kiro_workspace_root=tmp_path,
        kiro_api_key="dummy-key",
    )
    runner_no_bin = KiroRunner(settings_no_bin, guard)
    with pytest.raises(KiroEngineError) as exc_bin:
        runner_no_bin.start_stream(req, allow_live_in_tests=True)
    assert exc_bin.value.code == "KIRO_BINARY_NOT_FOUND"

    # Missing KIRO_API_KEY and no active CLI session
    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: False)
    settings_no_key = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.KIRO_CLI,
        kiro_workspace_root=tmp_path,
        kiro_api_key=None,
    )
    runner = KiroRunner(settings_no_key, guard)
    with pytest.raises(KiroEngineError) as exc_auth:
        runner.start_stream(req, allow_live_in_tests=True)
    assert exc_auth.value.code == "KIRO_AUTH_MISSING"
    assert guard.used("s1") == 0


@pytest.mark.asyncio
async def test_runner_mocked_subprocess_streams_stdout_json_lines(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _make_workspace(tmp_path)
    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: True)

    class _FakeStdout:
        def __init__(self, lines: list[bytes]) -> None:
            self._lines = list(lines)

        async def readline(self) -> bytes:
            if not self._lines:
                return b""
            return self._lines.pop(0)

    class _FakeProc:
        def __init__(self) -> None:
            self.returncode = 0
            self.stdout = _FakeStdout(
                [
                    b'{"type":"tool_call","tool":"fs_read","summary":"Reading requirements.md"}\n',
                    (
                        json.dumps(
                            {
                                "jsonrpc": "2.0",
                                "method": "session/update",
                                "params": {
                                    "update": {
                                        "sessionUpdate": "agent_message_chunk",
                                        "content": {"type": "text", "text": "All specs verified."},
                                    }
                                },
                            }
                        ).encode("utf-8")
                        + b"\n"
                    ),
                ]
            )

        def terminate(self) -> None:
            pass

        def kill(self) -> None:
            pass

        async def wait(self) -> int:
            return 0

    captured_argv: list[str] = []

    async def _fake_exec(*argv: str, **_kwargs: object) -> _FakeProc:
        captured_argv.extend(argv)
        return _FakeProc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", AsyncMock(side_effect=_fake_exec))

    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.KIRO_CLI,
        kiro_workspace_root=tmp_path,
        kiro_api_key=None,
    )
    guard = SessionRunGuard(max_runs_per_session=2)
    runner = KiroRunner(settings, guard)
    req = KiroRunRequest(session_id="live-sim", prompt="Verify specs", mode_override=EngineMode.KIRO_CLI)

    events = [ev async for ev in runner.start_stream(req, allow_live_in_tests=True)]
    assert "--trust-all-tools" not in captured_argv
    assert "stream-json" in captured_argv
    assert any(ev.type == KiroEventType.TOOL_CALL and ev.tool == "fs_read" for ev in events)
    assert events[-1].type == KiroEventType.RESULT
    assert events[-1].payload["output"] == "All specs verified."
    assert guard.used("live-sim") == 1


def test_specs_fs_listing_and_traversal_rejection(tmp_path: Path) -> None:
    _make_workspace(tmp_path)
    outside = tmp_path / "secret.txt"
    outside.write_text("do-not-read", encoding="utf-8")

    tree = list_kiro_workspace(tmp_path)
    assert tree["exists"] is True
    assert tree["steering"][0]["path"] == "steering/product.md"
    assert tree["specs"][0]["name"] == "kiro-engine"
    assert tree["hooks"][0]["name"] == "security-guard.json"
    assert tree["mcp_servers"] == [{"name": "demo", "disabled": False}]

    doc = read_kiro_file(tmp_path, "steering/product.md")
    assert doc["content"] == "# Product"

    for bad_path in ("../secret.txt", "..\\secret.txt", "/etc/passwd", "steering/../../secret.txt"):
        with pytest.raises(KiroEngineError) as exc:
            read_kiro_file(tmp_path, bad_path)
        assert exc.value.code == "INVALID_KIRO_PATH"


def test_api_routes_auth_request_id_and_mock_sse(tmp_path: Path) -> None:
    _make_workspace(tmp_path)
    app = create_app()
    test_settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.MOCK,
        kiro_workspace_root=tmp_path,
        kirodesk_operator_token="op-secret-token",
    )
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_run_guard] = lambda: SessionRunGuard(max_runs_per_session=3)

    client = TestClient(app)

    health_resp = client.get("/health")
    assert health_resp.status_code == 200
    assert health_resp.headers["X-Request-Id"]
    assert health_resp.json()["ok"] is True

    unauth_resp = client.post("/api/kiro/runs/stream", json={"unexpected": "field"})
    assert unauth_resp.status_code == 401
    assert unauth_resp.json()["error"]["code"] == "UNAUTHORIZED"
    assert unauth_resp.headers["X-Request-Id"]

    headers = {"Authorization": "Bearer op-secret-token"}

    status_resp = client.get("/api/kiro/status?session_id=s1", headers=headers)
    assert status_resp.status_code == 200
    assert status_resp.json()["data"]["mode"] == "mock"
    assert status_resp.json()["data"]["session"]["remaining"] == 3

    ws_resp = client.get("/api/kiro/workspace", headers=headers)
    assert ws_resp.status_code == 200
    assert ws_resp.json()["data"]["specs"][0]["name"] == "kiro-engine"

    trav_resp = client.get("/api/kiro/workspace/file?path=../secret.txt", headers=headers)
    assert trav_resp.status_code == 403
    assert trav_resp.json()["error"]["code"] == "INVALID_KIRO_PATH"

    bopla_resp = client.post(
        "/api/kiro/runs/stream",
        headers=headers,
        json={"session_id": "s1", "prompt": "hi", "role": "admin"},
    )
    assert bopla_resp.status_code == 422

    sse_resp = client.post(
        "/api/kiro/runs/stream",
        headers=headers,
        json={"session_id": "s1", "prompt": "Inspect workspace"},
    )
    assert sse_resp.status_code == 200
    assert "text/event-stream" in sse_resp.headers["content-type"]
    assert '"credits_used": 0' in sse_resp.text or '"credits_used":0' in sse_resp.text


@pytest.mark.asyncio
async def test_local_ollama_injects_live_node_context_and_node_label(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _make_workspace(tmp_path)
    metrics = get_node_metrics(tmp_path, node_name="edge-node-01")
    assert metrics["hostname"] == "edge-node-01"

    captured_payload: dict[str, object] = {}

    class _FakeResp:
        def raise_for_status(self) -> None:
            pass

        def json(self) -> dict[str, str]:
            return {"response": "Node edge-node-01 healthy."}

    async def _fake_post(_self: object, _url: str, *, json: dict[str, object]) -> _FakeResp:
        captured_payload.update(json)
        return _FakeResp()

    monkeypatch.setattr("httpx.AsyncClient.post", _fake_post)

    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.LOCAL,
        kiro_workspace_root=tmp_path,
        kirodesk_node_name="edge-node-01",
    )
    runner = KiroRunner(settings, SessionRunGuard(max_runs_per_session=3))
    req = KiroRunRequest(session_id="local-ctx", prompt="Summarize node status", mode_override=EngineMode.LOCAL)

    events = [ev async for ev in runner.start_stream(req)]
    assert "system" in captured_payload
    system_text = str(captured_payload["system"])
    assert "node=edge-node-01" in system_text
    assert "disk=" in system_text
    assert "GB free of" in system_text
    assert "kiro-engine" in system_text
    assert captured_payload.get("options") == {"temperature": 0.1}
    assert events[-1].type == KiroEventType.RESULT
    assert events[-1].payload["credits_used"] == 0
    assert events[-1].payload["output"] == "Node edge-node-01 healthy."

    captured_payload.clear()
    monkeypatch.setattr(
        "app.kiro.runner.get_node_metrics",
        lambda *_args, **_kwargs: {
            "hostname": "edge-node-01",
            "os": "Linux",
            "os_release": "5.15.148-tegra",
            "architecture": "aarch64",
            "cpu_count": 6,
            "python_version": "3.10.12",
            "disk": {"free_gb": 179.23, "total_gb": 225.4, "used_pct": 15.8},
            "memory": {"used_gb": 3.52, "total_gb": 7.37, "used_pct": 47.7},
            "temp_c": 51.3,
            "load_avg": [0.05, 0.02, 0.0],
            "uptime_seconds": 109047,
        },
    )
    events_full = [ev async for ev in runner.start_stream(req)]
    system_full = str(captured_payload["system"])
    assert "disk=179.23 GB free of 225.4 GB total (15.8% used)" in system_full
    assert "memory=3.52/7.37 GB (47.7% used)" in system_full
    assert "temp=51.3 C" in system_full
    assert "load_1m=0.05" in system_full
    assert "uptime_seconds=109047" in system_full
    assert events_full[-1].type == KiroEventType.RESULT

    captured_payload.clear()
    monkeypatch.setattr(
        "app.kiro.runner.get_node_metrics",
        lambda *_args, **_kwargs: {
            "hostname": "edge-node-01",
            "os": "Linux",
            "os_release": "5.15.148-tegra",
            "architecture": "aarch64",
            "cpu_count": 6,
            "python_version": "3.10.12",
            "disk": {"free_gb": 179.23, "total_gb": 225.4, "used_pct": 15.8},
            "services": [
                {"name": "kirodesk-api", "active_state": "active", "sub_state": "running", "memory_mb": 43.9},
            ],
        },
    )
    events_svc = [ev async for ev in runner.start_stream(req)]
    system_svc = str(captured_payload["system"])
    assert "services=[kirodesk-api=active(running)/43.9 MB]" in system_svc
    assert events_svc[-1].type == KiroEventType.RESULT


@pytest.mark.asyncio
async def test_local_board_health_query_returns_real_telemetry_and_services_tables(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _make_workspace(tmp_path)
    monkeypatch.setattr(
        "app.kiro.runner.get_node_metrics",
        lambda *_args, **_kwargs: {
            "hostname": "edge-node-01",
            "os": "Linux",
            "os_release": "5.15.148-tegra",
            "architecture": "aarch64",
            "cpu_count": 6,
            "python_version": "3.10.12",
            "disk": {"free_gb": 179.23, "used_gb": 35.8, "total_gb": 225.4, "used_pct": 15.8},
            "memory": {"used_gb": 3.52, "total_gb": 7.37, "used_pct": 47.7},
            "temp_c": 51.3,
            "load_avg": [0.05, 0.02, 0.01],
            "uptime_seconds": 109047,
            "services": [
                {"name": "kirodesk-api", "active_state": "active", "sub_state": "running", "memory_mb": 43.9},
                {"name": "kirodesk-agent", "active_state": "active", "sub_state": "running", "memory_mb": 25.3},
                {"name": "ollama", "active_state": "active", "sub_state": "running", "memory_mb": 2273.4},
            ],
        },
    )

    async def _fail_if_called(*_args: object, **_kwargs: object) -> object:
        raise AssertionError("Board health telemetry query should not call Ollama")

    monkeypatch.setattr("httpx.AsyncClient.post", _fail_if_called)

    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.LOCAL,
        kiro_workspace_root=tmp_path,
        kirodesk_node_name="edge-node-01",
    )
    runner = KiroRunner(settings, SessionRunGuard(max_runs_per_session=3))

    table_req = KiroRunRequest(
        session_id="board-health-table",
        prompt="Check this board with its tools and summarise temperature, memory, disk and services in a short table.",
        mode_override=EngineMode.LOCAL,
    )
    table_events = [ev async for ev in runner.start_stream(table_req)]
    assert table_events[-1].type == KiroEventType.RESULT
    assert table_events[-1].payload["credits_used"] == 0
    out = str(table_events[-1].payload["output"])
    assert "### Host telemetry" in out
    assert "### Services" in out
    assert "`kirodesk-api` | active (running) | 43.9 MB" in out
    assert "`kirodesk-agent` | active (running) | 25.3 MB" in out
    assert "`ollama` | active (running) | 2.22 GB" in out
    assert "kiro-engine" not in out
    assert out.count("51.3") == 1

    bullets_req = KiroRunRequest(
        session_id="board-health-bullets",
        prompt="Summarize board health in 3 short bullets",
        mode_override=EngineMode.LOCAL,
    )
    bullet_events = [ev async for ev in runner.start_stream(bullets_req)]
    assert bullet_events[-1].type == KiroEventType.RESULT
    assert bullet_events[-1].payload["credits_used"] == 0
    bullet_out = str(bullet_events[-1].payload["output"])
    lines = [ln for ln in bullet_out.splitlines() if ln.startswith("- ")]
    assert len(lines) == 3
    assert "51.3°C" in bullet_out
    assert "179.23 GB free" in bullet_out
    assert "kirodesk-api" in bullet_out


@pytest.mark.asyncio
async def test_ndjson_and_runner_parse_kiro_v3_stream_json_without_duplication(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _make_workspace(tmp_path)

    started = parse_ndjson_line('{"type":"RunStarted","data":{"engine":"v3"}}')
    assert started is not None
    assert started.type == KiroEventType.PROGRESS
    assert "v3" in started.summary

    meta = parse_ndjson_line('{"type":"Metadata","data":{"sessionId":"abc"}}')
    assert meta is not None
    assert meta.type == KiroEventType.PROGRESS

    tool_ev = parse_ndjson_line(
        json.dumps(
            {
                "type": "SessionUpdate",
                "data": {"sessionUpdate": "tool_call", "title": "fs_write", "status": "running"},
            }
        )
    )
    assert tool_ev is not None
    assert tool_ev.type == KiroEventType.APPROVAL_REQUIRED

    chunk_line = json.dumps(
        {
            "type": "SessionUpdate",
            "data": {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": "Four specs found."},
            },
        }
    )
    finished_line = json.dumps({"type": "RunFinished", "finalText": "Four specs found."})

    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: True)

    class _FakeStdout:
        def __init__(self, lines: list[bytes]) -> None:
            self._lines = list(lines)

        async def readline(self) -> bytes:
            if not self._lines:
                return b""
            return self._lines.pop(0)

    class _FakeProc:
        returncode = 0
        stdout = _FakeStdout(
            [
                b'{"type":"RunStarted","data":{"engine":"v3"}}\n',
                (chunk_line + "\n").encode("utf-8"),
                (finished_line + "\n").encode("utf-8"),
            ]
        )

        def terminate(self) -> None:
            pass

        def kill(self) -> None:
            pass

        async def wait(self) -> int:
            return 0

    monkeypatch.setattr("asyncio.create_subprocess_exec", AsyncMock(return_value=_FakeProc()))

    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.KIRO_CLI,
        kiro_workspace_root=tmp_path,
    )
    runner = KiroRunner(settings, SessionRunGuard(max_runs_per_session=2))
    req = KiroRunRequest(session_id="v3-parse", prompt="List specs", mode_override=EngineMode.KIRO_CLI)

    events = [ev async for ev in runner.start_stream(req, allow_live_in_tests=True)]
    assert events[-1].type == KiroEventType.RESULT
    assert events[-1].payload["output"] == "Four specs found."


def test_api_security_headers_and_body_size_limit(tmp_path: Path) -> None:
    _make_workspace(tmp_path)
    app = create_app()
    test_settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.MOCK,
        kiro_workspace_root=tmp_path,
        kirodesk_operator_token="op-secret-token",
    )
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_run_guard] = lambda: SessionRunGuard(max_runs_per_session=3)

    client = TestClient(app)

    health_resp = client.get("/health")
    assert health_resp.status_code == 200
    assert health_resp.headers["X-Content-Type-Options"] == "nosniff"

    headers = {"Authorization": "Bearer op-secret-token"}
    status_resp = client.get("/api/kiro/status?session_id=s-sec", headers=headers)
    assert status_resp.status_code == 200
    assert status_resp.headers["X-Content-Type-Options"] == "nosniff"
    assert status_resp.headers["Cache-Control"] == "no-store"

    oversize_resp = client.post(
        "/api/kiro/runs/stream",
        headers={**headers, "Content-Type": "application/json"},
        content=b"{" + b"x" * 262_200 + b"}",
    )
    assert oversize_resp.status_code == 413
    assert oversize_resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"
    assert oversize_resp.headers["X-Content-Type-Options"] == "nosniff"
    assert oversize_resp.headers["Cache-Control"] == "no-store"


def test_build_argv_adds_sandbox_and_mcp_flags_only_when_requested() -> None:
    from app.kiro.runner import build_kiro_argv

    plain = build_kiro_argv("kiro-cli", "hi", ["fs_read"], engine="v3")
    assert "--sandbox" not in plain
    assert "--require-mcp-startup" not in plain

    hardened = build_kiro_argv("kiro-cli", "hi", ["fs_read"], engine="v3", sandbox=True, require_mcp_startup=True)
    assert "--sandbox" in hardened
    assert "--require-mcp-startup" in hardened
    assert hardened[-2:] == ["--", "hi"]

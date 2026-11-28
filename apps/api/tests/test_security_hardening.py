"""Security hardening: engine mode ceiling, server-bound approvals and trust-tool policy."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.config import Settings
from app.kiro.grants import ApprovalGrantStore
from app.kiro.guard import SessionRunGuard
from app.kiro.runner import KiroRunner
from app.kiro.types import EngineMode, KiroEngineError, KiroRunRequest

SID = "sess_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"


def _update(update: dict[str, object]) -> str:
    return json.dumps({"type": "sessionUpdate", "data": {"sessionId": SID, "update": update}})


def _info(kind: str, **fields: object) -> str:
    return _update({"sessionUpdate": "session_info_update", "_meta": {"kiro": {"kind": kind, **fields}}})


GATED_WRITE = [
    _update({"sessionUpdate": "tool_call", "toolCallId": "w1", "title": "Write File", "rawInput": {"path": "a.txt"}}),
    _info(
        "pending_interaction",
        pendingInteraction={
            "toolCallId": "w1",
            "interactionType": "tool_approval",
            "question": "Write File",
            "options": [{"optionId": "accept", "name": "Allow", "kind": "allow_once"}],
        },
    ),
    _info("interaction_resolved", toolCallId="w1", outcome="cancelled"),
]
FINISHED = [json.dumps({"type": "runFinished", "data": {"sessionId": SID, "finalText": "Done."}})]


def _fake_cli(monkeypatch: pytest.MonkeyPatch, scripts: list[list[str]]) -> list[list[str]]:
    """Each spawned process replays the next script; returns the argv of every spawn."""
    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: True)
    spawned: list[list[str]] = []

    async def _fake_exec(*argv: str, **_kwargs: object) -> object:
        lines = [(line + "\n").encode() for line in scripts[len(spawned)]]
        spawned.append(list(argv))

        class _Stdout:
            async def readline(self) -> bytes:
                return lines.pop(0) if lines else b""

        class _Proc:
            returncode: int | None = None
            stdout = _Stdout()

            def terminate(self) -> None:
                self.returncode = -15

            def kill(self) -> None:
                self.returncode = -9

            async def wait(self) -> int:
                return 0

        return _Proc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", _fake_exec)
    return spawned


def _runner(tmp_path: Path, mode: EngineMode = EngineMode.KIRO_CLI, grants: ApprovalGrantStore | None = None) -> KiroRunner:
    settings = Settings(_env_file=None, kiro_engine_mode=mode, kiro_workspace_root=tmp_path)
    return KiroRunner(settings, SessionRunGuard(max_runs_per_session=10), grants)


def test_local_board_refuses_kiro_cli_but_allows_local(tmp_path: Path) -> None:
    local_board = _runner(tmp_path, EngineMode.LOCAL)
    with pytest.raises(KiroEngineError) as exc:
        local_board.start_stream(KiroRunRequest(session_id="s", prompt="x", mode_override=EngineMode.KIRO_CLI))
    assert exc.value.code == "KIRO_MODE_FORBIDDEN" and exc.value.status_code == 403
    assert local_board.resolve_mode(KiroRunRequest(session_id="s", prompt="x")) == EngineMode.LOCAL

    cli_board = _runner(tmp_path, EngineMode.KIRO_CLI)
    assert cli_board.resolve_mode(KiroRunRequest(session_id="s", prompt="x", mode_override=EngineMode.LOCAL)) == EngineMode.LOCAL
    assert cli_board.resolve_mode(KiroRunRequest(session_id="s", prompt="x")) == EngineMode.KIRO_CLI


@pytest.mark.asyncio
async def test_write_is_trusted_only_for_the_prompt_the_board_raised(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    spawned = _fake_cli(monkeypatch, [GATED_WRITE, FINISHED])
    runner = _runner(tmp_path)

    # Without a prompt from Kiro, a client cannot grant itself write access.
    with pytest.raises(KiroEngineError) as exc:
        runner.start_stream(
            KiroRunRequest(session_id="u1_chat", prompt="go", approve_tools=["fs_write"], resume_id=SID),
            allow_live_in_tests=True,
        )
    assert exc.value.code == "APPROVAL_NOT_GRANTED"
    assert spawned == []

    events = [ev async for ev in runner.start_stream(KiroRunRequest(session_id="u1_chat", prompt="write a.txt"), allow_live_in_tests=True)]
    pending = events[-1].payload["pending"]
    assert events[-1].payload["status"] == "awaiting_input"
    assert pending["approve_token"] == "fs_write" and pending["approval_id"]

    # Another session cannot use this approval.
    with pytest.raises(KiroEngineError) as exc:
        runner.start_stream(
            KiroRunRequest(session_id="u2_chat", prompt="go", approve_tools=["fs_write"], resume_id=SID),
            allow_live_in_tests=True,
        )
    assert exc.value.code == "APPROVAL_NOT_GRANTED"

    resumed = KiroRunRequest(session_id="u1_chat", prompt="Approved.", approve_tools=["fs_write"], resume_id=SID)
    _ = [ev async for ev in runner.start_stream(resumed, allow_live_in_tests=True)]
    argv = spawned[-1]
    assert "fs_write" in argv[argv.index("--trust-tools") + 1].split(",")

    # The approval is single use.
    with pytest.raises(KiroEngineError) as exc:
        runner.start_stream(resumed, allow_live_in_tests=True)
    assert exc.value.code == "APPROVAL_NOT_GRANTED"


def test_grants_expire_and_need_the_same_kiro_session() -> None:
    store = ApprovalGrantStore()
    store.issue(session_id="s", kiro_session_id="k1", token="fs_write")
    with pytest.raises(KiroEngineError):
        store.consume(session_id="s", resume_id="k2", tokens=["fs_write"])
    with pytest.raises(KiroEngineError):
        store.consume(session_id="s", resume_id="k1", tokens=["execute_bash"])
    store.consume(session_id="s", resume_id="k1", tokens=["fs_write"])

    expired = ApprovalGrantStore(ttl_seconds=0)
    expired.issue(session_id="s", kiro_session_id="k1", token="fs_write")
    with pytest.raises(KiroEngineError):
        expired.consume(session_id="s", resume_id="k1", tokens=["fs_write"])

    # A grant without a Kiro session can never be resumed.
    orphan = ApprovalGrantStore()
    orphan.issue(session_id="s", kiro_session_id=None, token="fs_write")
    with pytest.raises(KiroEngineError):
        orphan.consume(session_id="s", resume_id=None, tokens=["fs_write"])


@pytest.mark.parametrize("value", ["fs_read,write", "fs_read,shell", "fs_write", "execute_bash", "fs_read,-a", "--trust-all-tools", "fs_*"])
def test_trust_tools_config_rejects_write_shell_and_options(value: str) -> None:
    with pytest.raises(ValueError):
        Settings(_env_file=None, kiro_trust_tools=value)


def test_trust_tools_config_keeps_read_only_tools() -> None:
    assert Settings(_env_file=None, kiro_trust_tools="fs_read, grep,glob").kiro_trust_tools == "fs_read,grep,glob"

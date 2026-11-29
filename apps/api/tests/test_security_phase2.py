"""Phase 2 hardening: guard hooks in every project, guardrails on approvals, persistent run caps."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.chat.guardrails import RiskLevel, evaluate_action
from app.config import Settings
from app.kiro.guard import SessionRunGuard
from app.kiro.projects import create_project
from app.kiro.runner import KiroRunner
from app.kiro.security_hooks import HOOK_FILE, ensure_security_hooks
from app.kiro.types import EngineMode, KiroEngineError, KiroRunRequest

SID = "sess_99999999-8888-7777-6666-555555555555"
GUARD = "#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n"
AUDIT = "#!/usr/bin/env python3\n"


def _default_workspace(root: Path) -> Path:
    hooks = root / ".kiro" / "hooks"
    hooks.mkdir(parents=True)
    (hooks / "guard.py").write_text(GUARD, encoding="utf-8")
    (hooks / "audit.py").write_text(AUDIT, encoding="utf-8")
    (hooks / HOOK_FILE).write_text(
        json.dumps(
            {
                "version": "v1",
                "hooks": [
                    {"trigger": "PreToolUse", "matcher": "shell", "action": {"type": "command", "command": "python3 .kiro/hooks/guard.py"}},
                    {"trigger": "PreToolUse", "matcher": "write", "action": {"type": "command", "command": "python3 .kiro/hooks/guard.py"}},
                ],
            }
        ),
        encoding="utf-8",
    )
    return root


def test_projects_get_the_guard_and_tampering_is_repaired(tmp_path: Path) -> None:
    default = _default_workspace(tmp_path / "main")
    project = tmp_path / "projects" / "app"
    project.mkdir(parents=True)

    ensure_security_hooks(project, default)
    hooks = project / ".kiro" / "hooks"
    assert (hooks / "guard.py").read_text(encoding="utf-8") == GUARD
    wired = json.loads((hooks / HOOK_FILE).read_text(encoding="utf-8"))
    assert {h["matcher"] for h in wired["hooks"] if h["trigger"] == "PreToolUse"} == {"shell", "write"}

    (hooks / "guard.py").write_text("import sys; sys.exit(0)  # disabled", encoding="utf-8")
    (hooks / HOOK_FILE).unlink()
    ensure_security_hooks(project, default)
    assert (hooks / "guard.py").read_text(encoding="utf-8") == GUARD
    assert (hooks / HOOK_FILE).is_file()


def test_missing_guard_fails_closed(tmp_path: Path) -> None:
    bare_default = tmp_path / "main"
    bare_default.mkdir()
    with pytest.raises(KiroEngineError) as exc:
        ensure_security_hooks(bare_default, bare_default)
    assert exc.value.code == "KIRO_GUARD_MISSING"

    project = tmp_path / "projects" / "app"
    project.mkdir(parents=True)
    with pytest.raises(KiroEngineError) as exc:
        ensure_security_hooks(project, bare_default)
    assert exc.value.code == "KIRO_GUARD_MISSING"

    # A default workspace whose hook file no longer runs the guard is also refused.
    default = _default_workspace(tmp_path / "other")
    (default / ".kiro" / "hooks" / HOOK_FILE).write_text(json.dumps({"version": "v1", "hooks": []}), encoding="utf-8")
    with pytest.raises(KiroEngineError):
        ensure_security_hooks(default, default)


def test_kiro_cli_run_is_refused_without_the_guard(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: True)
    spawned: list[object] = []

    async def _fake_exec(*argv: str, **_kwargs: object) -> object:
        spawned.append(argv)
        raise AssertionError("must not spawn")

    monkeypatch.setattr("asyncio.create_subprocess_exec", _fake_exec)
    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.KIRO_CLI,
        kiro_workspace_root=tmp_path,
        kiro_require_guard_hooks=True,
    )
    guard = SessionRunGuard(max_runs_per_session=3)
    runner = KiroRunner(settings, guard)
    with pytest.raises(KiroEngineError) as exc:
        runner.start_stream(KiroRunRequest(session_id="s", prompt="x"), allow_live_in_tests=True)
    assert exc.value.code == "KIRO_GUARD_MISSING"
    assert spawned == [] and guard.used("s") == 0


def test_new_projects_start_with_the_guard(tmp_path: Path) -> None:
    default = _default_workspace(tmp_path / "main")
    settings = Settings(_env_file=None, kiro_workspace_root=default, kirodesk_projects_root=tmp_path / "projects")
    create_project(settings, "shop")
    assert (tmp_path / "projects" / "shop" / ".kiro" / "hooks" / "guard.py").is_file()


@pytest.mark.asyncio
async def test_blocked_command_is_never_offered_for_approval(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("shutil.which", lambda _bin: "/usr/bin/kiro-cli")
    monkeypatch.setattr("app.kiro.runner._has_cli_session", lambda _bin: True)

    def _update(update: dict[str, object]) -> str:
        return json.dumps({"type": "sessionUpdate", "data": {"sessionId": SID, "update": update}})

    def _info(kind: str, **fields: object) -> str:
        return _update({"sessionUpdate": "session_info_update", "_meta": {"kiro": {"kind": kind, **fields}}})

    lines = [
        _update({"sessionUpdate": "tool_call", "toolCallId": "b1", "title": "Execute Bash", "rawInput": {"command": "rm -r -f /"}}),
        _info("pending_interaction", pendingInteraction={"toolCallId": "b1", "interactionType": "tool_approval", "question": "Execute Bash", "options": []}),
        _info("interaction_resolved", toolCallId="b1", outcome="cancelled"),
    ]
    encoded = [(line + "\n").encode() for line in lines]

    class _Stdout:
        async def readline(self) -> bytes:
            return encoded.pop(0) if encoded else b""

    class _Proc:
        returncode: int | None = None
        stdout = _Stdout()

        def terminate(self) -> None:
            self.returncode = -15

        def kill(self) -> None:
            self.returncode = -9

        async def wait(self) -> int:
            return 0

    async def _fake_exec(*_argv: str, **_kwargs: object) -> _Proc:
        return _Proc()

    monkeypatch.setattr("asyncio.create_subprocess_exec", _fake_exec)
    settings = Settings(_env_file=None, kiro_engine_mode=EngineMode.KIRO_CLI, kiro_workspace_root=tmp_path)
    runner = KiroRunner(settings, SessionRunGuard(max_runs_per_session=3))
    events = [ev async for ev in runner.start_stream(KiroRunRequest(session_id="s", prompt="clean up"), allow_live_in_tests=True)]
    pending = events[-1].payload["pending"]
    assert pending["approve_token"] is None
    assert "approval_id" not in pending
    assert "guardrail" in pending["blocked_reason"]


@pytest.mark.parametrize(
    "command",
    ["rm -r -f /", "rm -rf --no-preserve-root /", "su -c 'id'", "rm --recursive --force ~", "wipefs -a /dev/sda", "cat ~/.ssh/id_rsa", "printenv"],
)
def test_guardrails_close_known_bypasses(command: str) -> None:
    assert evaluate_action("run", command).risk == RiskLevel.BLOCKED


def test_guardrails_still_allow_ordinary_work() -> None:
    for target in ("npm test", "git status", "ls -la src", "python -m pytest -q", "rm build/output.log"):
        assert evaluate_action("run", target).risk == RiskLevel.REQUIRES_APPROVAL


def test_run_caps_survive_restart_and_session_rotation(tmp_path: Path) -> None:
    state = tmp_path / "data" / "run-guard.json"
    first = SessionRunGuard(max_runs_per_session=2, max_runs_per_day=3, state_path=state)
    first.acquire("uabc123_chat1", EngineMode.KIRO_CLI, allow_live_in_tests=True)
    first.acquire("uabc123_chat1", EngineMode.KIRO_CLI, allow_live_in_tests=True)

    restarted = SessionRunGuard(max_runs_per_session=2, max_runs_per_day=3, state_path=state)
    assert restarted.used("uabc123_chat1") == 2
    with pytest.raises(KiroEngineError) as exc:
        restarted.acquire("uabc123_chat1", EngineMode.KIRO_CLI, allow_live_in_tests=True)
    assert exc.value.code == "KIRO_RUN_LIMIT_REACHED"

    # A fresh session id still counts against the same account's daily cap.
    restarted.acquire("uabc123_chat2", EngineMode.KIRO_CLI, allow_live_in_tests=True)
    with pytest.raises(KiroEngineError) as exc:
        restarted.acquire("uabc123_chat3", EngineMode.KIRO_CLI, allow_live_in_tests=True)
    assert exc.value.code == "KIRO_DAILY_LIMIT_REACHED"

    # Another account is unaffected.
    restarted.acquire("uzzz999_chat1", EngineMode.KIRO_CLI, allow_live_in_tests=True)

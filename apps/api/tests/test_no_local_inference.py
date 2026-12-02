"""A board with no on-board model never routes a turn to Ollama."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.config import Settings
from app.kiro.guard import SessionRunGuard
from app.kiro.runner import KiroRunner
from app.kiro.types import EngineMode, KiroEngineError, KiroRunRequest
from app.router.intent import classify_intent


def _runner(tmp_path: Path, **overrides: object) -> KiroRunner:
    settings = Settings(_env_file=None, kiro_workspace_root=tmp_path, kirodesk_local_inference="off", **overrides)
    return KiroRunner(settings, SessionRunGuard(3))


@pytest.mark.parametrize("prompt", ["hi", "status", "summarize this", "x" * 50])
def test_light_prompts_go_to_kiro(prompt: str) -> None:
    decision = classify_intent(prompt, default_mode=EngineMode.KIRO_CLI, local_inference=False)
    assert decision.target_mode == EngineMode.KIRO_CLI
    assert decision.recommended_live_mode == EngineMode.KIRO_CLI


def test_local_still_default_when_enabled() -> None:
    assert classify_intent("hi", default_mode=EngineMode.LOCAL).target_mode == EngineMode.LOCAL


def test_local_override_is_refused(tmp_path: Path) -> None:
    runner = _runner(tmp_path, kiro_engine_mode=EngineMode.KIRO_CLI)
    request = KiroRunRequest(session_id="s1", prompt="hi", mode_override=EngineMode.LOCAL)
    with pytest.raises(KiroEngineError) as err:
        runner.resolve_mode(request)
    assert err.value.code == "LOCAL_INFERENCE_DISABLED"


def test_local_board_mode_is_refused(tmp_path: Path) -> None:
    runner = _runner(tmp_path, kiro_engine_mode=EngineMode.LOCAL)
    with pytest.raises(KiroEngineError):
        runner.resolve_mode(KiroRunRequest(session_id="s1", prompt="hi"))


def test_kiro_cli_board_resolves_to_kiro(tmp_path: Path) -> None:
    runner = _runner(tmp_path, kiro_engine_mode=EngineMode.KIRO_CLI)
    assert runner.resolve_mode(KiroRunRequest(session_id="s1", prompt="hi")) == EngineMode.KIRO_CLI


def test_auto_follows_gpu_detection(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.edge.gpu as gpu

    settings = Settings(_env_file=None, kirodesk_local_inference="auto")
    monkeypatch.setattr(gpu, "board_has_gpu", lambda: False)
    assert settings.local_inference_enabled is False
    monkeypatch.setattr(gpu, "board_has_gpu", lambda: True)
    assert settings.local_inference_enabled is True

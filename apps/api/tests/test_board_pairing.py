"""Tests for the edge agent's pairing flow (claim a code, store the device token safely)."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

import httpx
import pytest


def _agent() -> ModuleType:
    path = Path(__file__).resolve().parents[2] / "board-agent" / "desk_agent.py"
    spec = importlib.util.spec_from_file_location("kirodesk_board_agent_pairing", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _Resp:
    def __init__(self, status: int, payload: dict[str, object]) -> None:
        self.status_code = status
        self._payload = payload

    def json(self) -> dict[str, object]:
        return self._payload


def test_cloud_url_must_be_https_except_loopback() -> None:
    agent = _agent()
    assert agent.validate_cloud_url("https://cloud.example.dev/path?x=1") == "https://cloud.example.dev"
    assert agent.validate_cloud_url("http://127.0.0.1:8787") == "http://127.0.0.1:8787"
    for bad in ("http://cloud.example.dev", "ftp://cloud.example.dev", "https://", "cloud.example.dev"):
        with pytest.raises(ValueError):
            agent.validate_cloud_url(bad)
    assert agent.relay_url_for("https://cloud.example.dev") == "wss://cloud.example.dev/v1/agent/connect"
    assert agent.relay_url_for("http://localhost:8787") == "ws://localhost:8787/v1/agent/connect"


def test_claim_pairing_validates_code_before_any_network_call(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    calls: list[str] = []
    monkeypatch.setattr(httpx, "post", lambda *a, **k: calls.append("called") or _Resp(201, {}))
    for bad in ("", "KD-12", "kd-abcd-efg", "KD-ABCD-EFGH-IJKL", "'; DROP TABLE"):
        with pytest.raises(ValueError):
            agent.claim_pairing("https://cloud.example.dev", bad)
    assert calls == []


def test_claim_pairing_success_and_failures(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    seen: dict[str, object] = {}

    def fake_post(url: str, **kwargs: object) -> _Resp:
        seen["url"] = url
        seen["json"] = kwargs["json"]
        seen["redirects"] = kwargs.get("follow_redirects")
        return _Resp(201, {"ok": True, "data": {"device_id": "dev123", "device_token": "tok-secret"}})

    monkeypatch.setattr(httpx, "post", fake_post)
    result = agent.claim_pairing("https://cloud.example.dev", " kd-abcd-ef23 ", name="Rack 1")
    assert result == {"device_id": "dev123", "device_token": "tok-secret"}
    assert seen["url"] == "https://cloud.example.dev/v1/pairing/claim"
    assert seen["json"]["code"] == "KD-ABCD-EF23" and seen["json"]["name"] == "Rack 1"  # type: ignore[index]
    assert seen["redirects"] is False

    monkeypatch.setattr(httpx, "post", lambda *a, **k: _Resp(404, {}))
    with pytest.raises(RuntimeError, match="invalid or expired"):
        agent.claim_pairing("https://cloud.example.dev", "KD-ABCD-EF23")
    monkeypatch.setattr(httpx, "post", lambda *a, **k: _Resp(429, {}))
    with pytest.raises(RuntimeError, match="Too many"):
        agent.claim_pairing("https://cloud.example.dev", "KD-ABCD-EF23")
    monkeypatch.setattr(httpx, "post", lambda *a, **k: _Resp(201, {"data": {"device_id": "x"}}))
    with pytest.raises(RuntimeError, match="Unexpected"):
        agent.claim_pairing("https://cloud.example.dev", "KD-ABCD-EF23")


def test_env_file_update_keeps_other_keys_and_rejects_bad_keys(tmp_path: Path) -> None:
    agent = _agent()
    env = tmp_path / "etc" / "agent.env"
    agent.write_env_values(env, {"CLOUD_RELAY_URL": "wss://a/v1/agent/connect", "DEVICE_TOKEN": "old"})
    env.write_text(env.read_text(encoding="utf-8") + "LOCAL_API_URL=http://127.0.0.1:8000\n", encoding="utf-8")

    agent.write_env_values(env, {"DEVICE_TOKEN": "new"})
    lines = env.read_text(encoding="utf-8").splitlines()
    assert "DEVICE_TOKEN=new" in lines and "DEVICE_TOKEN=old" not in lines
    assert "LOCAL_API_URL=http://127.0.0.1:8000" in lines and "CLOUD_RELAY_URL=wss://a/v1/agent/connect" in lines
    assert sum(1 for line in lines if line.startswith("DEVICE_TOKEN=")) == 1

    for bad in ("lower", "A B", "X=Y", ""):
        with pytest.raises(ValueError):
            agent.write_env_values(env, {bad: "v"})


def test_pair_main_never_prints_the_token(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    agent = _agent()
    monkeypatch.setattr(
        agent, "claim_pairing", lambda *a, **k: {"device_id": "dev9", "device_token": "super-secret-token"}
    )
    env = tmp_path / "agent.env"
    code = agent.pair_main(["--pair", "KD-ABCD-EF23", "--cloud-url", "https://cloud.example.dev", "--env-file", str(env)])
    out = capsys.readouterr()
    assert code == 0
    assert "super-secret-token" not in out.out + out.err
    assert "DEVICE_TOKEN=super-secret-token" in env.read_text(encoding="utf-8")
    assert "CLOUD_RELAY_URL=wss://cloud.example.dev/v1/agent/connect" in env.read_text(encoding="utf-8")

    assert agent.pair_main(["--pair", "KD-ABCD-EF23", "--env-file", str(env)]) == 2  # missing cloud url

    def boom(*_a: object, **_k: object) -> dict[str, str]:
        raise RuntimeError("Pairing code is invalid or expired. Generate a new one in the cockpit.")

    monkeypatch.setattr(agent, "claim_pairing", boom)
    assert agent.pair_main(["--pair", "KD-ABCD-EF23", "--cloud-url", "https://c.dev", "--env-file", str(env)]) == 1

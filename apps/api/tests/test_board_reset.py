"""Removing a board resets it: the agent forgets its pairing and returns to setup mode."""

from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path
from types import ModuleType
from typing import Any

import httpx
import pytest


def _agent() -> ModuleType:
    path = Path(__file__).resolve().parents[2] / "board-agent" / "desk_agent.py"
    spec = importlib.util.spec_from_file_location("kirodesk_board_agent_reset", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _env(tmp_path: Path) -> Path:
    env = tmp_path / "agent.env"
    env.write_text("LOCAL_API_URL=http://127.0.0.1:8000\nDEVICE_TOKEN=secret-token\nCLOUD_RELAY_URL=wss://relay.example/v1/agent/connect\nCLOUD_URL=https://relay.example\n")
    return env


def test_unpair_removes_only_the_pairing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    env = _env(tmp_path)
    monkeypatch.setenv("DEVICE_TOKEN", "secret-token")
    monkeypatch.setenv("CLOUD_RELAY_URL", "wss://relay.example/v1/agent/connect")
    agent.unpair(env)
    text = env.read_text()
    assert "DEVICE_TOKEN" not in text and "CLOUD_RELAY_URL" not in text
    assert "LOCAL_API_URL=http://127.0.0.1:8000" in text and "CLOUD_URL=https://relay.example" in text
    import os

    assert "DEVICE_TOKEN" not in os.environ and "CLOUD_RELAY_URL" not in os.environ


def _client(status: int) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"ok": status == 200, "data": {}})

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.parametrize(
    ("frame", "status", "expected"),
    [
        ({"id": "1", "method": "POST", "path": "/api/kiro/auth/factory-reset", "body": '{"confirm":"RESET"}'}, 200, True),
        ({"id": "2", "method": "POST", "path": "/api/kiro/auth/factory-reset"}, 502, False),
        ({"id": "3", "method": "GET", "path": "/api/kiro/auth/factory-reset"}, 200, False),
        ({"id": "4", "method": "POST", "path": "/api/kiro/auth/logout"}, 200, False),
    ],
)
def test_only_a_successful_factory_reset_unpairs(frame: dict[str, Any], status: int, expected: bool) -> None:
    agent = _agent()
    calls: list[bool] = []
    sent: list[dict[str, Any]] = []

    async def send(reply: dict[str, Any]) -> None:
        sent.append(reply)

    async def go() -> None:
        async with _client(status) as client:
            await agent._serve_frame(frame, client, "http://127.0.0.1:8000", "op", send, lambda: calls.append(True))

    asyncio.run(go())
    assert sent and sent[0]["status"] == status  # the reply always goes back first
    assert bool(calls) is expected


class _Rejected(Exception):
    pass


class _Response:
    def __init__(self, status: int, body: bytes = b"", headers: dict[str, str] | None = None) -> None:
        self.status_code = status
        self.body = body
        self.headers = headers or {}


REMOVED_BODY = json.dumps({"ok": False, "error": {"code": "BOARD_REMOVED", "message": "removed"}}).encode()


def _run_loop(agent: ModuleType, env: Path, monkeypatch: pytest.MonkeyPatch, responses: list[_Response], reset_ok: bool = True) -> tuple[list[int], list[str]]:
    """Feed connection answers to the agent; stop with CancelledError when they run out."""
    attempts: list[int] = []
    reset_calls: list[str] = []

    def fake_connect(*_args: Any, **_kwargs: Any) -> Any:
        attempts.append(1)
        if len(attempts) > len(responses):
            raise asyncio.CancelledError
        raise agent.InvalidStatus(responses[len(attempts) - 1])

    async def fake_reset(_client: Any, _url: str, token: str | None) -> bool:
        reset_calls.append(token or "")
        return reset_ok

    async def no_sleep(_seconds: float) -> None:
        return None

    monkeypatch.setattr(agent.websockets, "connect", fake_connect)
    monkeypatch.setattr(agent, "reset_local_kiro", fake_reset)
    monkeypatch.setattr(agent.asyncio, "sleep", no_sleep)
    try:
        asyncio.run(
            agent.run_agent_loop(
                relay_url="wss://relay.example/v1/agent/connect", device_token="secret-token", operator_token="op", env_file=env
            )
        )
    except asyncio.CancelledError:
        pass
    return attempts, reset_calls


def test_board_removed_resets_on_the_first_contact(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    env = _env(tmp_path)
    attempts, resets = _run_loop(agent, env, monkeypatch, [_Response(410, REMOVED_BODY)])
    assert attempts == [1] and resets == ["op"]
    assert "DEVICE_TOKEN" not in env.read_text()


def test_board_removed_header_alone_is_enough(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    env = _env(tmp_path)
    attempts, resets = _run_loop(agent, env, monkeypatch, [_Response(410, b"", {"X-KD-Board-Removed": "1"})])
    assert attempts == [1] and resets == ["op"]
    assert "DEVICE_TOKEN" not in env.read_text()


@pytest.mark.parametrize(
    "response",
    [
        _Response(401, json.dumps({"ok": False, "error": {"code": "DEVICE_UNAUTHORIZED"}}).encode()),
        _Response(401, REMOVED_BODY),  # the code alone, without the 410, is not a removal
        _Response(410, b"gone"),  # a 410 without the removal signal is not a removal
        _Response(410, json.dumps({"ok": False, "error": {"code": "SOMETHING_ELSE"}}).encode()),
        _Response(403, b""),
        _Response(503, b""),
    ],
)
def test_nothing_but_board_removed_ever_resets(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, response: _Response) -> None:
    agent = _agent()
    env = _env(tmp_path)
    attempts, resets = _run_loop(agent, env, monkeypatch, [response] * 8)
    assert len(attempts) == 9  # kept retrying every time
    assert resets == []
    assert "DEVICE_TOKEN=secret-token" in env.read_text()


def test_failed_sign_out_keeps_the_pairing_and_retries(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    env = _env(tmp_path)
    removed = _Response(410, REMOVED_BODY)
    attempts, resets = _run_loop(agent, env, monkeypatch, [removed, removed], reset_ok=False)
    assert resets == ["op", "op"]  # tried again on the next BOARD_REMOVED
    assert "DEVICE_TOKEN=secret-token" in env.read_text()  # never unpaired while still signed in


def test_reset_request_goes_to_loopback_with_the_operator_token() -> None:
    agent = _agent()
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"ok": True})

    async def go() -> bool:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await agent.reset_local_kiro(client, "http://127.0.0.1:8000", "op")

    assert asyncio.run(go()) is True
    assert str(seen[0].url) == "http://127.0.0.1:8000/api/kiro/auth/factory-reset"
    assert seen[0].headers["authorization"] == "Bearer op"
    assert json.loads(seen[0].content) == {"confirm": "RESET"}


def test_setup_label_uses_the_model_and_a_tag_never_the_hostname(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import socket

    agent = _agent()
    model = tmp_path / "model"
    model.write_bytes(b"NVIDIA Jetson Orin Nano Engineering Reference Developer Kit Super\x00")
    machine_id = tmp_path / "machine-id"
    machine_id.write_text("0123456789abcdef0123456789abcdef\n")
    monkeypatch.setattr(agent, "_MODEL_FILES", (str(model),))
    real_path = agent.Path
    monkeypatch.setattr(
        agent,
        "Path",
        lambda p: real_path(machine_id) if str(p) in ("/etc/machine-id", "/var/lib/dbus/machine-id") else real_path(p),
    )
    monkeypatch.setattr(socket, "gethostname", lambda: "boardhost")

    label = agent._setup_hostname()
    assert label.startswith("Jetson Orin Nano · ") and len(label.split(" · ")[1]) == 4
    assert "boardhost" not in label.lower()
    assert agent._setup_hostname() == label  # stable


def test_setup_label_falls_back_when_the_model_is_unknown(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    junk = tmp_path / "product_name"
    junk.write_text("To be filled by O.E.M.\n")
    monkeypatch.setattr(agent, "_MODEL_FILES", (str(junk), str(tmp_path / "missing")))
    assert agent.board_model() == "Edge board"


def test_reset_unpairs_even_when_the_relay_drops_the_socket(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Seen on a real board: after the reset the relay never answers our close, so the socket
    ends with ConnectionClosedError. The board must still unpair and return, not reconnect."""
    agent = _agent()
    env = _env(tmp_path)
    connects: list[int] = []

    class FakeSocket:
        def __init__(self) -> None:
            self.closed = asyncio.Event()

        async def send(self, _data: str) -> None:
            return None

        async def close(self) -> None:
            self.closed.set()

        def __aiter__(self) -> "FakeSocket":
            self._sent = False
            return self

        async def __anext__(self) -> str:
            if not self._sent:
                self._sent = True
                return json.dumps({"id": "r1", "method": "POST", "path": "/api/kiro/auth/factory-reset", "body": '{"confirm":"RESET"}'})
            await self.closed.wait()
            raise agent.websockets.exceptions.ConnectionClosedError(None, None)

    class FakeConnect:
        async def __aenter__(self) -> FakeSocket:
            return FakeSocket()

        async def __aexit__(self, *_exc: Any) -> bool:
            return False

    def fake_connect(*_args: Any, **kwargs: Any) -> FakeConnect:
        connects.append(1)
        assert kwargs.get("close_timeout") == 3
        return FakeConnect()

    async def ok_reply(frame: dict[str, Any], *_args: Any, **_kwargs: Any) -> dict[str, Any]:
        return {"id": frame["id"], "status": 200, "headers": {}, "body": "{}"}

    monkeypatch.setattr(agent.websockets, "connect", fake_connect)
    monkeypatch.setattr(agent, "handle_proxy_frame", ok_reply)

    asyncio.run(
        asyncio.wait_for(
            agent.run_agent_loop(relay_url="wss://relay.example/v1/agent/connect", device_token="secret-token", env_file=env),
            timeout=10,
        )
    )
    assert connects == [1]  # no reconnect after the reset
    assert "DEVICE_TOKEN" not in env.read_text()

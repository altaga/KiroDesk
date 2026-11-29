"""USB setup mode of the board agent: discovery, naming, board-initiated pairing and CORS."""

from __future__ import annotations

import importlib.util
import json
import time
import urllib.error
import urllib.request
from pathlib import Path
from types import ModuleType
from typing import Any

import httpx
import pytest

ORIGIN = "https://kirodesk.vercel.app"


def _agent() -> ModuleType:
    path = Path(__file__).resolve().parents[2] / "board-agent" / "desk_agent.py"
    spec = importlib.util.spec_from_file_location("kirodesk_board_agent_setup", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _fake_cloud(polls_before_paired: int = 1) -> tuple[Any, dict[str, int]]:
    seen = {"start": 0, "poll": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/pair/start":
            seen["start"] += 1
            body = json.loads(request.content)
            assert body["name"] and body["hostname"]
            return httpx.Response(201, json={"ok": True, "data": {"code": "ABCD-2345", "poll_token": "a" * 64, "expires_in": 600}})
        if request.url.path == "/v1/pair/poll":
            seen["poll"] += 1
            if seen["poll"] <= polls_before_paired:
                return httpx.Response(200, json={"ok": True, "data": {"status": "pending"}})
            return httpx.Response(
                200, json={"ok": True, "data": {"status": "paired", "device_id": "dev123", "device_token": "t" * 64}}
            )
        return httpx.Response(404)

    return (lambda: httpx.Client(transport=httpx.MockTransport(handler))), seen


def _request(url: str, method: str = "GET", body: dict[str, Any] | None = None, headers: dict[str, str] | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=5) as res:
            return res.status, dict(res.headers), json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as err:
        return err.code, dict(err.headers), json.loads(err.read() or b"{}")


def _start(
    agent: ModuleType,
    monkeypatch: pytest.MonkeyPatch,
    saved: list[tuple[str, str]],
    polls: int = 1,
    announce: bool = False,
):
    monkeypatch.setattr(agent, "SETUP_POLL_SECONDS", 0.05)
    monkeypatch.setattr(agent, "SETUP_ANNOUNCE_SECONDS", 0.05)
    factory, seen = _fake_cloud(polls)
    server = agent.SetupServer(
        cloud_url="https://kiro-desk-cloud.example.workers.dev",
        hosts=["127.0.0.1"],
        port=0,
        origins=[ORIGIN],
        on_paired=lambda device_id, token: saved.append((device_id, token)),
        client_factory=factory,
        paired_grace=0.2,
        announce=announce,
    )
    server.start()
    for _ in range(100):
        if "127.0.0.1" in server.ports:
            break
        time.sleep(0.02)
    return server, f"http://127.0.0.1:{server.ports['127.0.0.1']}/setup", seen


def test_unpaired_board_is_discoverable_and_pairs_after_confirmation(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    saved: list[tuple[str, str]] = []
    server, url, seen = _start(agent, monkeypatch, saved, polls=2)
    try:
        status, headers, body = _request(url)
        assert status == 200 and body["product"] == "kirodesk" and body["paired"] is False and body["code"] is None
        assert "Access-Control-Allow-Origin" not in headers  # no CORS for an unknown page

        status, _, body = _request(url, "POST", {"name": "Bench Jetson"}, {"Origin": ORIGIN})
        assert status == 200
        assert body["code"] == "ABCD-2345" and body["pair_status"] == "pending" and body["name"] == "Bench Jetson"

        # Posting again while pending does not ask the cloud for a second code.
        _request(url, "POST", {"name": "Bench Jetson"}, {"Origin": ORIGIN})
        assert seen["start"] == 1

        for _ in range(100):
            if saved:
                break
            time.sleep(0.05)
        assert saved == [("dev123", "t" * 64)]
        assert _request(url)[2]["paired"] is True
        assert _request(url, "POST", {"name": "x"}, {"Origin": ORIGIN})[0] == 409
        assert server.paired.wait(3)
    finally:
        server.stop()


def test_setup_refuses_other_pages_and_bad_names(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    server, url, seen = _start(agent, monkeypatch, [])
    try:
        assert _request(url, "POST", {"name": "Board"})[0] == 403
        assert _request(url, "POST", {"name": "Board"}, {"Origin": "https://evil.example"})[0] == 403
        assert _request(url, "POST", {"name": "   "}, {"Origin": ORIGIN})[0] == 400
        assert _request(url, "POST", {"name": "<script>"}, {"Origin": ORIGIN})[0] == 400
        assert seen["start"] == 0

        status, headers, _ = _request(
            url, "OPTIONS", headers={"Origin": ORIGIN, "Access-Control-Request-Private-Network": "true"}
        )
        assert status == 204
        assert headers.get("Access-Control-Allow-Origin") == ORIGIN
        assert headers.get("Access-Control-Allow-Private-Network") == "true"
        _, other, _ = _request(url, "OPTIONS", headers={"Origin": "https://evil.example"})
        assert "Access-Control-Allow-Origin" not in other
    finally:
        server.stop()


def test_board_announces_itself_and_pairs_without_the_browser_reaching_it(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    saved: list[tuple[str, str]] = []
    server, url, seen = _start(agent, monkeypatch, saved, polls=3, announce=True)
    try:
        for _ in range(100):
            if seen["start"]:
                break
            time.sleep(0.02)
        assert seen["start"] == 1  # asked KiroDesk for a Pair ID on its own, no POST /setup
        assert _request(url)[2]["code"] == "ABCD-2345"
        for _ in range(100):
            if saved:
                break
            time.sleep(0.05)
        assert saved == [("dev123", "t" * 64)]
        assert seen["start"] == 1  # no second announcement while the first was live
    finally:
        server.stop()


def test_pairing_rejects_unexpected_cloud_answers() -> None:
    agent = _agent()

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(201, json={"ok": True, "data": {"code": "not-a-code", "poll_token": "x"}})

    pairing = agent.BoardPairing(
        "https://kiro-desk-cloud.example.workers.dev",
        lambda *_: None,
        lambda: httpx.Client(transport=httpx.MockTransport(handler)),
    )
    with pytest.raises(RuntimeError):
        pairing.start("Board")
    assert pairing.snapshot()["pair_status"] == "idle"

"""Tests for the outbound board-agent SSRF, path allowlist, and frame proxy guards."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import ModuleType

import httpx
import pytest


def _load_desk_agent() -> ModuleType:
    agent_path = Path(__file__).resolve().parents[2] / "board-agent" / "desk_agent.py"
    spec = importlib.util.spec_from_file_location("kirodesk_board_agent", agent_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_validate_local_api_url_enforces_loopback_only() -> None:
    desk_agent = _load_desk_agent()

    assert desk_agent.validate_local_api_url("http://127.0.0.1:8000/") == "http://127.0.0.1:8000"
    assert desk_agent.validate_local_api_url("http://localhost:8000") == "http://localhost:8000"
    assert desk_agent.validate_local_api_url("http://[::1]:8000") == "http://[::1]:8000"

    for bad_url in (
        "http://169.254.169.254/latest/meta-data",
        "http://192.168.1.10:8000",
        "http://example.com:8000",
        "ftp://127.0.0.1:8000",
    ):
        with pytest.raises(ValueError):
            desk_agent.validate_local_api_url(bad_url)


def test_validate_proxy_path_enforces_health_and_api_prefix() -> None:
    desk_agent = _load_desk_agent()

    assert desk_agent.validate_proxy_path("/health") == "/health"
    assert desk_agent.validate_proxy_path("/api/edge/metrics") == "/api/edge/metrics"
    assert desk_agent.validate_proxy_path("/api/kiro/status?session_id=s1") == "/api/kiro/status?session_id=s1"

    for bad_path in (
        "/etc/passwd",
        "//evil.example.com/api/edge",
        "/api/../secret",
        "http://169.254.169.254/",
        "/api/edge/metrics\r\nX-Injected: 1",
    ):
        with pytest.raises(ValueError):
            desk_agent.validate_proxy_path(bad_path)


@pytest.mark.asyncio
async def test_handle_proxy_frame_blocks_bad_paths_and_forwards_valid() -> None:
    desk_agent = _load_desk_agent()

    received: list[dict[str, str]] = []

    async def edge_api(scope: dict, receive: object, send: object) -> None:
        """Minimal ASGI edge API that records the headers it actually receives."""
        received.append({k.decode(): v.decode() for k, v in scope["headers"]})
        await send({"type": "http.response.start", "status": 200, "headers": [
            (b"content-type", b"application/json"), (b"x-request-id", b"req-1")]})
        await send({"type": "http.response.body", "body": b'{"ok":true}'})

    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=edge_api))

    blocked = await desk_agent.handle_proxy_frame(
        {
            "id": "req-bad",
            "method": "GET",
            "path": "/etc/passwd",
            "headers": {},
            "body": "",
        },
        client,
        "http://127.0.0.1:8000",
        operator_token="op-secret",
    )
    assert blocked["status"] == 403
    assert json.loads(blocked["body"])["error"]["code"] == "FORBIDDEN_PROXY_PATH"
    assert received == []

    ok_reply = await desk_agent.handle_proxy_frame(
        {
            "id": "req-1",
            "method": "GET",
            "path": "/api/edge/metrics",
            "headers": {"accept": "application/json", "authorization": "Bearer spoofed"},
            "body": "",
        },
        client,
        "http://127.0.0.1:8000",
        operator_token="op-secret",
    )
    assert ok_reply["status"] == 200
    assert ok_reply["id"] == "req-1"
    assert len(received) == 1
    assert received[0]["authorization"] == "Bearer op-secret"
    await client.aclose()

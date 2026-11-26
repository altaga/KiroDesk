"""Tests for the outbound board-agent SSRF, path allowlist, and frame proxy guards."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import ModuleType
from unittest.mock import AsyncMock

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

    mock_client = AsyncMock(spec=httpx.AsyncClient)
    mock_client.request.return_value = httpx.Response(
        status_code=200,
        headers={"content-type": "application/json", "x-request-id": "req-1"},
        text='{"ok":true}',
    )

    blocked = await desk_agent.handle_proxy_frame(
        {
            "id": "req-bad",
            "method": "GET",
            "path": "/etc/passwd",
            "headers": {},
            "body": "",
        },
        mock_client,
        "http://127.0.0.1:8000",
        operator_token="op-secret",
    )
    assert blocked["status"] == 403
    assert json.loads(blocked["body"])["error"]["code"] == "FORBIDDEN_PROXY_PATH"
    mock_client.request.assert_not_called()

    ok_reply = await desk_agent.handle_proxy_frame(
        {
            "id": "req-1",
            "method": "GET",
            "path": "/api/edge/metrics",
            "headers": {"accept": "application/json", "authorization": "Bearer spoofed"},
            "body": "",
        },
        mock_client,
        "http://127.0.0.1:8000",
        operator_token="op-secret",
    )
    assert ok_reply["status"] == 200
    assert ok_reply["id"] == "req-1"
    call_kwargs = mock_client.request.call_args.kwargs
    assert call_kwargs["headers"]["authorization"] == "Bearer op-secret"

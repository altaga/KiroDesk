"""App preview route: allow-listed loopback ports only, operator token required, errors are enveloped."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import EngineMode, Settings, get_settings
from app.edge.preview import allowed_ports, check_target, get_preview_service
from app.kiro.types import KiroEngineError
from app.main import create_app

HEADERS = {"Authorization": "Bearer op-secret-token"}


class FakePreview:
    def __init__(self, fail: KiroEngineError | None = None) -> None:
        self.calls: list[str] = []
        self.fail = fail

    async def capture(self, url: str, *, width: int, height: int) -> dict[str, Any]:
        self.calls.append(url)
        if self.fail:
            raise self.fail
        return {"url": url, "title": "app", "width": width, "height": height, "image": "aGk=", "errors": ["boom"]}


def _client(tmp_path: Path, service: FakePreview, ports: str = "5173") -> TestClient:
    app = create_app()
    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.LOCAL,
        kiro_workspace_root=tmp_path,
        kirodesk_operator_token="op-secret-token",
        kirodesk_preview_ports=ports,
    )
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_preview_service] = lambda: service
    return TestClient(app)


def test_preview_needs_the_operator_token(tmp_path: Path) -> None:
    service = FakePreview()
    resp = _client(tmp_path, service).get("/api/edge/preview", params={"port": 5173})
    assert resp.status_code == 401
    assert service.calls == []


def test_preview_returns_the_capture_for_an_allowed_port(tmp_path: Path) -> None:
    service = FakePreview()
    resp = _client(tmp_path, service).get("/api/edge/preview", params={"port": 5173, "path": "/"}, headers=HEADERS)
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["image"] == "aGk=" and data["errors"] == ["boom"]
    assert service.calls == ["http://127.0.0.1:5173/"]


@pytest.mark.parametrize("port", [8000, 11434, 22, 5174])
def test_ports_outside_the_allow_list_are_refused(tmp_path: Path, port: int) -> None:
    service = FakePreview()
    resp = _client(tmp_path, service).get("/api/edge/preview", params={"port": port}, headers=HEADERS)
    assert resp.status_code in (403, 422)
    assert service.calls == []


@pytest.mark.parametrize("path", ["//evil.example/x", "http://evil.example/", "/a\\b", "no-slash"])
def test_paths_cannot_leave_the_app(path: str) -> None:
    with pytest.raises(KiroEngineError):
        check_target(5173, path, frozenset({5173}))


def test_allowed_ports_ignores_privileged_and_junk() -> None:
    assert allowed_ports("5173,80,abc,3000") == frozenset({5173, 3000})


def test_capture_errors_use_the_standard_envelope(tmp_path: Path) -> None:
    service = FakePreview(KiroEngineError(code="PREVIEW_UNREACHABLE", message="Nothing answers.", status_code=502, retryable=True))
    resp = _client(tmp_path, service).get("/api/edge/preview", params={"port": 5173}, headers=HEADERS)
    assert resp.status_code == 502
    body = resp.json()
    assert body["ok"] is False and body["error"]["code"] == "PREVIEW_UNREACHABLE"
    assert resp.headers.get("x-request-id")

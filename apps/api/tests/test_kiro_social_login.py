"""Google/GitHub sign-in: only Kiro's own sign-in link and the board's own loopback callback are accepted."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import EngineMode, Settings, get_settings
from app.kiro.kiro_login import KiroLoginManager, callback_target, get_login_manager, parse_signin_url
from app.main import create_app

LINK = "https://app.kiro.dev/signin?state=s&code_challenge=c&code_challenge_method=S256&redirect_uri=http%3A%2F%2Flocalhost%3A3128&redirect_from=kirocli"


def test_signin_link_gives_the_loopback_port() -> None:
    assert parse_signin_url(LINK) == 3128


@pytest.mark.parametrize(
    "link",
    [
        "http://app.kiro.dev/signin?redirect_uri=http%3A%2F%2Flocalhost%3A3128",
        "https://evil.example/signin?redirect_uri=http%3A%2F%2Flocalhost%3A3128",
        "https://app.kiro.dev.evil.example/?redirect_uri=http%3A%2F%2Flocalhost%3A3128",
        "https://app.kiro.dev/signin?redirect_uri=http%3A%2F%2Fevil.example%3A3128",
        "https://app.kiro.dev/signin?redirect_uri=http%3A%2F%2Flocalhost",
        "",
    ],
)
def test_unexpected_signin_links_are_refused(link: str) -> None:
    with pytest.raises(ValueError):
        parse_signin_url(link)


def test_callback_is_replayed_to_the_board_loopback_only() -> None:
    assert callback_target("http://localhost:3128/?code=abc&state=s", 3128) == "http://127.0.0.1:3128/?code=abc&state=s"
    assert callback_target("  http://127.0.0.1:3128/oauth/callback?code=abc  ", 3128) == "http://127.0.0.1:3128/oauth/callback?code=abc"


@pytest.mark.parametrize(
    "pasted",
    [
        "http://localhost:3129/?code=abc",  # another port
        "http://evil.example:3128/?code=abc",  # another host
        "https://localhost:3128/?code=abc",  # another scheme
        "http://localhost:3128/",  # no sign-in result
        "http://user:pw@localhost:3128/?code=abc",  # credentials
        "http://localhost:3128/?code=a b",  # spaces
        "http://localhost:3128/?code=" + "a" * 5000,  # too long
        "",
    ],
)
def test_bad_callback_addresses_are_refused(pasted: str) -> None:
    with pytest.raises(ValueError):
        callback_target(pasted, 3128)


def _client(tmp_path: Path, manager: KiroLoginManager) -> TestClient:
    app = create_app()
    settings = Settings(_env_file=None, kiro_engine_mode=EngineMode.LOCAL, kiro_workspace_root=tmp_path, kirodesk_operator_token="op-secret-token")
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_login_manager] = lambda: manager
    return TestClient(app)


def test_callback_route_needs_token_and_a_pending_social_login(tmp_path: Path) -> None:
    client = _client(tmp_path, KiroLoginManager())
    body = {"url": "http://localhost:3128/?code=abc"}
    assert client.post("/api/kiro/auth/login/callback", json=body).status_code == 401
    resp = client.post("/api/kiro/auth/login/callback", json=body, headers={"Authorization": "Bearer op-secret-token"})
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "KIRO_LOGIN_NOT_PENDING"


def test_login_request_accepts_social_methods_only_from_the_list(tmp_path: Path) -> None:
    client = _client(tmp_path, KiroLoginManager())
    resp = client.post("/api/kiro/auth/login", json={"method": "facebook"}, headers={"Authorization": "Bearer op-secret-token"})
    assert resp.status_code == 422

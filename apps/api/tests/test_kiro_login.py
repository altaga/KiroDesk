"""Board Kiro sign-in from the cockpit: device flow, outcome tracking and fail-closed parsing."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.kiro import kiro_login
from app.kiro.kiro_login import KiroLoginManager, get_login_manager, whoami
from app.kiro.types import KiroEngineError
from app.main import create_app

FAKE = '''
import json, pathlib, sys, time
MODE = {mode!r}
STATE = pathlib.Path({state!r})
cmd = sys.argv[1] if len(sys.argv) > 1 else ""
if cmd == "whoami":
    if STATE.exists():
        print(json.dumps({{"accountType": "BuilderId", "email": "dev@example.com", "provider": "BuilderId"}}))
    else:
        print("Not logged in")
elif cmd == "logout":
    if STATE.exists():
        STATE.unlink()
    print("You are now logged out")
elif cmd == "login":
    pathlib.Path({args!r}).write_text(" ".join(sys.argv[2:]))
    if STATE.exists():
        print("error: Already logged in, please logout with kiro-cli logout first")
        sys.exit(1)
    if MODE == "silent":
        sys.exit(1)
    print()
    print("Confirm the following code in the browser")
    print("Code: ABCD-EFGH")
    print()
    print("Open this URL: https://view.awsapps.com/start/#/device?user_code=ABCD-EFGH", flush=True)
    for _ in range(10):
        sys.stdout.write("\\x1b[?25l\\r spinner Logging in...")
        sys.stdout.flush()
        time.sleep(0.05)
    if MODE == "approve":
        STATE.write_text("signed-in")
        sys.exit(0)
    if MODE == "fail":
        sys.exit(1)
    time.sleep(30)
'''


def _fake_cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, signed_in: bool = False) -> Path:
    state = tmp_path / "session"
    if signed_in:
        state.write_text("signed-in")
    args_file = tmp_path / "login-args.txt"
    script = tmp_path / "fake_kiro.py"
    script.write_text(FAKE.format(mode=mode, state=str(state), args=str(args_file)), encoding="utf-8")
    monkeypatch.setattr(kiro_login, "cli_argv", lambda _settings: [sys.executable, str(script)])
    return args_file


def _manager(**kwargs: float) -> KiroLoginManager:
    manager = KiroLoginManager(**kwargs)
    manager.allow_in_tests = True
    return manager


async def _wait_for(manager: KiroLoginManager, state: str, seconds: float = 10.0) -> None:
    for _ in range(int(seconds / 0.1)):
        if manager.snapshot()["state"] == state:
            return
        await asyncio.sleep(0.1)
    raise AssertionError(f"state stayed {manager.snapshot()['state']!r}, wanted {state!r}")


SETTINGS = Settings(_env_file=None)


@pytest.mark.asyncio
async def test_device_flow_returns_code_and_link_then_succeeds(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    args_file = _fake_cli(tmp_path, monkeypatch, "approve")
    manager = _manager()
    assert (await whoami(SETTINGS))["signed_in"] is False

    login = await manager.start(SETTINGS, method="builder_id", start_url=None, region=None, replace=False)
    assert login["state"] == "pending"
    assert login["code"] == "ABCD-EFGH"
    assert login["verification_url"].startswith("https://view.awsapps.com/start/#/device")
    assert "--use-device-flow" in args_file.read_text() and "--license free" in args_file.read_text()

    await _wait_for(manager, "succeeded")
    assert manager.snapshot()["code"] is None  # nothing to show once done
    account = await whoami(SETTINGS)
    assert account == {
        "signed_in": True,
        "email": "dev@example.com",
        "provider": "BuilderId",
        "account_type": "BuilderId",
        "start_url": None,
        "region": None,
    }


@pytest.mark.asyncio
async def test_identity_center_passes_start_url_and_region(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    args_file = _fake_cli(tmp_path, monkeypatch, "hang")
    manager = _manager()
    await manager.start(
        SETTINGS, method="identity_center", start_url="https://d-123.awsapps.com/start", region="us-east-1", replace=False
    )
    assert args_file.read_text().split() == [
        "--use-device-flow", "--license", "pro", "--identity-provider", "https://d-123.awsapps.com/start", "--region", "us-east-1",
    ]
    await manager.cancel()
    assert manager.snapshot()["state"] == "cancelled"


@pytest.mark.asyncio
async def test_signed_in_board_needs_explicit_replace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_cli(tmp_path, monkeypatch, "approve", signed_in=True)
    manager = _manager()
    with pytest.raises(KiroEngineError) as exc:
        await manager.start(SETTINGS, method="builder_id", start_url=None, region=None, replace=False)
    assert exc.value.code == "KIRO_ALREADY_SIGNED_IN" and "dev@example.com" in exc.value.message

    login = await manager.start(SETTINGS, method="builder_id", start_url=None, region=None, replace=True)
    assert login["state"] == "pending"  # logged out first, then a fresh sign-in
    await _wait_for(manager, "succeeded")


@pytest.mark.asyncio
async def test_one_sign_in_at_a_time(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    args_file = _fake_cli(tmp_path, monkeypatch, "hang")
    manager = _manager()
    first = await manager.start(SETTINGS, method="builder_id", start_url=None, region=None, replace=False)
    args_file.unlink()
    second = await manager.start(SETTINGS, method="builder_id", start_url=None, region=None, replace=False)
    assert second["code"] == first["code"]
    assert not args_file.exists()  # no second kiro-cli login was started
    await manager.cancel()


@pytest.mark.asyncio
async def test_failure_and_expiry_are_reported(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_cli(tmp_path, monkeypatch, "fail")
    manager = _manager()
    await manager.start(SETTINGS, method="builder_id", start_url=None, region=None, replace=False)
    await _wait_for(manager, "failed")

    _fake_cli(tmp_path, monkeypatch, "hang")
    short = _manager(login_timeout=1)
    await short.start(SETTINGS, method="builder_id", start_url=None, region=None, replace=False)
    await _wait_for(short, "expired")
    assert short.snapshot()["code"] is None


@pytest.mark.asyncio
async def test_unparseable_output_fails_closed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_cli(tmp_path, monkeypatch, "silent")
    manager = _manager(start_timeout=3)
    with pytest.raises(KiroEngineError) as exc:
        await manager.start(SETTINGS, method="builder_id", start_url=None, region=None, replace=False)
    assert exc.value.code == "KIRO_LOGIN_UNAVAILABLE"
    assert manager.snapshot()["state"] == "failed"


@pytest.mark.asyncio
async def test_real_sign_in_is_blocked_in_tests_by_default() -> None:
    with pytest.raises(KiroEngineError) as exc:
        await KiroLoginManager().start(SETTINGS, method="builder_id", start_url=None, region=None, replace=False)
    assert exc.value.code == "KIRO_TEST_LOCK"


def test_routes_require_auth_and_validate_input(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = Settings(_env_file=None, kirodesk_operator_token="op-token-for-tests-only-0123456789", kiro_workspace_root=tmp_path)
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    manager = _manager()
    app.dependency_overrides[get_login_manager] = lambda: manager
    _fake_cli(tmp_path, monkeypatch, "hang")
    client = TestClient(app)
    headers = {"Authorization": "Bearer op-token-for-tests-only-0123456789"}

    assert client.get("/api/kiro/auth").status_code == 401
    status = client.get("/api/kiro/auth", headers=headers)
    assert status.status_code == 200 and status.json()["data"]["account"]["signed_in"] is False
    for body in (
        {"method": "identity_center"},
        {"method": "identity_center", "start_url": "http://insecure.example/start", "region": "us-east-1"},
        {"method": "identity_center", "start_url": "https://d-1.awsapps.com/start", "region": "us east 1"},
        {"method": "social"},
        {"method": "builder_id", "extra": True},
    ):
        assert client.post("/api/kiro/auth/login", json=body, headers=headers).status_code == 422, body


@pytest.mark.asyncio
async def test_whoami_reports_the_organisation_and_drops_odd_values(monkeypatch: pytest.MonkeyPatch) -> None:
    import json

    replies = iter(
        [
            {"accountType": "IamIdentityCenter", "email": "dev@corp.example", "startUrl": "https://d-123.awsapps.com/start", "region": "us-east-1"},
            {"accountType": "IamIdentityCenter", "email": "dev@corp.example", "startUrl": "javascript:alert(1)", "region": "us east"},
        ]
    )

    async def fake_run(argv: list[str], timeout: float, cwd: str | None = None) -> tuple[int, str]:
        return 0, json.dumps(next(replies))

    monkeypatch.setattr(kiro_login, "cli_argv", lambda _settings: ["kiro-cli"])
    monkeypatch.setattr(kiro_login, "_run", fake_run)
    first = await whoami(SETTINGS)
    assert first["start_url"] == "https://d-123.awsapps.com/start" and first["region"] == "us-east-1"
    second = await whoami(SETTINGS)
    assert second["start_url"] is None and second["region"] is None


def _reset_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, signed_in: bool, mode: str = "approve") -> tuple[TestClient, Path]:
    settings = Settings(_env_file=None, kirodesk_operator_token="op-token-for-tests-only-0123456789", kiro_workspace_root=tmp_path)
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    manager = _manager()
    app.dependency_overrides[get_login_manager] = lambda: manager
    _fake_cli(tmp_path, monkeypatch, mode, signed_in=signed_in)
    identities = tmp_path / "home" / ".kiro" / "identities"
    (identities / "acct-a" / "memories").mkdir(parents=True)
    (identities / "acct-b").mkdir()
    monkeypatch.setattr(kiro_login, "kiro_identities_dir", lambda: identities)
    return TestClient(app), identities


HEADERS = {"Authorization": "Bearer op-token-for-tests-only-0123456789"}


def test_factory_reset_signs_out_and_deletes_account_data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, identities = _reset_client(tmp_path, monkeypatch, signed_in=True)
    assert client.get("/api/kiro/auth", headers=HEADERS).json()["data"]["account"]["signed_in"] is True

    res = client.post("/api/kiro/auth/factory-reset", json={"confirm": "RESET"}, headers=HEADERS)
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["kiro_signed_out"] is True and data["identities_removed"] == 2 and data["api_key_configured"] is False
    assert not identities.exists()
    assert client.get("/api/kiro/auth", headers=HEADERS).json()["data"]["account"]["signed_in"] is False


def test_factory_reset_needs_auth_and_explicit_confirmation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, identities = _reset_client(tmp_path, monkeypatch, signed_in=True)
    assert client.post("/api/kiro/auth/factory-reset", json={"confirm": "RESET"}).status_code == 401
    for body in ({}, {"confirm": "yes"}, {"confirm": "RESET", "extra": 1}):
        assert client.post("/api/kiro/auth/factory-reset", json=body, headers=HEADERS).status_code == 422, body
    assert identities.exists()  # nothing was deleted


def test_factory_reset_fails_closed_when_still_signed_in(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, identities = _reset_client(tmp_path, monkeypatch, signed_in=True)

    async def stuck_logout(argv: list[str], timeout: float, cwd: str | None = None) -> tuple[int, str]:
        return 0, '{"accountType": "BuilderId", "email": "dev@example.com"}'

    monkeypatch.setattr(kiro_login, "_run", stuck_logout)
    res = client.post("/api/kiro/auth/factory-reset", json={"confirm": "RESET"}, headers=HEADERS)
    assert res.status_code == 502 and res.json()["error"]["code"] == "KIRO_RESET_FAILED"
    assert identities.exists()


def test_factory_reset_does_not_follow_a_symlink(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    outside = tmp_path / "outside"
    (outside / "keep").mkdir(parents=True)
    link = tmp_path / "identities-link"
    try:
        link.symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks are not available here")
    monkeypatch.setattr(kiro_login, "kiro_identities_dir", lambda: link)
    assert kiro_login._remove_identities() == 1
    assert not link.exists() and (outside / "keep").exists()


@pytest.mark.asyncio
async def test_whoami_reads_identity_center_output_with_profile_lines(monkeypatch: pytest.MonkeyPatch) -> None:
    """Identity Center prints the JSON first and then plain profile lines (seen on a real board)."""
    out = (
        '{"accountType":"IamIdentityCenter","startUrl":"https://d-0123456789.awsapps.com/start",'
        '"region":"us-east-1","email":"dev@corp.example"}\n'
        "\n"
        "Profile:\n"
        "KiroProfile-us-east-1\n"
        "arn:aws:codewhisperer:us-east-1:000000000000:profile/EXAMPLE\n"
    )

    async def fake_run(argv: list[str], timeout: float, cwd: str | None = None) -> tuple[int, str]:
        return 0, out

    monkeypatch.setattr(kiro_login, "cli_argv", lambda _settings: ["kiro-cli"])
    monkeypatch.setattr(kiro_login, "_run", fake_run)
    account = await whoami(SETTINGS)
    assert account["signed_in"] is True
    assert account["account_type"] == "IamIdentityCenter"
    assert account["start_url"] == "https://d-0123456789.awsapps.com/start" and account["region"] == "us-east-1"


@pytest.mark.parametrize("out", ["", "Not logged in\n", "Profile:\nKiroProfile\n", "{not json}\n"])
def test_first_json_object_ignores_non_json(out: str) -> None:
    assert kiro_login._first_json_object(out) is None

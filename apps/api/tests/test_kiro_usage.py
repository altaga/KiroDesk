"""The board's Kiro plan balance: parsing `/usage`, caching, back-off and the owner route."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.kiro import kiro_login
from app.kiro.kiro_login import KiroUsageReader, get_usage_reader, parse_usage
from app.kiro.types import KiroEngineError
from app.main import create_app

REAL_OUTPUT = (
    "Estimated Usage | resets on 2026-12-01 | KIRO FREE\n"
    "Credits (0.04 of 50 covered in plan), 0.1%\n"
    "Manage your plan at https://app.kiro.dev/account/usage\n"
)

FAKE = '''
import json, pathlib, sys
COUNT = pathlib.Path({count!r})
cmd = sys.argv[1] if len(sys.argv) > 1 else ""
if cmd == "whoami":
    if {signed_in!r}:
        print(json.dumps({{"accountType": "IamIdentityCenter", "email": "dev@example.com"}}))
    else:
        print("Not logged in")
elif cmd == "chat":
    assert sys.argv[2:] == ["--no-interactive", "/usage"], sys.argv
    COUNT.write_text(str(int(COUNT.read_text() or 0) + 1) if COUNT.exists() else "1")
    sys.stdout.write({output!r})
'''

SETTINGS = Settings(_env_file=None)


def _fake_cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, output: str = REAL_OUTPUT, signed_in: bool = True) -> Path:
    count = tmp_path / "chat-calls.txt"
    script = tmp_path / "fake_kiro.py"
    script.write_text(FAKE.format(count=str(count), signed_in=signed_in, output=output), encoding="utf-8")
    monkeypatch.setattr(kiro_login, "cli_argv", lambda _settings: [sys.executable, str(script)])
    return count


def _reader() -> KiroUsageReader:
    reader = KiroUsageReader()
    reader.allow_in_tests = True
    return reader


def _calls(count: Path) -> int:
    return int(count.read_text()) if count.exists() else 0


def test_parse_real_output() -> None:
    assert parse_usage(REAL_OUTPUT) == {
        "plan": "KIRO FREE",
        "resets_on": "2026-12-01",
        "used": 0.04,
        "limit": 50.0,
        "remaining": 49.96,
        "bonus": [],
    }


def test_parse_handles_colour_codes_thousands_and_overuse() -> None:
    text = "\x1b[1mEstimated Usage | resets on 2027-01-01 | KIRO PRO+\x1b[0m\nCredits (2,100.5 of 2,000 covered in plan), 105%\n"
    assert parse_usage(text) == {"plan": "KIRO PRO+", "resets_on": "2027-01-01", "used": 2100.5, "limit": 2000.0, "remaining": 0.0, "bonus": []}


@pytest.mark.parametrize("text", ["", "Hello! How can I help?", "Credits (abc of 50 covered in plan)", "Credits (1 of 0 covered in plan)"])
def test_parse_rejects_anything_else(text: str) -> None:
    assert parse_usage(text) is None


@pytest.mark.asyncio
async def test_reads_balance_and_caches_it(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    count = _fake_cli(tmp_path, monkeypatch)
    reader = _reader()
    first = await reader.read(SETTINGS)
    assert first["available"] is True and first["remaining"] == 49.96 and first["plan"] == "KIRO FREE"
    assert first["manage_url"] == "https://app.kiro.dev/account/usage"
    await reader.read(SETTINGS)
    assert _calls(count) == 1  # served from the cache
    await reader.read(SETTINGS, refresh=True)
    assert _calls(count) == 2


@pytest.mark.asyncio
async def test_unreadable_output_backs_off_even_on_refresh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    count = _fake_cli(tmp_path, monkeypatch, output="I am a model answering a prompt.")
    reader = _reader()
    result = await reader.read(SETTINGS)
    assert result["available"] is False and result["reason"] == "unreadable"
    await reader.read(SETTINGS, refresh=True)
    assert _calls(count) == 1  # no retry that could reach the model again


@pytest.mark.asyncio
async def test_signed_out_board_does_not_run_chat(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    count = _fake_cli(tmp_path, monkeypatch, signed_in=False)
    result = await _reader().read(SETTINGS)
    assert result["available"] is False and result["reason"] == "signed_out"
    assert _calls(count) == 0


@pytest.mark.asyncio
async def test_real_usage_read_is_blocked_in_tests_by_default() -> None:
    with pytest.raises(KiroEngineError) as exc:
        await KiroUsageReader().read(SETTINGS)
    assert exc.value.code == "KIRO_TEST_LOCK"


def test_usage_route_requires_operator(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = Settings(_env_file=None, kirodesk_operator_token="op-token-for-tests-only-0123456789", kiro_workspace_root=tmp_path)
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    reader = _reader()
    app.dependency_overrides[get_usage_reader] = lambda: reader
    _fake_cli(tmp_path, monkeypatch)
    client = TestClient(app)

    assert client.get("/api/kiro/auth/usage").status_code == 401
    res = client.get("/api/kiro/auth/usage", headers={"Authorization": "Bearer op-token-for-tests-only-0123456789"})
    assert res.status_code == 200
    usage = res.json()["data"]["usage"]
    assert usage["available"] is True and usage["remaining"] == 49.96 and usage["limit"] == 50.0


def test_bonus_credit_grants_are_read() -> None:
    text = (
        "Estimated Usage | resets on 2027-01-01 | KIRO FREE\n"
        "Bonus credits\n"
        "kiroween2-6: 12.50/4000 credits used, expires in 29 days\n"
        "Credits (0.00 of 50 covered in plan), 0.0%\n"
    )
    parsed = parse_usage(text)
    assert parsed is not None
    assert parsed["bonus"] == [
        {"name": "kiroween2-6", "used": 12.5, "limit": 4000.0, "remaining": 3987.5, "expires_in_days": 29}
    ]
    assert parsed["limit"] == 50.0

"""Sign the board's kiro-cli in to Kiro from the cockpit, with the OAuth device flow.

`kiro-cli login --use-device-flow` prints a one-time code and a verification link, then waits
until the code is approved in a browser. This module starts that process, returns only the code
and the link, and tracks the outcome. Kiro tokens stay in kiro-cli's own store on the board;
nothing else from the process output is returned or logged.

Device flow covers Builder ID and IAM Identity Center. Kiro ignores `--social` in this mode, so
Google and GitHub accounts cannot be connected this way.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import shutil
import time
from functools import lru_cache
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from app.config import Settings, get_settings
from app.kiro.guard import is_test_environment
from app.kiro.routes import require_operator
from app.kiro.runner import build_child_env
from app.kiro.types import KiroEngineError

LOGIN_TIMEOUT_SECONDS = 10 * 60
START_TIMEOUT_SECONDS = 20
WHOAMI_TIMEOUT_SECONDS = 8

_CODE_RE = re.compile(r"Code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})")
_URL_RE = re.compile(r"Open this URL:\s*(https://[^\s\x1b]+)")
_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")

LoginState = Literal["idle", "pending", "succeeded", "failed", "expired", "cancelled"]


def cli_argv(settings: Settings) -> list[str]:
    """The kiro-cli executable as an argv prefix, or fail closed."""
    resolved = shutil.which(settings.kiro_cli_bin)
    if not resolved:
        raise KiroEngineError(
            code="KIRO_BINARY_NOT_FOUND",
            message="kiro-cli is not installed on this board.",
            status_code=503,
        )
    return [resolved]


async def _run(argv: list[str], timeout: float) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        *argv,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        env=build_child_env(None),
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        await proc.wait()
        raise KiroEngineError(
            code="KIRO_CLI_TIMEOUT", message="kiro-cli did not answer in time.", status_code=504, retryable=True
        ) from None
    return proc.returncode or 0, out.decode("utf-8", errors="replace")


async def whoami(settings: Settings) -> dict[str, Any]:
    """Who the board's kiro-cli is signed in as: email and method only."""
    _, out = await _run([*cli_argv(settings), "whoami", "-f", "json"], WHOAMI_TIMEOUT_SECONDS)
    try:
        data = json.loads(out.strip().splitlines()[-1]) if out.strip() else None
    except (ValueError, IndexError):
        data = None
    if not isinstance(data, dict) or not data.get("email"):
        return {"signed_in": False, "email": None, "provider": None, "account_type": None}
    return {
        "signed_in": True,
        "email": str(data.get("email"))[:254],
        "provider": str(data.get("provider") or "")[:40] or None,
        "account_type": str(data.get("accountType") or "")[:40] or None,
    }


class KiroLoginManager:
    """At most one device-flow sign-in per board, with its state for the cockpit to poll."""

    def __init__(self, *, login_timeout: float = LOGIN_TIMEOUT_SECONDS, start_timeout: float = START_TIMEOUT_SECONDS) -> None:
        self._login_timeout = login_timeout
        self._start_timeout = start_timeout
        self._lock = asyncio.Lock()
        self._proc: asyncio.subprocess.Process | None = None
        self._watcher: asyncio.Task[None] | None = None
        self._state: LoginState = "idle"
        self._code: str | None = None
        self._url: str | None = None
        self._deadline = 0.0
        self._error: str | None = None
        self.allow_in_tests = False

    def snapshot(self) -> dict[str, Any]:
        pending = self._state == "pending"
        return {
            "state": self._state,
            "code": self._code if pending else None,
            "verification_url": self._url if pending else None,
            "expires_in": max(0, int(self._deadline - time.monotonic())) if pending else None,
            "error": self._error,
        }

    async def start(
        self,
        settings: Settings,
        *,
        method: Literal["builder_id", "identity_center"],
        start_url: str | None,
        region: str | None,
        replace: bool,
    ) -> dict[str, Any]:
        if is_test_environment() and not self.allow_in_tests:
            raise KiroEngineError(
                code="KIRO_TEST_LOCK", message="kiro-cli sign-in is blocked during automated tests.", status_code=403
            )
        async with self._lock:
            if self._state == "pending" and self._proc is not None and self._proc.returncode is None:
                return self.snapshot()

            account = await whoami(settings)
            if account["signed_in"]:
                if not replace:
                    raise KiroEngineError(
                        code="KIRO_ALREADY_SIGNED_IN",
                        message=f"This board is already signed in to Kiro as {account['email']}.",
                        status_code=409,
                    )
                await _run([*cli_argv(settings), "logout"], WHOAMI_TIMEOUT_SECONDS)

            args = ["login", "--use-device-flow"]
            if method == "builder_id":
                args += ["--license", "free"]
            else:
                args += ["--license", "pro", "--identity-provider", str(start_url), "--region", str(region)]

            self._code = self._url = self._error = None
            proc = await asyncio.create_subprocess_exec(
                *cli_argv(settings),
                *args,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                env=build_child_env(None),
            )
            self._proc = proc
            assert proc.stdout is not None
            text = ""
            started = time.monotonic()
            # The spinner rewrites one line with \r and never ends it, so read chunks, not lines.
            while time.monotonic() - started < self._start_timeout:
                try:
                    chunk = await asyncio.wait_for(proc.stdout.read(4096), timeout=1.0)
                except asyncio.TimeoutError:
                    continue
                if not chunk:
                    break
                text = (text + _ANSI_RE.sub("", chunk.decode("utf-8", errors="replace")))[-16_384:]
                code, url = _CODE_RE.search(text), _URL_RE.search(text)
                if code and url:
                    self._code, self._url = code.group(1), url.group(1)
                    break

            if not (self._code and self._url):
                await self._kill()
                self._state = "failed"
                self._error = "Kiro did not start the sign-in. Check that kiro-cli works on the board, then retry."
                raise KiroEngineError(code="KIRO_LOGIN_UNAVAILABLE", message=self._error, status_code=502, retryable=True)

            self._state = "pending"
            self._deadline = time.monotonic() + self._login_timeout
            self._watcher = asyncio.create_task(self._watch(proc))
            return self.snapshot()

    async def _watch(self, proc: asyncio.subprocess.Process) -> None:
        assert proc.stdout is not None
        try:
            while True:
                remaining = self._deadline - time.monotonic()
                if remaining <= 0:
                    await self._kill()
                    if self._state == "pending":
                        self._state = "expired"
                        self._error = "The sign-in code expired. Start again."
                    return
                try:
                    chunk = await asyncio.wait_for(proc.stdout.read(4096), timeout=min(remaining, 2.0))
                except asyncio.TimeoutError:
                    continue
                if not chunk:
                    break
            code = await proc.wait()
            if self._state == "pending":
                self._state = "succeeded" if code == 0 else "failed"
                self._error = None if code == 0 else "Kiro did not complete the sign-in. Start again."
        except asyncio.CancelledError:
            await self._kill()
            raise

    async def cancel(self) -> dict[str, Any]:
        async with self._lock:
            if self._state == "pending":
                self._state = "cancelled"
                self._error = None
            await self._kill()
            return self.snapshot()

    async def _kill(self) -> None:
        proc = self._proc
        if proc is None or proc.returncode is not None:
            return
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(proc.wait(), timeout=5)


@lru_cache(maxsize=1)
def get_login_manager() -> KiroLoginManager:
    return KiroLoginManager()


class KiroLoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    method: Literal["builder_id", "identity_center"] = "builder_id"
    start_url: str | None = Field(default=None, max_length=200, pattern=r"^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._~/#-]*)?$")
    region: str | None = Field(default=None, max_length=24, pattern=r"^[a-z]{2}(-[a-z]+)+-\d$")
    replace: bool = False


router = APIRouter(prefix="/api/kiro/auth", tags=["kiro-auth"], dependencies=[Depends(require_operator)])


def _ok(request: Request, data: Any) -> dict[str, Any]:
    return {"ok": True, "data": data, "meta": {"request_id": getattr(request.state, "request_id", "")}}


@router.get("")
async def kiro_auth_status(
    request: Request,
    settings: Settings = Depends(get_settings),
    manager: KiroLoginManager = Depends(get_login_manager),
) -> dict[str, Any]:
    """The board's Kiro account and any sign-in in progress."""
    return _ok(request, {"account": await whoami(settings), "login": manager.snapshot()})


@router.post("/login")
async def kiro_auth_login(
    request: Request,
    body: KiroLoginRequest,
    settings: Settings = Depends(get_settings),
    manager: KiroLoginManager = Depends(get_login_manager),
) -> dict[str, Any]:
    """Start a device-flow sign-in and return the code and link to approve it."""
    if body.method == "identity_center" and not (body.start_url and body.region):
        raise KiroEngineError(
            code="VALIDATION_ERROR",
            message="IAM Identity Center needs its start URL and region.",
            status_code=422,
            field="start_url" if not body.start_url else "region",
        )
    login = await manager.start(
        settings, method=body.method, start_url=body.start_url, region=body.region, replace=body.replace
    )
    return _ok(request, {"login": login})


@router.post("/login/cancel")
async def kiro_auth_cancel(
    request: Request,
    manager: KiroLoginManager = Depends(get_login_manager),
) -> dict[str, Any]:
    return _ok(request, {"login": await manager.cancel()})


@router.post("/logout")
async def kiro_auth_logout(
    request: Request,
    settings: Settings = Depends(get_settings),
    manager: KiroLoginManager = Depends(get_login_manager),
) -> dict[str, Any]:
    """Sign the board out of Kiro. Runs that need Kiro stop working until it signs in again."""
    await manager.cancel()
    await _run([*cli_argv(settings), "logout"], WHOAMI_TIMEOUT_SECONDS)
    return _ok(request, {"account": await whoami(settings)})

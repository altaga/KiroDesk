"""App preview: the board's own headless Chromium opens a local app and returns a JPEG.

A web app served on the board (for example Vite on 127.0.0.1:5173) is made of hundreds of small
files; proxying them through the relay is unusably slow. Instead the board loads the page itself and
sends back one screenshot plus the page's console errors, a single small relay message.

Only `http://127.0.0.1:<port>` with a port from `KIRODESK_PREVIEW_PORTS` can be opened, and every
request the page makes to any other origin is aborted, so a preview can never reach the internet,
the edge API itself or another local service.
"""

from __future__ import annotations

import asyncio
import base64
import re
from functools import lru_cache
from typing import Any

from app.kiro.types import KiroEngineError

MAX_ERRORS = 10
CAPTURE_TIMEOUT_SECONDS = 25
_PATH = re.compile(r"^/[A-Za-z0-9._~!$&'()*+,;=:@%/?#-]{0,200}$")
_PRINTF = re.compile(r"%[oOsdifc](?=\s|$)")


def allowed_ports(raw: str) -> frozenset[int]:
    return frozenset(int(p) for p in raw.split(",") if p.strip().isdigit() and 1024 <= int(p) <= 65535)


def check_target(port: int, path: str, ports: frozenset[int]) -> str:
    """Validate the target and return its URL; anything outside the allow-list is refused."""
    if port not in ports:
        raise KiroEngineError(
            code="PREVIEW_PORT_NOT_ALLOWED",
            message=f"Port {port} is not open for previews. Allowed: {', '.join(map(str, sorted(ports))) or 'none'}.",
            status_code=403,
            field="port",
        )
    if not _PATH.match(path) or path.startswith("//") or "\\" in path:
        raise KiroEngineError(code="INVALID_PREVIEW_PATH", message="Path must start with / and stay on the app.", status_code=422, field="path")
    return f"http://127.0.0.1:{port}{path}"


class PreviewService:
    """One shared headless Chromium, started on first use; one capture at a time."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._playwright: Any = None
        self._browser: Any = None

    async def _ensure_browser(self) -> Any:
        if self._browser is not None and self._browser.is_connected():
            return self._browser
        try:
            from playwright.async_api import async_playwright
        except ImportError:
            raise KiroEngineError(
                code="PREVIEW_UNAVAILABLE",
                message="App preview is not installed on this board (Playwright is missing).",
                status_code=503,
            ) from None
        if self._playwright is None:
            self._playwright = await async_playwright().start()
        self._browser = await self._playwright.chromium.launch(headless=True, args=["--disable-gpu", "--no-first-run"])
        return self._browser

    async def capture(self, url: str, *, width: int, height: int) -> dict[str, Any]:
        async with self._lock:
            try:
                return await asyncio.wait_for(self._capture(url, width, height), timeout=CAPTURE_TIMEOUT_SECONDS)
            except asyncio.TimeoutError:
                raise KiroEngineError(code="PREVIEW_TIMEOUT", message="The app did not finish loading in time.", status_code=504, retryable=True) from None

    async def _capture(self, url: str, width: int, height: int) -> dict[str, Any]:
        browser = await self._ensure_browser()
        origin = url.split("/", 3)
        allowed_prefix = f"{origin[0]}//{origin[2]}"
        context = await browser.new_context(viewport={"width": width, "height": height}, service_workers="block")
        try:
            page = await context.new_page()
            errors: list[str] = []

            def note(text: str) -> None:
                if len(errors) < MAX_ERRORS:
                    # React logs through printf-style templates ("%o %s %s TypeError: ..."): drop the placeholders.
                    cleaned = _PRINTF.sub("", text)
                    errors.append(" ".join(cleaned.split())[:300])

            page.on("console", lambda msg: note(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda exc: note(str(exc)))

            async def same_origin_only(route: Any) -> None:
                target = route.request.url
                if target == allowed_prefix or target.startswith(allowed_prefix + "/"):
                    await route.continue_()
                else:
                    await route.abort()

            await page.route("**/*", same_origin_only)
            try:
                await page.goto(url, wait_until="domcontentloaded", timeout=15_000)
            except Exception:  # noqa: BLE001 - Playwright raises its own error types
                raise KiroEngineError(
                    code="PREVIEW_UNREACHABLE",
                    message=f"Nothing answers on {allowed_prefix}. Start the app on the board first.",
                    status_code=502,
                    retryable=True,
                ) from None
            # Single-page apps paint after their scripts run: wait until the root has content.
            try:
                await page.wait_for_function(
                    "() => { const r = document.querySelector('#root, #app') || document.body; return r && r.childElementCount > 0; }",
                    timeout=6_000,
                )
            except Exception:  # noqa: BLE001 - a blank page is a valid (broken) preview
                pass
            await page.wait_for_timeout(400)
            shot = await page.screenshot(type="jpeg", quality=72)
            return {
                "url": url,
                "title": (await page.title())[:200],
                "width": width,
                "height": height,
                "image": base64.b64encode(shot).decode("ascii"),
                "errors": errors,
            }
        finally:
            await context.close()


@lru_cache
def get_preview_service() -> PreviewService:
    return PreviewService()

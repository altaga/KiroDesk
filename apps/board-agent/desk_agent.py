"""Outbound WebSocket proxy agent connecting an edge node to KiroDesk Cloud."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import platform
import posixpath
import re
import stat
import sys
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
import websockets
from websockets.exceptions import InvalidStatus

logger = logging.getLogger("kirodesk.board_agent")

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_ALLOWED_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})
_FORWARDED_REQ_HEADERS = frozenset({"accept", "content-type", "x-request-id"})
_FORWARDED_RESP_HEADERS = frozenset({"content-type", "x-request-id", "cache-control"})


def validate_local_api_url(url: str) -> str:
    """Ensure LOCAL_API_URL points strictly to a loopback interface."""
    cleaned = url.strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError(f"LOCAL_API_URL must use http or https scheme, got {parsed.scheme!r}.")
    host = (parsed.hostname or "").lower()
    if host not in _LOOPBACK_HOSTS:
        raise ValueError(
            f"LOCAL_API_URL host {host!r} is forbidden; only loopback hosts are allowed."
        )
    return cleaned


def validate_proxy_path(path: str) -> str:
    """Allow strictly /health or /api/* relative paths without traversal or schemes."""
    if not path or "\x00" in path or "\r" in path or "\n" in path:
        raise ValueError("Proxy path contains invalid control characters.")

    raw_path, sep, query = path.partition("?")
    if not raw_path.startswith("/") or raw_path.startswith("//") or "://" in raw_path:
        raise ValueError("Proxy path must be a single-origin relative path.")

    segments = raw_path.split("/")
    if ".." in segments or "." in segments:
        raise ValueError("Proxy path cannot contain traversal segments.")

    normalized = posixpath.normpath(raw_path)
    if normalized != "/health" and not normalized.startswith("/api/"):
        raise ValueError(f"Proxy path {normalized!r} is outside allowed /health and /api/ routes.")

    return f"{normalized}?{query}" if sep else normalized


def _error_frame(request_id: str, status: int, code: str, message: str) -> dict[str, Any]:
    return {
        "id": request_id,
        "status": status,
        "headers": {"content-type": "application/json"},
        "body": json.dumps(
            {
                "ok": False,
                "error": {"code": code, "message": message, "field": None, "retryable": status >= 500},
                "meta": {"request_id": request_id},
            }
        ),
    }


_STREAM_CHUNK_BYTES = 32 * 1024


def _prepare_request(
    frame: dict[str, Any],
    local_api_url: str,
    operator_token: str | None,
) -> tuple[str, str, dict[str, str], bytes | None] | dict[str, Any]:
    """Validate a relay frame. Returns (method, url, headers, body) or an error frame."""
    request_id = str(frame.get("id") or "")
    method = str(frame.get("method") or "GET").upper()
    if method not in _ALLOWED_METHODS:
        return _error_frame(request_id, 405, "METHOD_NOT_ALLOWED", "HTTP method is not permitted.")

    raw_path = str(frame.get("path") or "")
    try:
        safe_path = validate_proxy_path(raw_path)
    except ValueError as exc:
        return _error_frame(request_id, 403, "FORBIDDEN_PROXY_PATH", str(exc))

    base_url = validate_local_api_url(local_api_url)
    incoming_headers = frame.get("headers")
    out_headers: dict[str, str] = {}
    if isinstance(incoming_headers, dict):
        for key, value in incoming_headers.items():
            lowered = str(key).lower()
            if lowered in _FORWARDED_REQ_HEADERS and isinstance(value, str):
                out_headers[lowered] = value

    if operator_token:
        out_headers["authorization"] = f"Bearer {operator_token}"

    body_val = frame.get("body")
    body_bytes = body_val.encode("utf-8") if isinstance(body_val, str) and body_val else None
    return method, f"{base_url}{safe_path}", out_headers, body_bytes


def wants_stream(frame: dict[str, Any]) -> bool:
    """True when the caller asked for server-sent events."""
    headers = frame.get("headers")
    if not isinstance(headers, dict):
        return False
    accept = next((str(v) for k, v in headers.items() if str(k).lower() == "accept"), "")
    return "text/event-stream" in accept.lower()


def _safe_response_headers(resp: httpx.Response) -> dict[str, str]:
    return {
        key.lower(): val
        for key, val in resp.headers.items()
        if key.lower() in _FORWARDED_RESP_HEADERS
    }


async def handle_proxy_frame(
    frame: dict[str, Any],
    client: httpx.AsyncClient,
    local_api_url: str,
    operator_token: str | None = None,
) -> dict[str, Any]:
    """Validate an incoming relay frame, forward to loopback API, and wrap the response."""
    request_id = str(frame.get("id") or "")
    prepared = _prepare_request(frame, local_api_url, operator_token)
    if isinstance(prepared, dict):
        return prepared
    method, url, out_headers, body_bytes = prepared

    try:
        resp = await client.request(method, url, headers=out_headers, content=body_bytes)
    except httpx.HTTPError:
        return _error_frame(
            request_id,
            502,
            "LOCAL_API_UNREACHABLE",
            "Local edge API failed to respond.",
        )

    return {
        "id": request_id,
        "status": resp.status_code,
        "headers": _safe_response_headers(resp),
        "body": resp.text,
    }


async def stream_proxy_frame(
    frame: dict[str, Any],
    client: httpx.AsyncClient,
    local_api_url: str,
    operator_token: str | None,
    send: Any,
) -> None:
    """Forward a request and relay the response incrementally as stream/chunk/end frames."""
    request_id = str(frame.get("id") or "")
    prepared = _prepare_request(frame, local_api_url, operator_token)
    if isinstance(prepared, dict):
        await send(prepared)
        return
    method, url, out_headers, body_bytes = prepared

    try:
        async with client.stream(method, url, headers=out_headers, content=body_bytes) as resp:
            await send(
                {
                    "id": request_id,
                    "status": resp.status_code,
                    "headers": _safe_response_headers(resp),
                    "stream": True,
                }
            )
            async for text in resp.aiter_text():
                for start in range(0, len(text), _STREAM_CHUNK_BYTES):
                    await send({"id": request_id, "chunk": text[start : start + _STREAM_CHUNK_BYTES]})
            await send({"id": request_id, "end": True})
    except httpx.HTTPError:
        # Headers may already be on the wire; end the stream explicitly so the relay can close it.
        await send({"id": request_id, "end": True, "error": "LOCAL_API_STREAM_FAILED"})


FACTORY_RESET_PATH = "/api/kiro/auth/factory-reset"
# The relay answers 410 BOARD_REMOVED only for the token of a board an owner removed in KiroDesk.
# That is the only connection answer that resets the board; a 401 or any fault never does.
BOARD_REMOVED_STATUS = 410
BOARD_REMOVED_CODE = "BOARD_REMOVED"


def is_board_removed(exc: Exception) -> bool:
    """True only for the relay's explicit 410 BOARD_REMOVED answer."""
    response = getattr(exc, "response", None)
    if getattr(response, "status_code", None) != BOARD_REMOVED_STATUS:
        return False
    headers = getattr(response, "headers", None)
    try:
        if headers is not None and str(headers.get("X-KD-Board-Removed", "")).strip() == "1":
            return True
    except (AttributeError, TypeError):
        pass
    body = getattr(response, "body", b"") or b""
    try:
        parsed = json.loads(body.decode("utf-8", errors="replace") if isinstance(body, (bytes, bytearray)) else str(body))
    except ValueError:
        return False
    error = parsed.get("error") if isinstance(parsed, dict) else None
    return isinstance(error, dict) and error.get("code") == BOARD_REMOVED_CODE


def is_factory_reset(frame: dict[str, Any]) -> bool:
    return str(frame.get("method") or "").upper() == "POST" and str(frame.get("path") or "").split("?")[0] == FACTORY_RESET_PATH


def remove_env_values(path: Path, keys: set[str]) -> None:
    """Drop KEY=VALUE lines from an env file, keeping the others and mode 0600."""
    if not path.exists():
        return
    kept = [line for line in path.read_text(encoding="utf-8").splitlines() if line.split("=", 1)[0].strip() not in keys]
    path.write_text("\n".join(kept) + ("\n" if kept else ""), encoding="utf-8")
    try:
        path.chmod(stat.S_IRUSR | stat.S_IWUSR)
    except OSError:
        pass


PAIRING_KEYS = {"DEVICE_TOKEN", "CLOUD_RELAY_URL"}


def unpair(env_file: Path | None) -> None:
    """Forget this board's KiroDesk credentials so the agent returns to setup mode."""
    if env_file is not None:
        remove_env_values(env_file, PAIRING_KEYS)
    for key in PAIRING_KEYS:
        os.environ.pop(key, None)
    logger.info("Board unpaired: KiroDesk credentials removed, returning to setup mode")


async def reset_local_kiro(client: httpx.AsyncClient, local_api_url: str, operator_token: str | None) -> bool:
    """Ask the local edge API to sign out of Kiro and delete per-account Kiro data."""
    headers = {"content-type": "application/json"}
    if operator_token:
        headers["authorization"] = f"Bearer {operator_token}"
    try:
        resp = await client.post(f"{validate_local_api_url(local_api_url)}{FACTORY_RESET_PATH}", headers=headers, content=b'{"confirm":"RESET"}')
    except httpx.HTTPError:
        return False
    return resp.status_code == 200


async def _serve_frame(
    frame: dict[str, Any],
    client: httpx.AsyncClient,
    local_api_url: str,
    operator_token: str | None,
    send: Any,
    on_reset: Any = None,
) -> None:
    try:
        if wants_stream(frame):
            await stream_proxy_frame(frame, client, local_api_url, operator_token, send)
        else:
            reply = await handle_proxy_frame(frame, client, local_api_url, operator_token)
            await send(reply)
            # The owner removed this board and the edge API reset Kiro: now forget the pairing.
            if on_reset is not None and reply.get("status") == 200 and is_factory_reset(frame):
                on_reset()
    except asyncio.CancelledError:
        raise
    except Exception:  # never let one request take the connection down
        logger.exception("Relay frame handler failed")


async def run_agent_loop(
    *,
    relay_url: str,
    device_token: str,
    local_api_url: str = "http://127.0.0.1:8000",
    operator_token: str | None = None,
    env_file: Path | None = None,
) -> None:
    """Maintain a persistent outbound WebSocket connection to KiroDesk Cloud.

    Returns only when the board was removed from KiroDesk and has been reset and unpaired.
    """
    validated_local = validate_local_api_url(local_api_url)
    parsed_relay = urlparse(relay_url)
    if parsed_relay.scheme not in {"ws", "wss"}:
        raise ValueError("CLOUD_RELAY_URL must use ws:// or wss:// scheme.")
    if not device_token.strip():
        raise ValueError("DEVICE_TOKEN must not be empty.")

    backoff = 1.0
    async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, read=None)) as client:
        while True:
            reset_done = False
            try:
                async with websockets.connect(
                    relay_url,
                    additional_headers={"X-Device-Token": device_token},
                    ping_interval=20,
                    ping_timeout=10,
                    close_timeout=3,
                ) as ws:
                    logger.info("Connected to cloud relay at %s", relay_url)
                    backoff = 1.0
                    send_lock = asyncio.Lock()
                    tasks: set[asyncio.Task[None]] = set()

                    async def send(reply: dict[str, Any], _ws: Any = ws, _lock: asyncio.Lock = send_lock) -> None:
                        async with _lock:
                            await _ws.send(json.dumps(reply))

                    def on_reset(_ws: Any = ws) -> None:
                        nonlocal reset_done
                        reset_done = True
                        # Give the reply a moment to reach KiroDesk, then hang up.
                        asyncio.get_running_loop().call_later(1.0, lambda: asyncio.ensure_future(_ws.close()))

                    try:
                        async for raw_msg in ws:
                            if not isinstance(raw_msg, str):
                                continue
                            try:
                                frame = json.loads(raw_msg)
                            except json.JSONDecodeError:
                                continue
                            if not isinstance(frame, dict):
                                continue
                            # Serve every request concurrently so a long run never blocks status polls.
                            task = asyncio.create_task(
                                _serve_frame(frame, client, validated_local, operator_token, send, on_reset)
                            )
                            tasks.add(task)
                            task.add_done_callback(tasks.discard)
                    finally:
                        for task in tasks:
                            task.cancel()
                if reset_done:
                    unpair(env_file)
                    return
            except asyncio.CancelledError:
                raise
            except InvalidStatus as exc:
                status = getattr(getattr(exc, "response", None), "status_code", None)
                if is_board_removed(exc):
                    # The owner removed this board in KiroDesk: the only answer that resets it.
                    logger.warning("KiroDesk says the owner removed this board: resetting it")
                    if not await reset_local_kiro(client, validated_local, operator_token):
                        # Keep the pairing: the next connection gets BOARD_REMOVED again and retries
                        # the Kiro sign-out, so the board never unpairs while still signed in.
                        logger.warning("Kiro sign-out failed; will retry on the next connection")
                        await asyncio.sleep(backoff)
                        backoff = min(30.0, backoff * 2)
                        continue
                    unpair(env_file)
                    return
                logger.warning("Relay refused the connection (HTTP %s); retrying in %.1fs", status, backoff)
                await asyncio.sleep(backoff)
                backoff = min(30.0, backoff * 2)
            except Exception as exc:
                # The relay often drops the socket instead of answering our close: after a reset
                # that still means "unpair now", not "reconnect".
                if reset_done:
                    unpair(env_file)
                    return
                logger.warning("Relay connection closed (%s); retrying in %.1fs", type(exc).__name__, backoff)
                await asyncio.sleep(backoff)
                backoff = min(30.0, backoff * 2)


_PAIRING_CODE_RE = re.compile(r"^KD-[A-Z0-9]{4}-[A-Z0-9]{4}$")
_ENV_KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]*$")


def validate_cloud_url(url: str) -> str:
    """Require https for the control plane (plain http only for loopback development)."""
    parsed = urlparse(url.strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme == "https" and host:
        pass
    elif parsed.scheme == "http" and host in _LOOPBACK_HOSTS:
        pass
    else:
        raise ValueError("Cloud URL must be https (http is only allowed for loopback hosts).")
    return f"{parsed.scheme}://{parsed.netloc}"


def relay_url_for(cloud_url: str) -> str:
    """Derive the agent WebSocket endpoint from the control-plane origin."""
    origin = validate_cloud_url(cloud_url)
    scheme = "wss" if origin.startswith("https://") else "ws"
    return f"{scheme}://{origin.split('://', 1)[1]}/v1/agent/connect"


def claim_pairing(cloud_url: str, code: str, *, name: str | None = None, timeout: float = 20.0) -> dict[str, str]:
    """Redeem a one-time pairing code for this board's device token."""
    cleaned = code.strip().upper()
    if not _PAIRING_CODE_RE.match(cleaned):
        raise ValueError("Pairing code must look like KD-XXXX-XXXX.")
    payload: dict[str, str] = {"code": cleaned, "arch": platform.machine() or "unknown"}
    if name:
        payload["name"] = name[:64]
    response = httpx.post(
        f"{validate_cloud_url(cloud_url)}/v1/pairing/claim",
        json=payload,
        timeout=timeout,
        follow_redirects=False,
    )
    if response.status_code == 429:
        raise RuntimeError("Too many attempts. Wait a few minutes and try again.")
    if response.status_code != 201:
        raise RuntimeError("Pairing code is invalid or expired. Generate a new one in the cockpit.")
    data = response.json().get("data") or {}
    token = data.get("device_token")
    device_id = data.get("device_id")
    if not isinstance(token, str) or not isinstance(device_id, str):
        raise RuntimeError("Unexpected response from the control plane.")
    return {"device_id": device_id, "device_token": token}


def write_env_values(path: Path, values: dict[str, str]) -> None:
    """Create or update KEY=VALUE lines in an env file, keeping other keys and mode 0600."""
    for key in values:
        if not _ENV_KEY_RE.match(key):
            raise ValueError(f"Invalid environment key {key!r}.")
    existing = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    kept = [line for line in existing if line.split("=", 1)[0].strip() not in values]
    kept.extend(f"{key}={value}" for key, value in values.items())
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(kept) + "\n", encoding="utf-8")
    try:
        path.chmod(stat.S_IRUSR | stat.S_IWUSR)
    except OSError:
        pass


def pair_main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="desk_agent.py", description="Pair this board with KiroDesk Cloud.")
    parser.add_argument("--pair", required=True, metavar="CODE", help="One-time pairing code from the cockpit.")
    parser.add_argument("--cloud-url", default=os.environ.get("CLOUD_URL", ""), help="Control-plane origin.")
    parser.add_argument("--name", default=None, help="Optional board name.")
    parser.add_argument(
        "--env-file",
        default=os.environ.get("DESK_ENV_FILE", "/etc/kiro-desk/agent.env"),
        help="Env file that receives DEVICE_TOKEN and CLOUD_RELAY_URL.",
    )
    args = parser.parse_args(argv)
    if not args.cloud_url:
        print("error: --cloud-url (or CLOUD_URL) is required.", file=sys.stderr)
        return 2
    try:
        claimed = claim_pairing(args.cloud_url, args.pair, name=args.name)
        write_env_values(
            Path(args.env_file),
            {"CLOUD_RELAY_URL": relay_url_for(args.cloud_url), "DEVICE_TOKEN": claimed["device_token"]},
        )
    except (ValueError, RuntimeError, httpx.HTTPError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(f"Paired as board {claimed['device_id']}. Credentials saved to {args.env_file}.")
    print("Restart the agent service to connect: sudo systemctl restart kirodesk-agent")
    return 0


# ---------- USB setup mode (board-initiated pairing) ----------
#
# While the board has no credentials, the agent answers `/setup` on the USB gadget link
# (192.168.55.1) and on loopback, nowhere else. The KiroDesk wizard runs in the owner's browser
# and talks to it directly: GET says the board is unpaired, POST names it and makes the board ask
# the cloud for a Pair ID. The owner confirms that code in KiroDesk; the board's next poll gets
# its device token, saves it, stops serving `/setup` and dials out like any paired board.

_SETUP_NAME_RE = re.compile(r"^[^\x00-\x1f<>]{1,64}$")
SETUP_POLL_SECONDS = 2.0
SETUP_ANNOUNCE_SECONDS = 5.0
SETUP_MAX_BODY = 4096


class BoardPairing:
    """Ask the cloud for a code, then poll until an owner confirms it."""

    def __init__(self, cloud_url: str, on_paired: Any, client_factory: Any = None) -> None:
        self._cloud = validate_cloud_url(cloud_url)
        self._on_paired = on_paired
        self._client_factory = client_factory or (lambda: httpx.Client(timeout=20.0, follow_redirects=False))
        self._lock = threading.Lock()
        self.status = "idle"
        self.code: str | None = None
        self.expires_at = 0.0
        self.error: str | None = None

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            live = bool(self.code) and self.expires_at > time.time()
            return {
                "pair_status": self.status if (self.status != "pending" or live) else "expired",
                "code": self.code if live else None,
                "expires_in": max(0, int(self.expires_at - time.time())) if live else None,
                "error": self.error,
            }

    def start(self, name: str) -> None:
        with self._lock:
            if self.status == "paired" or (self.status == "pending" and self.code and self.expires_at > time.time()):
                return
        with self._client_factory() as client:
            response = client.post(
                f"{self._cloud}/v1/pair/start",
                json={"name": name, "hostname": _setup_hostname(), "arch": platform.machine() or "unknown"},
            )
        if response.status_code != 201:
            raise RuntimeError("KiroDesk did not accept the pairing request.")
        data = (response.json() or {}).get("data") or {}
        code, poll_token = str(data.get("code") or ""), str(data.get("poll_token") or "")
        if not re.fullmatch(r"[A-Z0-9]{4}-[A-Z0-9]{4}", code) or not re.fullmatch(r"[a-f0-9]{64}", poll_token):
            raise RuntimeError("KiroDesk returned an unexpected pairing response.")
        ttl = int(data.get("expires_in") or 600)
        with self._lock:
            self.status, self.code, self.error = "pending", code, None
            self.expires_at = time.time() + ttl
        threading.Thread(target=self._poll, args=(poll_token, ttl), daemon=True).start()

    def _poll(self, poll_token: str, ttl: int) -> None:
        deadline = time.time() + max(30, ttl)
        with self._client_factory() as client:
            while time.time() < deadline:
                try:
                    response = client.post(f"{self._cloud}/v1/pair/poll", json={"poll_token": poll_token})
                except httpx.HTTPError:
                    time.sleep(SETUP_POLL_SECONDS)
                    continue
                if response.status_code in (404, 410):
                    break
                if response.status_code != 200:
                    time.sleep(SETUP_POLL_SECONDS)
                    continue
                data = (response.json() or {}).get("data") or {}
                if data.get("status") == "paired" and data.get("device_token") and data.get("device_id"):
                    with self._lock:
                        self.status, self.code = "paired", None
                    self._on_paired(str(data["device_id"]), str(data["device_token"]))
                    return
                time.sleep(SETUP_POLL_SECONDS)
        with self._lock:
            if self.status == "pending":
                self.status, self.code, self.error = "expired", None, "The Pair ID expired. Start again."


_MODEL_FILES = ("/proc/device-tree/model", "/sys/class/dmi/id/product_name")
_MODEL_CUT = re.compile(r"\s+(Engineering|Developer Kit|Dev Kit|Reference|Module|Board)\b.*$", re.IGNORECASE)
_MODEL_JUNK = {"", "to be filled by o.e.m.", "system product name", "default string", "none"}


def board_model() -> str:
    """A short hardware model, e.g. "Jetson Orin Nano", or "Edge board" when unknown."""
    for path in _MODEL_FILES:
        try:
            raw = Path(path).read_bytes().replace(b"\x00", b"").decode("utf-8", errors="ignore").strip()
        except OSError:
            continue
        if raw.lower() in _MODEL_JUNK:
            continue
        model = _MODEL_CUT.sub("", re.sub(r"^NVIDIA\s+", "", raw)).strip()
        model = re.sub(r"[^A-Za-z0-9 ._+-]", "", model)[:40].strip()
        if model:
            return model
    return "Edge board"


def board_tag() -> str:
    """Four characters that tell two identical boards apart, stable across reboots and resets.

    A hash of the OS machine id, so it reveals nothing about the board. Never the hostname.
    """
    import hashlib

    for path in ("/etc/machine-id", "/var/lib/dbus/machine-id"):
        try:
            seed = Path(path).read_text(encoding="utf-8").strip()
        except OSError:
            continue
        if seed:
            return hashlib.sha256(f"kirodesk-setup:{seed}".encode()).hexdigest()[:4].upper()
    return "0000"


def _setup_hostname() -> str:
    """How an unpaired board introduces itself: its model and tag, never its hostname or old name."""
    return f"{board_model()} · {board_tag()}"[:64]


class SetupServer:
    """Serve `/setup` on the USB link and loopback until the board is paired."""

    def __init__(
        self,
        *,
        cloud_url: str,
        hosts: list[str],
        port: int,
        origins: list[str],
        on_paired: Any,
        client_factory: Any = None,
        paired_grace: float = 4.0,
        announce: bool = True,
    ) -> None:
        self.paired = threading.Event()
        self._announce = announce
        self.credentials: tuple[str, str] | None = None
        self._hosts = hosts
        self._port = port
        self._origins = set(origins)
        self._stop = threading.Event()
        self._servers: list[Any] = []
        self._name: str | None = None
        self.ports: dict[str, int] = {}

        def _done(device_id: str, device_token: str) -> None:
            self.credentials = (device_id, device_token)
            on_paired(device_id, device_token)
            # Let the wizard read "paired" before the page goes away.
            threading.Timer(paired_grace, self.paired.set).start()

        self.pairing = BoardPairing(cloud_url, _done, client_factory)

    def status(self) -> dict[str, Any]:
        return {
            "ok": True,
            "product": "kirodesk",
            "hostname": _setup_hostname(),
            "arch": platform.machine() or "unknown",
            "name": self._name or _setup_hostname(),
            "paired": self.pairing.status == "paired",
            **self.pairing.snapshot(),
        }

    def start(self) -> None:
        for host in self._hosts:
            threading.Thread(target=self._serve_host, args=(host,), daemon=True).start()
        if self._announce:
            threading.Thread(target=self._announce_loop, daemon=True).start()

    def _announce_loop(self) -> None:
        """Keep a live Pair ID with KiroDesk, so an owner on this network sees the board in the wizard."""
        while not self._stop.is_set() and self.pairing.status != "paired":
            if self.pairing.snapshot()["pair_status"] in ("idle", "expired"):
                try:
                    self.pairing.start(self._name or _setup_hostname())
                except (httpx.HTTPError, RuntimeError, ValueError):
                    logger.info("Could not announce the board to KiroDesk yet; retrying")
            self._stop.wait(SETUP_ANNOUNCE_SECONDS)

    def stop(self) -> None:
        self._stop.set()
        for server in self._servers:
            server.shutdown()
            server.server_close()

    def _serve_host(self, host: str) -> None:
        from http.server import ThreadingHTTPServer

        # The USB gadget address only exists while the cable is plugged in: keep retrying.
        while not self._stop.is_set():
            try:
                server = ThreadingHTTPServer((host, self._port), self._handler())
            except OSError as exc:
                logger.info("Setup not on %s:%s yet (%s); retrying", host, self._port, type(exc).__name__)
                self._stop.wait(10)
                continue
            self._servers.append(server)
            self.ports[host] = server.server_address[1]
            logger.info("Setup ready on http://%s:%s/setup", host, server.server_address[1])
            server.serve_forever(poll_interval=0.5)
            return

    def _handler(self) -> Any:
        from http.server import BaseHTTPRequestHandler

        owner = self

        class Handler(BaseHTTPRequestHandler):
            server_version = "KiroDeskSetup"

            def log_message(self, fmt: str, *args: Any) -> None:
                return

            def _allowed_origin(self) -> str | None:
                origin = self.headers.get("Origin") or ""
                return origin if origin in owner._origins else None

            def _cors(self) -> None:
                origin = self._allowed_origin()
                if origin:
                    self.send_header("Access-Control-Allow-Origin", origin)
                    self.send_header("Vary", "Origin")
                    self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                    self.send_header("Access-Control-Allow-Headers", "Content-Type")
                    # Chrome Private Network Access: let the KiroDesk page reach this board.
                    self.send_header("Access-Control-Allow-Private-Network", "true")

            def _json(self, status: int, payload: dict[str, Any]) -> None:
                body = json.dumps(payload).encode()
                self.send_response(status)
                self._cors()
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def do_OPTIONS(self) -> None:  # noqa: N802
                self.send_response(204)
                self._cors()
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_GET(self) -> None:  # noqa: N802
                if self.path.split("?")[0] != "/setup":
                    self._json(404, {"ok": False, "error": "not_found"})
                    return
                self._json(200, owner.status())

            def do_POST(self) -> None:  # noqa: N802
                # Read the (bounded) body before any reply, but parse it only after the checks.
                # Closing a socket with unread data resets the connection, so a rejected client
                # would see a network error instead of the 403/404/409.
                try:
                    length = min(max(int(self.headers.get("Content-Length") or 0), 0), SETUP_MAX_BODY)
                except ValueError:
                    length = 0
                raw = self.rfile.read(length) if length else b""
                if self.path.split("?")[0] != "/setup":
                    self._json(404, {"ok": False, "error": "not_found"})
                    return
                if not self._allowed_origin():
                    self._json(403, {"ok": False, "error": "Open the setup from KiroDesk."})
                    return
                if owner.pairing.status == "paired":
                    self._json(409, {"ok": False, "error": "This board is already paired."})
                    return
                try:
                    body = json.loads(raw or b"{}")
                except (ValueError, json.JSONDecodeError):
                    body = {}
                name = " ".join(str((body or {}).get("name") or "").split())[:64]
                if not _SETUP_NAME_RE.match(name):
                    self._json(400, {"ok": False, "error": "Give the board a name (up to 64 characters)."})
                    return
                owner._name = name
                try:
                    owner.pairing.start(name)
                except (httpx.HTTPError, RuntimeError, ValueError):
                    self._json(502, {"ok": False, "error": "The board could not reach KiroDesk. Check its internet connection."})
                    return
                self._json(200, owner.status())

        return Handler


def _csv(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


def setup_and_wait(env_file: Path) -> tuple[str, str]:
    """Run USB setup until an owner confirms the board, save its credentials, return them."""
    cloud_url = os.environ.get("CLOUD_URL", "").strip()
    if not cloud_url:
        raise SystemExit("Not paired and CLOUD_URL is not set: cannot start USB setup.")

    def _save(device_id: str, device_token: str) -> None:
        write_env_values(env_file, {"CLOUD_RELAY_URL": relay_url_for(cloud_url), "DEVICE_TOKEN": device_token})
        logger.info("Paired as board %s; credentials saved", device_id)

    server = SetupServer(
        cloud_url=cloud_url,
        hosts=_csv(os.environ.get("KIRODESK_SETUP_HOSTS", "192.168.55.1,127.0.0.1")),
        port=int(os.environ.get("KIRODESK_SETUP_PORT", "8800")),
        origins=_csv(os.environ.get("KIRODESK_SETUP_ORIGINS", "https://kirodesk.vercel.app,http://localhost:3000")),
        on_paired=_save,
    )
    server.start()
    logger.info("Not paired: waiting for setup from KiroDesk over USB")
    server.paired.wait()
    server.stop()
    assert server.credentials is not None
    return relay_url_for(cloud_url), server.credentials[1]


def main() -> None:
    """CLI entrypoint configured via environment variables (or `--pair CODE` to onboard)."""
    if "--pair" in sys.argv[1:]:
        sys.exit(pair_main(sys.argv[1:]))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    env_file = Path(os.environ.get("DESK_ENV_FILE", "/etc/kiro-desk/agent.env"))
    local_api_url = os.environ.get("LOCAL_API_URL", "http://127.0.0.1:8000")
    operator_token = os.environ.get("KIRODESK_OPERATOR_TOKEN") or None
    while True:
        relay_url = os.environ.get("CLOUD_RELAY_URL", "").strip()
        device_token = os.environ.get("DEVICE_TOKEN", "").strip()
        if not relay_url or not device_token:
            relay_url, device_token = setup_and_wait(env_file)
        # Returns only after the board was removed and reset; then wait for setup again.
        asyncio.run(
            run_agent_loop(
                relay_url=relay_url,
                device_token=device_token,
                local_api_url=local_api_url,
                operator_token=operator_token,
                env_file=env_file,
            )
        )


if __name__ == "__main__":
    main()

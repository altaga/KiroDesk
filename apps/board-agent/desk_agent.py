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
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
import websockets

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


async def _serve_frame(
    frame: dict[str, Any],
    client: httpx.AsyncClient,
    local_api_url: str,
    operator_token: str | None,
    send: Any,
) -> None:
    try:
        if wants_stream(frame):
            await stream_proxy_frame(frame, client, local_api_url, operator_token, send)
        else:
            await send(await handle_proxy_frame(frame, client, local_api_url, operator_token))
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
) -> None:
    """Maintain a persistent outbound WebSocket connection to KiroDesk Cloud."""
    validated_local = validate_local_api_url(local_api_url)
    parsed_relay = urlparse(relay_url)
    if parsed_relay.scheme not in {"ws", "wss"}:
        raise ValueError("CLOUD_RELAY_URL must use ws:// or wss:// scheme.")
    if not device_token.strip():
        raise ValueError("DEVICE_TOKEN must not be empty.")

    backoff = 1.0
    async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, read=None)) as client:
        while True:
            try:
                async with websockets.connect(
                    relay_url,
                    additional_headers={"X-Device-Token": device_token},
                    ping_interval=20,
                    ping_timeout=10,
                ) as ws:
                    logger.info("Connected to cloud relay at %s", relay_url)
                    backoff = 1.0
                    send_lock = asyncio.Lock()
                    tasks: set[asyncio.Task[None]] = set()

                    async def send(reply: dict[str, Any], _ws: Any = ws, _lock: asyncio.Lock = send_lock) -> None:
                        async with _lock:
                            await _ws.send(json.dumps(reply))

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
                                _serve_frame(frame, client, validated_local, operator_token, send)
                            )
                            tasks.add(task)
                            task.add_done_callback(tasks.discard)
                    finally:
                        for task in tasks:
                            task.cancel()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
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


def main() -> None:
    """CLI entrypoint configured via environment variables (or `--pair CODE` to onboard)."""
    if "--pair" in sys.argv[1:]:
        sys.exit(pair_main(sys.argv[1:]))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    relay_url = os.environ["CLOUD_RELAY_URL"]
    device_token = os.environ["DEVICE_TOKEN"]
    local_api_url = os.environ.get("LOCAL_API_URL", "http://127.0.0.1:8000")
    operator_token = os.environ.get("KIRODESK_OPERATOR_TOKEN") or None
    asyncio.run(
        run_agent_loop(
            relay_url=relay_url,
            device_token=device_token,
            local_api_url=local_api_url,
            operator_token=operator_token,
        )
    )


if __name__ == "__main__":
    main()

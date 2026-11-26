"""Operator view of a project's MCP servers (`.kiro/settings/mcp.json`).

The operator can see every server, switch one on or off, and add or remove *remote* servers
(HTTPS URL only). Adding a local server means running a command on the board, so that stays a
file-level, deploy-time decision and is deliberately not offered here.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from app.kiro.specs_fs import resolve_kiro_root
from app.kiro.types import KiroEngineError

SERVER_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_BLOCKED_SUFFIXES = (".local", ".internal", ".localhost", ".lan", ".home", ".corp")


def _fail(message: str, *, code: str = "INVALID_MCP", status: int = 422, field: str | None = None) -> KiroEngineError:
    return KiroEngineError(code=code, message=message, status_code=status, field=field)


def _config_path(workspace_root: Path) -> Path:
    root = resolve_kiro_root(workspace_root)
    path = (root / "settings" / "mcp.json").resolve()
    if not path.is_relative_to(root):
        raise _fail("Invalid path.")
    return path


def _load(workspace_root: Path) -> dict[str, Any]:
    path = _config_path(workspace_root)
    if not path.is_file():
        return {"mcpServers": {}}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise _fail("mcp.json is unreadable.", code="MCP_CONFIG_INVALID") from exc
    if not isinstance(data, dict):
        raise _fail("mcp.json must be an object.", code="MCP_CONFIG_INVALID")
    if not isinstance(data.get("mcpServers"), dict):
        data["mcpServers"] = {}
    return data


def _save(workspace_root: Path, data: dict[str, Any]) -> None:
    path = _config_path(workspace_root)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".mcp-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(data, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def _describe(name: str, cfg: Any) -> dict[str, Any]:
    cfg = cfg if isinstance(cfg, dict) else {}
    if isinstance(cfg.get("url"), str):
        kind, where = "remote", urlsplit(cfg["url"]).hostname or "remote host"
    else:
        command = str(cfg.get("command") or "")
        kind, where = "local", Path(command).name or "command"
    return {"name": name, "kind": kind, "runs": where, "disabled": bool(cfg.get("disabled", False))}


def list_servers(workspace_root: Path) -> list[dict[str, Any]]:
    servers = _load(workspace_root)["mcpServers"]
    return [_describe(name, cfg) for name, cfg in sorted(servers.items())]


def set_disabled(workspace_root: Path, name: str, disabled: bool) -> dict[str, Any]:
    data = _load(workspace_root)
    servers = data["mcpServers"]
    if name not in servers or not isinstance(servers[name], dict):
        raise _fail("MCP server not found.", code="MCP_NOT_FOUND", status=404, field="name")
    if disabled:
        servers[name]["disabled"] = True
    else:
        servers[name].pop("disabled", None)
    _save(workspace_root, data)
    return _describe(name, servers[name])


def _check_remote_url(url: str) -> str:
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or not host:
        raise _fail("Remote MCP servers must use an https:// address.", field="url")
    if parts.username or parts.password:
        raise _fail("Do not put credentials in the address.", field="url")
    if parts.query or parts.fragment:
        raise _fail("The address must not include a query string; keys do not belong in URLs.", field="url")
    if "." not in host or host == "localhost" or host.endswith(_BLOCKED_SUFFIXES):
        raise _fail("That host is not a public internet address.", field="url")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        if not ip.is_global:
            raise _fail("Private and link-local addresses are not allowed.", field="url")
    if len(url) > 300:
        raise _fail("The address is too long.", field="url")
    return url.strip()


def add_remote(workspace_root: Path, name: str, url: str) -> dict[str, Any]:
    if not SERVER_NAME.fullmatch(name):
        raise _fail("Names use letters, digits, dashes and underscores (up to 64).", field="name")
    clean = _check_remote_url(url)
    data = _load(workspace_root)
    if name in data["mcpServers"]:
        raise _fail("A server with that name already exists.", code="MCP_EXISTS", status=409, field="name")
    data["mcpServers"][name] = {"url": clean}
    _save(workspace_root, data)
    return _describe(name, data["mcpServers"][name])


def remove_remote(workspace_root: Path, name: str) -> None:
    data = _load(workspace_root)
    cfg = data["mcpServers"].get(name)
    if cfg is None:
        raise _fail("MCP server not found.", code="MCP_NOT_FOUND", status=404, field="name")
    if not (isinstance(cfg, dict) and isinstance(cfg.get("url"), str) and "command" not in cfg):
        raise _fail("Only remote servers added here can be removed from the interface.", code="MCP_PROTECTED", status=403, field="name")
    del data["mcpServers"][name]
    _save(workspace_root, data)

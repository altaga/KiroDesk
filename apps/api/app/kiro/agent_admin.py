"""Create, edit and delete workspace agents and read the MCP catalog, fail closed.

Agents are plain JSON files in <workspace>/.kiro/agents. Because they decide which tools Kiro may
use unattended, this module never lets a caller grant unattended write or shell access: those
tools can be *available* to an agent, but they never appear in `allowedTools`, so every use
raises an approval prompt for the operator. MCP servers can only be chosen from the catalog in
.kiro/settings/mcp.json; callers cannot supply commands.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.kiro.agents import BUILTIN_AGENTS
from app.kiro.types import KiroEngineError

AGENT_NAME = re.compile(r"^[a-z][a-z0-9-]{1,39}$")
SERVER_NAME = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# Usable without asking the operator.
UNATTENDED_TOOLS: tuple[str, ...] = ("read", "grep", "glob", "thinking", "knowledge", "todo")
# Available to the agent, but every use must be approved by the operator.
APPROVAL_TOOLS: tuple[str, ...] = ("write", "shell")

ToolName = Literal["read", "grep", "glob", "thinking", "knowledge", "todo", "write", "shell"]

# Never writable unattended, whatever an agent's allowed paths say.
SECRET_WRITE_DENY: tuple[str, ...] = ("**/.env*", "**/.git/**", "**/*.pem", "**/*.key", "**/id_rsa*")
_WRITE_PATH = re.compile(r"^[A-Za-z0-9._-][A-Za-z0-9._/*-]{0,119}$")
MAX_WRITE_PATHS = 5

_RESERVED_PREFIXES = ("kiro_", "kd-gen-")
_BUILTIN_NAMES = frozenset(item["name"] for item in BUILTIN_AGENTS)
_MAX_CATALOG_BYTES = 65_536


class AgentSpec(BaseModel):
    """Operator-editable agent fields. Anything else is rejected (no mass assignment)."""

    model_config = ConfigDict(extra="forbid")

    description: str = Field(default="", max_length=240)
    prompt: str = Field(default="", max_length=4000)
    tools: list[ToolName] = Field(default_factory=lambda: ["read", "grep", "glob"], max_length=8)
    mcp_servers: list[str] = Field(default_factory=list, max_length=8)
    write_paths: list[str] = Field(default_factory=list, max_length=MAX_WRITE_PATHS)

    @field_validator("write_paths")
    @classmethod
    def _write_paths(cls, value: list[str]) -> list[str]:
        """Workspace-relative globs where writes need no approval. Everything else still asks."""
        cleaned: list[str] = []
        for raw in value:
            path = raw.strip()
            segments = path.split("/")
            if (
                not _WRITE_PATH.match(path)
                or any(seg in ("", ".", "..") for seg in segments)
                or "*" in segments[0]
                or any(seg.startswith((".git", ".env")) for seg in segments)
            ):
                raise ValueError(
                    f"Invalid write path {raw!r}: use a relative folder like docs/** or .kiro/specs/**."
                )
            if path not in cleaned:
                cleaned.append(path)
        return cleaned

    @field_validator("mcp_servers")
    @classmethod
    def _server_names(cls, value: list[str]) -> list[str]:
        for item in value:
            if not SERVER_NAME.match(item):
                raise ValueError(f"Invalid MCP server name {item!r}.")
        return list(dict.fromkeys(value))

    @field_validator("tools")
    @classmethod
    def _unique_tools(cls, value: list[ToolName]) -> list[ToolName]:
        return list(dict.fromkeys(value))


def _agents_dir(workspace_root: Path) -> Path:
    return (workspace_root.resolve() / ".kiro" / "agents").resolve()


def _agent_path(workspace_root: Path, name: str) -> Path:
    """Resolve an editable agent file strictly inside .kiro/agents."""
    if not AGENT_NAME.match(name) or name.startswith(_RESERVED_PREFIXES) or name in _BUILTIN_NAMES:
        raise KiroEngineError(
            code="INVALID_AGENT_NAME",
            message="Agent names use lowercase letters, digits and dashes (2-40 chars) and cannot be reserved.",
            status_code=422,
            field="name",
        )
    directory = _agents_dir(workspace_root)
    target = (directory / f"{name}.json").resolve()
    if target.parent != directory:
        raise KiroEngineError(code="INVALID_AGENT_NAME", message="Invalid agent path.", status_code=422, field="name")
    return target


def load_mcp_catalog(workspace_root: Path) -> dict[str, dict[str, Any]]:
    """Vetted MCP servers the operator may attach to agents and chats.

    Relative script paths in `args` are made absolute against this workspace, so a server shipped
    with the board works from any project directory.
    """
    path = workspace_root.resolve() / ".kiro" / "settings" / "mcp.json"
    try:
        if not path.is_file() or path.stat().st_size > _MAX_CATALOG_BYTES:
            return {}
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    servers = data.get("mcpServers") if isinstance(data, dict) else None
    if not isinstance(servers, dict):
        return {}
    catalog: dict[str, dict[str, Any]] = {}
    for name, cfg in servers.items():
        if SERVER_NAME.match(str(name)) and isinstance(cfg, dict) and not cfg.get("disabled"):
            entry = dict(cfg)
            raw_args = entry.get("args")
            if isinstance(raw_args, list):
                root = workspace_root.resolve()
                entry["args"] = [
                    str((root / arg).resolve())
                    if isinstance(arg, str) and not Path(arg).is_absolute() and (root / arg).is_file()
                    else arg
                    for arg in raw_args
                ]
            catalog[str(name)] = entry
    return catalog


def describe_catalog(workspace_root: Path) -> list[dict[str, Any]]:
    return [
        {
            "name": name,
            "command": str(cfg.get("command") or cfg.get("url") or ""),
            # Never expose host paths: show only the file name of absolute arguments.
            "args": [Path(str(a)).name if Path(str(a)).is_absolute() else str(a) for a in cfg.get("args", [])][:8]
            if isinstance(cfg.get("args"), list)
            else [],
        }
        for name, cfg in sorted(load_mcp_catalog(workspace_root).items())
    ]


def build_agent_document(
    name: str,
    spec: AgentSpec,
    catalog: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Compose the on-disk agent config. Unattended grants are limited to read-only tools."""
    unknown = [server for server in spec.mcp_servers if server not in catalog]
    if unknown:
        raise KiroEngineError(
            code="UNKNOWN_MCP_SERVER",
            message=f"MCP server(s) not in the catalog: {', '.join(unknown)}.",
            status_code=422,
            field="mcp_servers",
        )
    tools = list(spec.tools) + [f"@{server}" for server in spec.mcp_servers]
    allowed = [tool for tool in spec.tools if tool in UNATTENDED_TOOLS] + [
        f"@{server}" for server in spec.mcp_servers
    ]
    document: dict[str, Any] = {
        "name": name,
        "description": spec.description.strip(),
        "prompt": spec.prompt.strip() or None,
        "mcpServers": {server: catalog[server] for server in spec.mcp_servers},
        "tools": tools,
        "toolAliases": {},
        "allowedTools": allowed,
        "resources": ["file://.kiro/steering/**/*.md"],
        "toolsSettings": {},
        "includeMcpJson": False,
        "model": None,
    }
    if spec.write_paths and "write" in spec.tools:
        # Kiro permission rules: writes inside these folders need no approval; any other write
        # still raises a prompt. Secrets are denied outright, whatever the allowed paths say.
        rules: list[dict[str, Any]] = [{"capability": "fs_read", "effect": "allow"}]
        if spec.mcp_servers:
            rules.append(
                {"capability": "mcp", "match": [f"{server}/*" for server in spec.mcp_servers], "effect": "allow"}
            )
        rules.append({"capability": "fs_write", "match": list(spec.write_paths), "effect": "allow"})
        rules.append({"capability": "fs_write", "match": list(SECRET_WRITE_DENY), "effect": "deny"})
        document["permissions"] = {"rules": rules}
    return document


def _write_atomic(target: Path, document: dict[str, Any]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".agent-", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(document, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        os.replace(tmp_name, target)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def save_agent(
    workspace_root: Path,
    name: str,
    spec: AgentSpec,
    *,
    catalog_root: Path | None = None,
) -> dict[str, Any]:
    target = _agent_path(workspace_root, name)
    document = build_agent_document(name, spec, load_mcp_catalog(catalog_root or workspace_root))
    _write_atomic(target, document)
    return read_agent(workspace_root, name)


def read_agent(workspace_root: Path, name: str) -> dict[str, Any]:
    target = _agent_path(workspace_root, name)
    if not target.is_file():
        raise KiroEngineError(code="AGENT_NOT_FOUND", message="Agent not found.", status_code=404, field="name")
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise KiroEngineError(code="AGENT_INVALID", message="Agent file is unreadable.", status_code=422) from exc
    servers = data.get("mcpServers") if isinstance(data.get("mcpServers"), dict) else {}
    permissions = data.get("permissions") if isinstance(data.get("permissions"), dict) else {}
    rules = permissions.get("rules") if isinstance(permissions.get("rules"), list) else []
    write_paths: list[str] = []
    for rule in rules:
        if (
            isinstance(rule, dict)
            and rule.get("capability") == "fs_write"
            and rule.get("effect") == "allow"
            and isinstance(rule.get("match"), list)
        ):
            write_paths.extend(str(m) for m in rule["match"] if isinstance(m, str))
    return {
        "name": name,
        "description": str(data.get("description") or ""),
        "prompt": str(data.get("prompt") or ""),
        "tools": [t for t in data.get("tools", []) if isinstance(t, str) and not t.startswith("@")],
        "mcp_servers": sorted(servers),
        "write_paths": write_paths[:MAX_WRITE_PATHS],
    }


def delete_agent(workspace_root: Path, name: str) -> None:
    target = _agent_path(workspace_root, name)
    if not target.is_file():
        raise KiroEngineError(code="AGENT_NOT_FOUND", message="Agent not found.", status_code=404, field="name")
    target.unlink()


_GENERATED_TTL_SECONDS = 24 * 3600


def ensure_generated_agent(
    workspace_root: Path,
    base_agent: str | None,
    servers: list[str],
    *,
    catalog_root: Path | None = None,
) -> tuple[str, dict[str, Any]]:
    """Build (idempotently) an ephemeral agent: a base agent plus the chosen catalog MCP servers.

    The name is derived from the content, so identical selections reuse one file. Unattended
    grants stay read-only; the chosen MCP servers come only from the vetted catalog.
    """
    import hashlib
    import time

    catalog = load_mcp_catalog(catalog_root or workspace_root)
    unknown = [server for server in servers if server not in catalog]
    if unknown:
        raise KiroEngineError(
            code="UNKNOWN_MCP_SERVER",
            message=f"MCP server(s) not in the catalog: {', '.join(unknown)}.",
            status_code=422,
            field="mcp_servers",
        )

    prompt: str | None = None
    tools: list[str] = ["read", "grep", "glob", "thinking"]
    base_servers: list[str] = []
    if base_agent and base_agent not in _BUILTIN_NAMES and AGENT_NAME.match(base_agent):
        base_path = _agents_dir(workspace_root) / f"{base_agent}.json"
        try:
            base = json.loads(base_path.read_text(encoding="utf-8"))
            prompt = str(base.get("prompt") or "") or None
            tools = [t for t in base.get("tools", []) if isinstance(t, str) and not t.startswith("@")]
            base_servers = [s for s in (base.get("mcpServers") or {}) if s in catalog]
        except (OSError, json.JSONDecodeError):
            pass

    chosen = list(dict.fromkeys([*base_servers, *servers]))
    digest = hashlib.sha256(json.dumps([base_agent, sorted(chosen), tools, prompt]).encode()).hexdigest()[:10]
    name = f"kd-gen-{digest}"
    allowed = [t for t in tools if t in UNATTENDED_TOOLS] + [f"@{s}" for s in chosen]
    document = {
        "name": name,
        "description": "Generated: base agent with chat-selected MCP servers.",
        "prompt": prompt,
        "mcpServers": {s: catalog[s] for s in chosen},
        "tools": [*tools, *[f"@{s}" for s in chosen]],
        "toolAliases": {},
        "allowedTools": allowed,
        "resources": ["file://.kiro/steering/**/*.md"],
        "toolsSettings": {},
        "includeMcpJson": False,
        "model": None,
    }

    directory = _agents_dir(workspace_root)
    target = directory / f"{name}.json"
    if not target.is_file():
        _write_atomic(target, document)
    now = time.time()
    for stale in directory.glob("kd-gen-*"):  # includes Kiro's own .bak copies
        try:
            if stale != target and now - stale.stat().st_mtime > _GENERATED_TTL_SECONDS:
                stale.unlink()
        except OSError:
            continue
    info = {
        "name": name,
        "builtin": False,
        "allowed_tools": allowed,
        "tools": document["tools"],
        "mcp_servers": chosen,
    }
    return name, info

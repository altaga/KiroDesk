"""Workspace agent registry and model catalog for the headless Kiro engine."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

from app.kiro.guard import is_test_environment
from app.kiro.types import KiroEngineError

BUILTIN_AGENTS: tuple[dict[str, Any], ...] = (
    {"name": "kiro_default", "description": "Default Kiro agent.", "builtin": True},
    {"name": "kiro_planner", "description": "Breaks ideas into implementation plans.", "builtin": True},
    {"name": "kiro_help", "description": "Answers questions about Kiro features.", "builtin": True},
)

FALLBACK_MODELS: tuple[dict[str, Any], ...] = (
    {"id": "auto", "name": "auto", "rate_multiplier": 1.0},
    {"id": "claude-haiku-4.5", "name": "claude-haiku-4.5", "rate_multiplier": 0.4},
    {"id": "claude-sonnet-4.5", "name": "claude-sonnet-4.5", "rate_multiplier": 1.3},
)

_AGENT_NAME = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_MAX_AGENT_BYTES = 65_536
_MODEL_CACHE_TTL_SECONDS = 600.0
_model_cache: dict[str, Any] = {"at": 0.0, "models": None}

_APPROVAL_TOKEN = re.compile(r"^(fs_write|execute_bash|@[A-Za-z0-9_-]{1,64}(/[A-Za-z0-9_-]{1,64})?)$")


def list_agents(workspace_root: Path) -> list[dict[str, Any]]:
    """Return built-in agents plus validated agent configs from <workspace>/.kiro/agents."""
    agents: list[dict[str, Any]] = [dict(item) for item in BUILTIN_AGENTS]
    agents_dir = (workspace_root.resolve() / ".kiro" / "agents").resolve()
    if not agents_dir.is_dir() or not agents_dir.is_relative_to(workspace_root.resolve()):
        return agents

    for path in sorted(agents_dir.glob("*.json")):
        resolved = path.resolve()
        if not resolved.is_file() or not resolved.is_relative_to(agents_dir):
            continue
        try:
            if resolved.stat().st_size > _MAX_AGENT_BYTES:
                continue
            data = json.loads(resolved.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        name = data.get("name") if isinstance(data, dict) else None
        if not isinstance(name, str) or not _AGENT_NAME.match(name) or name.startswith("kd-gen-"):
            continue
        servers = data.get("mcpServers")
        agents.append(
            {
                "name": name,
                "description": str(data.get("description") or "")[:240],
                "builtin": False,
                "tools": [str(t) for t in data.get("tools", []) if isinstance(t, str)][:32],
                "allowed_tools": [str(t) for t in data.get("allowedTools", []) if isinstance(t, str)][:32],
                "mcp_servers": sorted(servers) if isinstance(servers, dict) else [],
            }
        )
    return agents


def require_known_agent(workspace_root: Path, agent: str | None) -> dict[str, Any] | None:
    """Fail closed when a requested agent is neither built in nor defined in the workspace."""
    if agent is None:
        return None
    for item in list_agents(workspace_root):
        if item["name"] == agent:
            return item
    raise KiroEngineError(
        code="UNKNOWN_AGENT",
        message=f"Agent {agent!r} is not defined in this workspace.",
        status_code=400,
        field="agent",
    )


def trust_token_for_tool(title: str | None) -> str | None:
    """Map a Kiro approval prompt title to the narrowest trust token, or None if unsupported."""
    if not title:
        return None
    text = title.strip()
    if text.startswith("@") and _APPROVAL_TOKEN.match(text):
        return text
    lowered = text.lower()
    if any(word in lowered for word in ("write", "create", "edit", "patch", "replace")):
        return "fs_write"
    if any(word in lowered for word in ("bash", "shell", "command", "execute", "run")):
        return "execute_bash"
    return None


def validate_approval_tokens(tokens: list[str], *, allow_shell: bool) -> list[str]:
    """Validate operator-approved trust tokens; never accept wildcards or unattended shell."""
    cleaned: list[str] = []
    for token in tokens:
        value = token.strip()
        if not _APPROVAL_TOKEN.match(value):
            raise KiroEngineError(
                code="INVALID_APPROVAL_TOKEN",
                message=f"Approval token {value!r} is not allowed.",
                status_code=400,
                field="approve_tools",
            )
        if value == "execute_bash" and not allow_shell:
            raise KiroEngineError(
                code="SHELL_APPROVAL_DISABLED",
                message="Shell execution approvals are disabled on this node.",
                status_code=403,
                field="approve_tools",
            )
        if value not in cleaned:
            cleaned.append(value)
    return cleaned


def list_models(cli_bin: str) -> list[dict[str, Any]]:
    """Return the Kiro model catalog (cached); static fallback in tests or when unavailable."""
    now = time.monotonic()
    cached = _model_cache["models"]
    if cached is not None and now - float(_model_cache["at"]) < _MODEL_CACHE_TTL_SECONDS:
        return list(cached)

    resolved = None if is_test_environment() else shutil.which(cli_bin)
    models: list[dict[str, Any]] = [dict(item) for item in FALLBACK_MODELS]
    if resolved:
        try:
            proc = subprocess.run(
                [resolved, "chat", "--list-models", "-f", "json"],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            payload = json.loads(proc.stdout)
            parsed = [
                {
                    "id": str(item["model_id"]),
                    "name": str(item.get("model_name") or item["model_id"]),
                    "rate_multiplier": float(item.get("rate_multiplier") or 1.0),
                    "context_window_tokens": item.get("context_window_tokens"),
                }
                for item in payload.get("models", [])
                if isinstance(item, dict) and re.match(r"^[A-Za-z0-9._-]{1,64}$", str(item.get("model_id", "")))
            ]
            if parsed:
                models = parsed
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
            pass

    _model_cache["at"] = now
    _model_cache["models"] = models
    return list(models)

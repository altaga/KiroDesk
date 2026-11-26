"""Path-safe reader for inspecting workspace .kiro/ artifacts."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from app.kiro.agents import list_agents
from app.kiro.types import KiroEngineError


def resolve_kiro_root(workspace_root: Path) -> Path:
    """Return resolved path to <workspace_root>/.kiro."""
    return (workspace_root.resolve() / ".kiro").resolve()


def resolve_kiro_subpath(workspace_root: Path, rel_path: str) -> Path:
    """Resolve a relative path strictly within .kiro/, blocking traversal escapes."""
    cleaned = rel_path.strip().replace("\\", "/")
    if not cleaned or "\x00" in cleaned or cleaned.startswith("/"):
        raise KiroEngineError(
            code="INVALID_KIRO_PATH",
            message="Path must be a non-empty relative path inside .kiro/.",
            status_code=403,
            field="path",
        )

    kiro_root = resolve_kiro_root(workspace_root)
    candidate = (kiro_root / cleaned).resolve()
    if candidate == kiro_root or not candidate.is_relative_to(kiro_root):
        raise KiroEngineError(
            code="INVALID_KIRO_PATH",
            message="Path escapes .kiro workspace boundary.",
            status_code=403,
            field="path",
        )
    return candidate


def _safe_rel(path: Path, kiro_root: Path) -> str:
    return path.relative_to(kiro_root).as_posix()


def list_kiro_workspace(workspace_root: Path) -> dict[str, Any]:
    """Return structured metadata about steering, specs, hooks, and MCP settings."""
    kiro_root = resolve_kiro_root(workspace_root)
    if not kiro_root.exists() or not kiro_root.is_dir():
        return {
            "exists": False,
            "steering": [],
            "specs": [],
            "hooks": [],
            "workflows": [],
            "skills": [],
            "mcp_servers": [],
            "agents": [],
        }

    steering = [
        {"name": item.name, "path": _safe_rel(item, kiro_root)}
        for item in sorted((kiro_root / "steering").glob("*.md"))
        if item.is_file() and item.resolve().is_relative_to(kiro_root)
    ]

    specs: list[dict[str, Any]] = []
    specs_dir = kiro_root / "specs"
    if specs_dir.is_dir():
        for spec_dir in sorted(specs_dir.iterdir()):
            if not spec_dir.is_dir() or not spec_dir.resolve().is_relative_to(kiro_root):
                continue
            files = [
                {"name": f.name, "path": _safe_rel(f, kiro_root)}
                for f in sorted(spec_dir.glob("*.md"))
                if f.is_file() and f.resolve().is_relative_to(kiro_root)
            ]
            specs.append({"name": spec_dir.name, "files": files})

    hooks = [
        {"name": item.name, "path": _safe_rel(item, kiro_root)}
        for item in sorted((kiro_root / "hooks").glob("*.json"))
        if item.is_file() and item.resolve().is_relative_to(kiro_root)
    ]

    workflows = [
        {"name": item.name, "path": _safe_rel(item, kiro_root)}
        for pattern in ("*.workflow.json", "*.workflow.yaml", "*.workflow.yml")
        for item in sorted((kiro_root / "workflows").glob(pattern))
        if item.is_file() and item.resolve().is_relative_to(kiro_root)
    ]
    skills = [
        {"name": item.parent.name, "path": _safe_rel(item, kiro_root)}
        for item in sorted((kiro_root / "skills").glob("*/SKILL.md"))
        if item.is_file() and item.resolve().is_relative_to(kiro_root)
    ]

    mcp_servers: list[dict[str, Any]] = []
    mcp_path = kiro_root / "settings" / "mcp.json"
    if mcp_path.is_file() and mcp_path.resolve().is_relative_to(kiro_root):
        try:
            mcp_data = json.loads(mcp_path.read_text(encoding="utf-8"))
            raw_servers = mcp_data.get("mcpServers", {})
            if isinstance(raw_servers, dict):
                mcp_servers = [
                    {
                        "name": name,
                        "disabled": bool(cfg.get("disabled", False)) if isinstance(cfg, dict) else False,
                    }
                    for name, cfg in sorted(raw_servers.items())
                ]
        except (OSError, json.JSONDecodeError):
            mcp_servers = []

    agents = [item for item in list_agents(workspace_root) if not item.get("builtin")]
    known_servers = {item["name"] for item in mcp_servers}
    for agent in agents:
        for server in agent.get("mcp_servers", []):
            if server not in known_servers:
                known_servers.add(server)
                mcp_servers.append({"name": server, "disabled": False, "agent": agent["name"]})

    return {
        "exists": True,
        "steering": steering,
        "specs": specs,
        "hooks": hooks,
        "workflows": workflows,
        "skills": skills,
        "mcp_servers": mcp_servers,
        "agents": [{"name": a["name"], "description": a["description"]} for a in agents],
    }


def read_kiro_file(
    workspace_root: Path,
    rel_path: str,
    *,
    max_bytes: int = 131_072,
) -> dict[str, Any]:
    """Read a UTF-8 file inside .kiro/ safely with bounded size."""
    target = resolve_kiro_subpath(workspace_root, rel_path)
    if not target.exists() or not target.is_file():
        raise KiroEngineError(
            code="KIRO_FILE_NOT_FOUND",
            message="Requested .kiro file was not found.",
            status_code=404,
            field="path",
        )

    size = target.stat().st_size
    if size > max_bytes:
        raise KiroEngineError(
            code="KIRO_FILE_TOO_LARGE",
            message=f"File exceeds maximum readable size of {max_bytes} bytes.",
            status_code=413,
            field="path",
        )

    content = target.read_text(encoding="utf-8", errors="replace")
    kiro_root = resolve_kiro_root(workspace_root)
    return {
        "path": _safe_rel(target, kiro_root),
        "size_bytes": size,
        "content": content,
    }

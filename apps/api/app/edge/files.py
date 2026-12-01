"""Path-safe read-only workspace explorer blocking sensitive files and traversal."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.kiro.types import KiroEngineError

_SENSITIVE_SEGMENTS = frozenset({".git", ".venv", "privaterules", ".env", "secrets.env", ".dev.vars"})
_SENSITIVE_SUFFIXES = (".pem", ".key", ".p12", ".pfx")
# Hidden staging files of uploads and edits in progress (see file_admin.py): never listed or opened.
UPLOAD_PART_PREFIX = ".kd-upload-"


def _is_sensitive_parts(parts: tuple[str, ...]) -> bool:
    for part in parts:
        lowered = part.lower()
        if lowered in _SENSITIVE_SEGMENTS or lowered.startswith(".env.") or lowered.startswith(UPLOAD_PART_PREFIX):
            return True
    if parts:
        last = parts[-1].lower()
        if any(last.endswith(suffix) for suffix in _SENSITIVE_SUFFIXES):
            return True
    return False


def resolve_workspace_path(workspace_root: Path, rel_path: str) -> Path:
    """Resolve rel_path strictly inside workspace_root and block sensitive targets."""
    cleaned = rel_path.strip().replace("\\", "/")
    if not cleaned or "\x00" in cleaned or cleaned.startswith("/"):
        raise KiroEngineError(
            code="INVALID_WORKSPACE_PATH",
            message="Path must be a relative path inside the workspace.",
            status_code=403,
            field="path",
        )

    root = workspace_root.resolve()
    candidate = (root / cleaned).resolve()
    if not candidate.is_relative_to(root):
        raise KiroEngineError(
            code="INVALID_WORKSPACE_PATH",
            message="Path escapes configured workspace boundary.",
            status_code=403,
            field="path",
        )

    rel_parts = candidate.relative_to(root).parts
    if _is_sensitive_parts(rel_parts):
        raise KiroEngineError(
            code="SENSITIVE_PATH_BLOCKED",
            message="Access to sensitive or private files is blocked.",
            status_code=403,
            field="path",
        )

    return candidate


def list_workspace_dir(workspace_root: Path, rel_path: str = ".") -> dict[str, Any]:
    """List directory contents inside workspace_root excluding sensitive entries."""
    root = workspace_root.resolve()
    target = resolve_workspace_path(root, rel_path)
    if not target.exists() or not target.is_dir():
        raise KiroEngineError(
            code="WORKSPACE_DIR_NOT_FOUND",
            message="Requested workspace directory was not found.",
            status_code=404,
            field="path",
        )

    entries: list[dict[str, Any]] = []
    for item in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
        resolved = item.resolve()
        if not resolved.is_relative_to(root):
            continue
        rel_parts = resolved.relative_to(root).parts
        if _is_sensitive_parts(rel_parts):
            continue
        entries.append(
            {
                "name": item.name,
                "path": resolved.relative_to(root).as_posix(),
                "type": "dir" if item.is_dir() else "file",
                "size_bytes": None if item.is_dir() else item.stat().st_size,
                "link": item.is_symlink(),
            }
        )

    current_rel = "." if target == root else target.relative_to(root).as_posix()
    return {"path": current_rel, "entries": entries}


def read_workspace_file(
    workspace_root: Path,
    rel_path: str,
    *,
    max_bytes: int = 131_072,
) -> dict[str, Any]:
    """Read a bounded UTF-8 file inside workspace_root."""
    root = workspace_root.resolve()
    target = resolve_workspace_path(root, rel_path)
    if not target.exists() or not target.is_file():
        raise KiroEngineError(
            code="WORKSPACE_FILE_NOT_FOUND",
            message="Requested workspace file was not found.",
            status_code=404,
            field="path",
        )

    size = target.stat().st_size
    if size > max_bytes:
        raise KiroEngineError(
            code="WORKSPACE_FILE_TOO_LARGE",
            message=f"File exceeds maximum readable size of {max_bytes} bytes.",
            status_code=413,
            field="path",
        )

    raw = target.read_bytes()
    binary = b"\x00" in raw[:8192]
    return {
        "path": target.relative_to(root).as_posix(),
        "size_bytes": size,
        "mtime_ns": target.stat().st_mtime_ns,
        "binary": binary,
        "content": "" if binary else raw.decode("utf-8", errors="replace"),
    }

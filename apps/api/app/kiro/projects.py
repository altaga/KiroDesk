"""Per-board projects: named workspaces under a configured root, each with its own .kiro/.

A project is a directory directly inside KIRODESK_PROJECTS_ROOT. The existing workspace stays
available as the "default" project. Names are resolved only against what exists on disk, and the
resolved path must remain inside the root (no traversal, no symlink escape).
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from app.config import Settings
from app.kiro.security_hooks import ensure_security_hooks
from app.kiro.types import KiroEngineError

DEFAULT_PROJECT = "default"
PROJECT_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{1,39}$")
MAX_PROJECTS = 100

_STARTER_STEERING = """---
inclusion: always
---
# {name}

Describe what this project is, who it is for, and the conventions agents must follow.
"""


def _projects_root(settings: Settings) -> Path | None:
    root = settings.kirodesk_projects_root
    if root is None:
        return None
    return root.expanduser().resolve()


def list_projects(settings: Settings) -> list[dict[str, Any]]:
    """Default workspace first, then every project directory on the board."""
    default_root = settings.kiro_workspace_root.resolve()
    projects: list[dict[str, Any]] = [
        {
            "id": DEFAULT_PROJECT,
            "name": "Main workspace",
            "is_default": True,
            "has_kiro": (default_root / ".kiro").is_dir(),
        }
    ]
    root = _projects_root(settings)
    if root is None or not root.is_dir():
        return projects

    for entry in sorted(root.iterdir(), key=lambda p: p.name)[:MAX_PROJECTS]:
        try:
            resolved = entry.resolve()
        except OSError:
            continue
        if (
            not entry.is_dir()
            or entry.is_symlink()
            or not PROJECT_NAME.match(entry.name)
            or resolved.parent != root
        ):
            continue
        projects.append(
            {
                "id": entry.name,
                "name": entry.name,
                "is_default": False,
                "has_kiro": (resolved / ".kiro").is_dir(),
            }
        )
    return projects


def resolve_project_root(settings: Settings, project: str | None) -> Path:
    """Map a project id to its directory, or fail closed."""
    if project is None or project == DEFAULT_PROJECT:
        return settings.kiro_workspace_root.resolve()
    if not PROJECT_NAME.match(project):
        raise KiroEngineError(
            code="PROJECT_NOT_FOUND", message="Project not found.", status_code=404, field="project"
        )
    root = _projects_root(settings)
    if root is not None and root.is_dir():
        candidate = root / project
        try:
            resolved = candidate.resolve()
        except OSError:
            resolved = None
        if (
            resolved is not None
            and candidate.is_dir()
            and not candidate.is_symlink()
            and resolved.parent == root
        ):
            return resolved
    raise KiroEngineError(
        code="PROJECT_NOT_FOUND", message="Project not found.", status_code=404, field="project"
    )


def create_project(settings: Settings, name: str) -> dict[str, Any]:
    """Create an empty project with a .kiro/ skeleton."""
    root = _projects_root(settings)
    if root is None:
        raise KiroEngineError(
            code="PROJECTS_DISABLED",
            message="This board has no projects directory configured.",
            status_code=409,
        )
    if not PROJECT_NAME.match(name):
        raise KiroEngineError(
            code="INVALID_PROJECT_NAME",
            message="Use 2-40 lowercase letters, digits or dashes, starting with a letter or digit.",
            status_code=422,
            field="name",
        )
    if name == DEFAULT_PROJECT:
        raise KiroEngineError(
            code="INVALID_PROJECT_NAME", message="That name is reserved.", status_code=422, field="name"
        )
    if len(list_projects(settings)) > MAX_PROJECTS:
        raise KiroEngineError(code="PROJECT_LIMIT", message="Project limit reached.", status_code=409)

    root.mkdir(parents=True, exist_ok=True)
    target = root / name
    if target.exists():
        raise KiroEngineError(
            code="PROJECT_EXISTS", message="A project with that name already exists.", status_code=409, field="name"
        )
    kiro = target / ".kiro"
    for sub in ("steering", "specs", "agents", "hooks", "settings"):
        (kiro / sub).mkdir(parents=True)
    (kiro / "steering" / "product.md").write_text(_STARTER_STEERING.format(name=name), encoding="utf-8")
    try:
        # New projects start guarded; every kiro_cli run re-checks and repairs this anyway.
        ensure_security_hooks(target, settings.kiro_workspace_root)
    except KiroEngineError:
        pass
    return {"id": name, "name": name, "is_default": False, "has_kiro": True}

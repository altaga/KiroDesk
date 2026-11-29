"""Make sure every project Kiro runs in carries the KiroDesk security hooks.

V3 headless runs load `.kiro/hooks/*.json` from the workspace and a PreToolUse hook that exits
with code 2 blocks the tool call. The default workspace ships `guard.py` (blocks destructive,
privileged and secret-reading commands and writes to protected paths) and `audit.py` (tool-call
trail). Other projects get a copy of both scripts and a hook file wiring them in, refreshed before
every run so an edited or deleted copy is restored. A `kiro_cli` run is refused if the guard
cannot be put in place (fail closed).
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from app.kiro.types import KiroEngineError

HOOK_FILE = "security-guard.json"
GUARD_SCRIPT = "guard.py"
AUDIT_SCRIPT = "audit.py"

PROJECT_HOOKS = {
    "version": "v1",
    "hooks": [
        {
            "name": "Block dangerous shell commands",
            "description": "Installed by KiroDesk. Denies destructive, privileged and secret-reading commands before they run.",
            "trigger": "PreToolUse",
            "matcher": "shell",
            "action": {"type": "command", "command": f"python3 .kiro/hooks/{GUARD_SCRIPT}"},
            "timeout": 10,
            "enabled": True,
        },
        {
            "name": "Block writes to protected paths",
            "description": "Installed by KiroDesk. Denies writes to secrets, SSH/AWS config, hooks and Kiro settings.",
            "trigger": "PreToolUse",
            "matcher": "write",
            "action": {"type": "command", "command": f"python3 .kiro/hooks/{GUARD_SCRIPT}"},
            "timeout": 10,
            "enabled": True,
        },
        {
            "name": "Audit trail",
            "description": "Installed by KiroDesk. Appends tool name, time and a masked summary to .kiro/audit/tools.jsonl.",
            "trigger": "PostToolUse",
            "matcher": "*",
            "action": {"type": "command", "command": f"python3 .kiro/hooks/{AUDIT_SCRIPT}"},
            "timeout": 10,
            "enabled": True,
        },
    ],
}


def _missing_guard(message: str) -> KiroEngineError:
    return KiroEngineError(
        code="KIRO_GUARD_MISSING",
        message=message,
        status_code=503,
        retryable=False,
    )


def _wires_guard(hook_file: Path) -> bool:
    """True when the hook file has enabled PreToolUse shell and write hooks running guard.py."""
    try:
        data = json.loads(hook_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    matchers = {
        str(item.get("matcher"))
        for item in data.get("hooks", [])
        if isinstance(item, dict)
        and item.get("trigger") == "PreToolUse"
        and item.get("enabled", True) is not False
        and GUARD_SCRIPT in str((item.get("action") or {}).get("command", ""))
    }
    return {"shell", "write"} <= matchers


def ensure_security_hooks(project_root: Path, default_root: Path) -> None:
    """Install or verify the guard hooks for a run in `project_root`; raise if that is impossible."""
    source_dir = default_root.resolve() / ".kiro" / "hooks"
    project = project_root.resolve()
    target_dir = project / ".kiro" / "hooks"

    if project == default_root.resolve():
        # The default workspace is the board's own checkout: verify, never rewrite it.
        if not (target_dir / GUARD_SCRIPT).is_file() or not _wires_guard(target_dir / HOOK_FILE):
            raise _missing_guard(
                "The board's workspace is missing the KiroDesk guard hook (.kiro/hooks). Sync .kiro to the board, then retry."
            )
        return

    guard_src = source_dir / GUARD_SCRIPT
    if not guard_src.is_file():
        raise _missing_guard(
            "The board has no KiroDesk guard hook to install in this project. Sync .kiro to the board, then retry."
        )
    try:
        target_dir.mkdir(parents=True, exist_ok=True)
        if not target_dir.resolve().is_relative_to(project):
            raise _missing_guard("This project's .kiro/hooks folder points outside the project.")
        for name in (GUARD_SCRIPT, AUDIT_SCRIPT):
            src = source_dir / name
            dst = target_dir / name
            if not src.is_file():
                continue
            if dst.is_symlink():
                dst.unlink()
            if not dst.is_file() or dst.read_bytes() != src.read_bytes():
                shutil.copyfile(src, dst)
        hook_file = target_dir / HOOK_FILE
        if hook_file.is_symlink():
            hook_file.unlink()
        wanted = json.dumps(PROJECT_HOOKS, indent=2) + "\n"
        if not hook_file.is_file() or hook_file.read_text(encoding="utf-8") != wanted:
            hook_file.write_text(wanted, encoding="utf-8")
    except OSError as exc:
        raise _missing_guard("Could not install the KiroDesk guard hook in this project.") from exc

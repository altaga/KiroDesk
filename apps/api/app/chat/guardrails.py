"""Deterministic action guardrails blocking catastrophic commands."""

from __future__ import annotations

import re
from enum import Enum

from pydantic import BaseModel

_SAFE_TOOLS = frozenset({"read", "list", "glob", "grep", "health", "status"})
_APPROVAL_TOOLS = frozenset(
    {"patch", "write", "edit", "delete", "deploy", "install", "run", "bash", "shell", "exec"}
)

# Kept in line with .kiro/hooks/guard.py, which applies the same rules inside Kiro runs.
_BLOCKED_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("root_recursive_delete", re.compile(r"rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(/|\*|~)", re.IGNORECASE)),
    (
        "recursive_force_delete",
        re.compile(r"\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\b", re.IGNORECASE),
    ),
    (
        "recursive_force_delete",
        re.compile(r"\brm\b[^;&|]*\s(-[a-zA-Z]*[rR]|--recursive)\b[^;&|]*\s(-[a-zA-Z]*f|--force)\b", re.IGNORECASE),
    ),
    (
        "recursive_force_delete",
        re.compile(r"\brm\b[^;&|]*\s(-[a-zA-Z]*f|--force)\b[^;&|]*\s(-[a-zA-Z]*[rR]|--recursive)\b", re.IGNORECASE),
    ),
    ("root_recursive_delete", re.compile(r"--no-preserve-root", re.IGNORECASE)),
    # Whole folders are deleted from the cockpit's file explorer, which refuses large or protected
    # ones; a shell command cannot be approved to do it (for example `rm -r apps`).
    ("bulk_delete", re.compile(r"\brm\b[^;&|]*\s(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(\s|$)", re.IGNORECASE)),
    ("bulk_delete", re.compile(r"\bfind\b[^;&|]*\s-delete\b", re.IGNORECASE)),
    ("bulk_delete", re.compile(r"\bfind\b[^;&|]*-exec\s+rm\b", re.IGNORECASE)),
    ("bulk_delete", re.compile(r"\bgit\s+clean\b[^;&|]*\s-[a-zA-Z]*d", re.IGNORECASE)),
    ("bulk_delete", re.compile(r"\b(shutil\.rmtree|rimraf|Remove-Item\b[^;&|]*-Recurse)", re.IGNORECASE)),
    ("privilege_escalation", re.compile(r"(^|[;&|\s])sudo\b", re.IGNORECASE)),
    ("privilege_escalation", re.compile(r"(^|[;&|\s])(su|doas|pkexec)(\s|$)", re.IGNORECASE)),
    ("filesystem_format", re.compile(r"\bmkfs(\.[a-z0-9]+)?\b", re.IGNORECASE)),
    ("filesystem_format", re.compile(r"\b(fdisk|parted|wipefs)\b", re.IGNORECASE)),
    ("raw_disk_write", re.compile(r"\bdd\s+if=", re.IGNORECASE)),
    ("raw_disk_write", re.compile(r"\bdd\s+[^|;]*\bof=/dev/", re.IGNORECASE)),
    ("raw_disk_write", re.compile(r">\s*/dev/(sd|nvme|mmcblk)", re.IGNORECASE)),
    ("system_power_control", re.compile(r"\b(shutdown|reboot|halt|poweroff)\b", re.IGNORECASE)),
    (
        "piped_remote_script",
        re.compile(r"\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b", re.IGNORECASE),
    ),
    ("fork_bomb", re.compile(r":\(\)\s*\{\s*:\|:&\s*\}\s*;:")),
    ("world_writable_system_path", re.compile(r"\bchmod\s+(-R\s+)?[0-7]*7[0-7]{0,2}\s+/", re.IGNORECASE)),
    ("cloud_metadata", re.compile(r"169\.254\.169\.254")),
    ("force_push", re.compile(r"\bgit\s+push\b[^;|&]*(--force|-f)\b", re.IGNORECASE)),
    (
        "secret_read",
        re.compile(
            r"(cat|less|more|head|tail|cp|scp|base64)\s+[^;|&]*(\.env\b|id_rsa|id_ed25519|\.pem\b|credentials|\.aws/|\.ssh/)",
            re.IGNORECASE,
        ),
    ),
    ("environment_dump", re.compile(r"\b(env|printenv)\b\s*($|[|;&>])", re.IGNORECASE)),
)


class RiskLevel(str, Enum):
    """Risk classification returned by action guardrails."""

    SAFE = "safe"
    REQUIRES_APPROVAL = "requires_approval"
    BLOCKED = "blocked"


class GuardrailVerdict(BaseModel):
    """Structured safety evaluation result for a requested tool action."""

    risk: RiskLevel
    tool: str
    reason: str
    matched_rule: str | None = None


def evaluate_action(tool: str, target: str) -> GuardrailVerdict:
    """Evaluate tool and target command/path against KiroDesk safety guardrails."""
    normalized_tool = tool.strip().lower()
    combined = f"{normalized_tool} {target}".strip()

    for rule_name, pattern in _BLOCKED_PATTERNS:
        if pattern.search(target) or pattern.search(combined):
            return GuardrailVerdict(
                risk=RiskLevel.BLOCKED,
                tool=normalized_tool,
                reason=f"Action blocked by safety guardrail ({rule_name}).",
                matched_rule=rule_name,
            )

    if normalized_tool in _SAFE_TOOLS:
        return GuardrailVerdict(
            risk=RiskLevel.SAFE,
            tool=normalized_tool,
            reason="Read-only inspection tool is permitted without manual approval.",
        )

    if normalized_tool in _APPROVAL_TOOLS:
        return GuardrailVerdict(
            risk=RiskLevel.REQUIRES_APPROVAL,
            tool=normalized_tool,
            reason="Mutating or shell action requires explicit operator approval.",
        )

    return GuardrailVerdict(
        risk=RiskLevel.REQUIRES_APPROVAL,
        tool=normalized_tool,
        reason="Unrecognized tool defaults fail-closed to operator approval.",
    )

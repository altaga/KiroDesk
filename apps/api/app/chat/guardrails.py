"""Deterministic action guardrails blocking catastrophic commands."""

from __future__ import annotations

import re
from enum import Enum

from pydantic import BaseModel

_SAFE_TOOLS = frozenset({"read", "list", "glob", "grep", "health", "status"})
_APPROVAL_TOOLS = frozenset(
    {"patch", "write", "edit", "delete", "deploy", "install", "run", "bash", "shell", "exec"}
)

_BLOCKED_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("root_recursive_delete", re.compile(r"rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(/|\*|~)", re.IGNORECASE)),
    ("privilege_escalation", re.compile(r"(^|[;&|\s])sudo\b", re.IGNORECASE)),
    ("filesystem_format", re.compile(r"\bmkfs(\.[a-z0-9]+)?\b", re.IGNORECASE)),
    ("raw_disk_write", re.compile(r"\bdd\s+if=", re.IGNORECASE)),
    ("system_power_control", re.compile(r"\b(shutdown|reboot|halt|poweroff)\b", re.IGNORECASE)),
    (
        "piped_remote_script",
        re.compile(r"\b(curl|wget)\b[^|]*\|\s*(ba)?sh\b", re.IGNORECASE),
    ),
    ("fork_bomb", re.compile(r":\(\)\s*\{\s*:\|:&\s*\}\s*;:")),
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

"""Path-scoped write permissions for editable agents."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.kiro.agent_admin import SECRET_WRITE_DENY, AgentSpec, read_agent, save_agent


def _doc(root: Path, name: str) -> dict:
    return json.loads((root / ".kiro" / "agents" / f"{name}.json").read_text(encoding="utf-8"))


def test_allowed_write_paths_become_kiro_permission_rules(tmp_path: Path) -> None:
    info = save_agent(
        tmp_path,
        "docs-writer",
        AgentSpec(tools=["read", "write"], write_paths=[".kiro/specs/**", "docs/**", "docs/**"]),
    )
    assert info["write_paths"] == [".kiro/specs/**", "docs/**"]  # de-duplicated, round-trips

    doc = _doc(tmp_path, "docs-writer")
    assert "write" in doc["tools"] and "write" not in doc["allowedTools"]  # old-style grant stays off
    rules = doc["permissions"]["rules"]
    allow = [r for r in rules if r["capability"] == "fs_write" and r["effect"] == "allow"]
    deny = [r for r in rules if r["capability"] == "fs_write" and r["effect"] == "deny"]
    assert allow[0]["match"] == [".kiro/specs/**", "docs/**"]
    assert deny[0]["match"] == list(SECRET_WRITE_DENY)  # secrets are denied outright
    assert rules.index(deny[0]) > rules.index(allow[0])  # deny is listed after allow so it can override


def test_write_paths_are_ignored_unless_write_tool_is_enabled(tmp_path: Path) -> None:
    save_agent(tmp_path, "reader", AgentSpec(tools=["read"], write_paths=["docs/**"]))
    assert "permissions" not in _doc(tmp_path, "reader")
    assert read_agent(tmp_path, "reader")["write_paths"] == []


def test_no_write_paths_means_no_permission_block(tmp_path: Path) -> None:
    save_agent(tmp_path, "plain", AgentSpec(tools=["read", "write"]))
    assert "permissions" not in _doc(tmp_path, "plain")


@pytest.mark.parametrize(
    "bad",
    [
        "/etc/**",  # absolute
        "~/notes/**",  # home expansion
        "C:/Windows/**",  # drive letter
        "../outside/**",  # traversal
        "docs/../../x",  # traversal inside
        "**",  # blanket allow
        "*.md",  # wildcard as the first segment
        "**/docs/**",  # wildcard first segment
        "docs//x",  # empty segment
        "docs/",  # trailing slash
        ".git/**",  # repository internals
        "app/.env",  # secrets
        ".env.local",
        "has space/**",
        "a" * 121,
        ".",
        "",
    ],
)
def test_unsafe_write_paths_are_rejected(bad: str) -> None:
    with pytest.raises(ValidationError):
        AgentSpec(tools=["write"], write_paths=[bad])


def test_write_paths_are_capped() -> None:
    with pytest.raises(ValidationError):
        AgentSpec(tools=["write"], write_paths=[f"d{i}/**" for i in range(6)])
    assert len(AgentSpec(tools=["write"], write_paths=[f"d{i}/**" for i in range(5)]).write_paths) == 5

"""Operator-editable Kiro project files: steering, skills, hooks and workflows.

Everything lands strictly inside `<project>/.kiro/`, under a fixed folder per kind, with a validated
name and a size cap. Content is checked for the kind it claims to be so the editor cannot be used to
plant arbitrary files or commands:

* steering  -> `.kiro/steering/<name>.md`
* skill     -> `.kiro/skills/<name>/SKILL.md` (front matter `name` must equal the folder)
* hook      -> `.kiro/hooks/<name>.json` (command actions may only run the scripts shipped in `.kiro/hooks/`)
* workflow  -> `.kiro/workflows/<name>.workflow.json`
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Literal

from app.kiro.specs_fs import resolve_kiro_root
from app.kiro.types import KiroEngineError

AssetKind = Literal["steering", "skill", "hook", "workflow"]
ASSET_KINDS: tuple[str, ...] = ("steering", "skill", "hook", "workflow")

NAME = re.compile(r"^[a-z0-9][a-z0-9-]{1,39}$")
MAX_BYTES = 32_768

HOOK_TRIGGERS = frozenset(
    {
        "PromptSubmit",
        "AgentStop",
        "SessionStart",
        "SessionEnd",
        "PreCompact",
        "PostCompact",
        "PreToolUse",
        "PermissionRequest",
        "PostToolUse",
        "PostFileSave",
        "FileCreate",
        "FileSave",
        "FileDelete",
        "PreTaskExecution",
        "PostTaskExecution",
    }
)
# Hooks may only run the guard scripts that ship with the project; free-form shell would let a
# saved file execute anything on the board.
HOOK_COMMAND = re.compile(r"^python3 \.kiro/hooks/[a-z0-9_]{1,40}\.py$")

PROTECTED = {("hook", "security-guard")}  # the shipped guard cannot be edited or deleted from the UI


def _fail(message: str, *, code: str = "INVALID_ASSET", status: int = 422, field: str | None = None) -> KiroEngineError:
    return KiroEngineError(code=code, message=message, status_code=status, field=field)


def asset_path(workspace_root: Path, kind: str, name: str) -> Path:
    if kind not in ASSET_KINDS:
        raise _fail("Unknown file type.", field="kind")
    if not NAME.fullmatch(name):
        raise _fail("Names use lowercase letters, digits and dashes (2-40 characters).", field="name")
    root = resolve_kiro_root(workspace_root)
    if kind == "steering":
        target = root / "steering" / f"{name}.md"
    elif kind == "skill":
        target = root / "skills" / name / "SKILL.md"
    elif kind == "hook":
        target = root / "hooks" / f"{name}.json"
    else:
        target = root / "workflows" / f"{name}.workflow.json"
    resolved = target.resolve()
    if not resolved.is_relative_to(root):
        raise _fail("Invalid path.", field="name")
    return resolved


def _front_matter(text: str) -> dict[str, str]:
    if not text.startswith("---\n"):
        return {}
    end = text.find("\n---", 4)
    if end < 0:
        return {}
    out: dict[str, str] = {}
    for line in text[4:end].splitlines():
        if ":" in line and not line.startswith(" "):
            key, _, value = line.partition(":")
            out[key.strip()] = value.strip().strip("\"'")
    return out


def _validate_hook(name: str, text: str) -> None:
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise _fail("The hook is not valid JSON.", field="content") from exc
    if not isinstance(data, dict) or data.get("version") != "v1" or not isinstance(data.get("hooks"), list) or not data["hooks"]:
        raise _fail('A hook file needs "version": "v1" and a non-empty "hooks" list.', field="content")
    for hook in data["hooks"]:
        if not isinstance(hook, dict):
            raise _fail("Every hook must be an object.", field="content")
        if not isinstance(hook.get("name"), str) or not hook["name"].strip():
            raise _fail("Every hook needs a name.", field="content")
        if hook.get("trigger") not in HOOK_TRIGGERS:
            raise _fail(f"Unknown trigger {hook.get('trigger')!r}.", field="content")
        matcher = hook.get("matcher")
        if matcher is not None:
            if not isinstance(matcher, str) or len(matcher) > 200:
                raise _fail("The matcher must be a string of at most 200 characters.", field="content")
            try:
                re.compile(matcher)
            except re.error as exc:
                raise _fail("The matcher is not a valid pattern.", field="content") from exc
        action = hook.get("action")
        if not isinstance(action, dict):
            raise _fail("Every hook needs an action.", field="content")
        if action.get("type") == "command":
            command = action.get("command")
            if not isinstance(command, str) or not HOOK_COMMAND.fullmatch(command):
                raise _fail(
                    "Command hooks may only run a script that ships in .kiro/hooks/, for example "
                    "python3 .kiro/hooks/guard.py. Use an agent prompt action for anything else.",
                    field="content",
                )
        elif action.get("type") == "agent":
            prompt = action.get("prompt")
            if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 2000:
                raise _fail("An agent action needs a prompt of up to 2000 characters.", field="content")
        else:
            raise _fail('An action type must be "command" or "agent".', field="content")
        timeout = hook.get("timeout")
        if timeout is not None and (not isinstance(timeout, int) or isinstance(timeout, bool) or not 0 <= timeout <= 300):
            raise _fail("The timeout must be a whole number of seconds from 0 to 300.", field="content")


def _validate_workflow(name: str, text: str) -> None:
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise _fail("The workflow is not valid JSON.", field="content") from exc
    if not isinstance(data, dict) or data.get("name") != name:
        raise _fail('The workflow "name" must equal the file name.', field="content")
    steps = data.get("steps")
    if not isinstance(steps, list) or not steps:
        raise _fail('A workflow needs a non-empty "steps" list.', field="content")

    count = 0

    def walk(node: Any, depth: int) -> None:
        nonlocal count
        if depth > 8:
            raise _fail("Workflows can nest at most 8 levels deep.", field="content")
        if isinstance(node, dict):
            kind = node.get("type")
            if kind not in {"step", "sequence", "repeat", "parallel", "watch"}:
                raise _fail(f"Unknown node type {kind!r}.", field="content")
            if kind == "step":
                count += 1
                if count > 50:
                    raise _fail("Workflows can have at most 50 steps.", field="content")
                for key in ("id", "agent", "prompt"):
                    if not isinstance(node.get(key), str) or not node[key].strip():
                        raise _fail(f'Every step needs "{key}".', field="content")
            if kind == "watch":
                raise _fail("Watch nodes are not editable here.", field="content")
            for key in ("steps", "branches"):
                if key in node:
                    if not isinstance(node[key], list):
                        raise _fail(f'"{key}" must be a list.', field="content")
                    for child in node[key]:
                        walk(child, depth + 1)
        else:
            raise _fail("Every workflow node must be an object.", field="content")

    for item in steps:
        walk(item, 1)


def validate_asset(kind: str, name: str, content: str) -> None:
    if "\x00" in content:
        raise _fail("Binary content is not allowed.", field="content")
    if len(content.encode("utf-8")) > MAX_BYTES:
        raise _fail(f"Files are limited to {MAX_BYTES // 1024} KB.", status=413, field="content")
    if not content.strip():
        raise _fail("The file is empty.", field="content")
    if kind == "skill":
        meta = _front_matter(content)
        if meta.get("name") != name:
            raise _fail('A skill must start with front matter whose "name" equals the skill name.', field="content")
        if not meta.get("description"):
            raise _fail('A skill needs a "description" in its front matter so Kiro knows when to use it.', field="content")
    elif kind == "hook":
        _validate_hook(name, content)
    elif kind == "workflow":
        _validate_workflow(name, content)


def _write_atomic(target: Path, content: str) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".asset-", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content if content.endswith("\n") else content + "\n")
        os.replace(tmp_name, target)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def save_asset(workspace_root: Path, kind: str, name: str, content: str) -> dict[str, Any]:
    if (kind, name) in PROTECTED:
        raise _fail("This file ships with KiroDesk and cannot be edited here.", code="ASSET_PROTECTED", status=403, field="name")
    target = asset_path(workspace_root, kind, name)
    validate_asset(kind, name, content)
    _write_atomic(target, content)
    root = resolve_kiro_root(workspace_root)
    return {"kind": kind, "name": name, "path": target.relative_to(root).as_posix(), "size_bytes": target.stat().st_size}


def read_asset(workspace_root: Path, kind: str, name: str) -> dict[str, Any]:
    target = asset_path(workspace_root, kind, name)
    if not target.is_file():
        raise _fail("File not found.", code="ASSET_NOT_FOUND", status=404, field="name")
    if target.stat().st_size > MAX_BYTES * 2:
        raise _fail("File is too large to edit here.", status=413)
    return {"kind": kind, "name": name, "content": target.read_text(encoding="utf-8", errors="replace")}


def delete_asset(workspace_root: Path, kind: str, name: str) -> None:
    if (kind, name) in PROTECTED:
        raise _fail("This file ships with KiroDesk and cannot be deleted here.", code="ASSET_PROTECTED", status=403, field="name")
    target = asset_path(workspace_root, kind, name)
    if not target.is_file():
        raise _fail("File not found.", code="ASSET_NOT_FOUND", status=404, field="name")
    target.unlink()
    if kind == "skill":
        try:
            target.parent.rmdir()  # only removes the folder when it is empty
        except OSError:
            pass

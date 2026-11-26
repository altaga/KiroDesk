"""Kiro memory: what Kiro remembers between sessions, read and managed through ACP.

Memory records have a type (`USER_PREFERENCE` or `SEMANTIC`), a scope tag (`Global` or
`workspace:<name>`), a title, a short summary and the content. Access mode for new sessions
(`read_write`, `read_only` or `disabled`) is a Kiro CLI setting, `memory.mode`.
"""

from __future__ import annotations

import asyncio
import re
import shutil
from pathlib import Path
from typing import Any

from app.kiro.acp import AcpError, acp_call
from app.kiro.runner import build_child_env
from app.kiro.types import KiroEngineError

MEMORY_TYPES = ("USER_PREFERENCE", "SEMANTIC")
MEMORY_MODES = ("read_write", "read_only", "disabled")
_MEMORY_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,120}$")
_KEYS = ("id", "memoryId", "title", "summary", "memoryType", "scopes", "createdAt", "updatedAt")


def _compact(memory: dict[str, Any]) -> dict[str, Any]:
    item = {k: memory.get(k) for k in _KEYS if k in memory}
    item["id"] = str(item.get("id") or item.pop("memoryId", "") or "")
    item.pop("memoryId", None)
    return item


async def list_memories(cli_bin: str, root: Path, *, api_key: str | None = None) -> list[dict[str, Any]]:
    result = await acp_call(cli_bin, root, "_kiro/memory/list", {"workspacePaths": [str(root)]}, api_key=api_key)
    memories = result.get("memories")
    return [_compact(m) for m in memories if isinstance(m, dict)] if isinstance(memories, list) else []


async def create_memory(
    cli_bin: str,
    root: Path,
    *,
    memory_type: str,
    scope: str,
    title: str,
    summary: str,
    content: str,
    api_key: str | None = None,
) -> dict[str, Any]:
    if memory_type not in MEMORY_TYPES:
        raise KiroEngineError(code="INVALID_MEMORY", message="Unknown memory type.", status_code=422, field="memory_type")
    tag = "Global" if scope == "global" else f"workspace:{re.sub(r'[^A-Za-z0-9_.-]', '-', root.name)[:60] or 'default'}"
    result = await acp_call(
        cli_bin,
        root,
        "_kiro/memory/create",
        {"memoryType": memory_type, "scopes": [tag], "title": title, "summary": summary, "content": content},
        api_key=api_key,
        with_session=True,
    )
    memory = result.get("memory") if isinstance(result.get("memory"), dict) else result
    return _compact(memory) if isinstance(memory, dict) else {}


async def delete_memory(cli_bin: str, root: Path, memory_id: str, *, api_key: str | None = None) -> None:
    if not _MEMORY_ID.fullmatch(memory_id):
        raise KiroEngineError(code="INVALID_MEMORY", message="Invalid memory id.", status_code=422, field="memory_id")
    last: AcpError | None = None
    for key in ("id", "memoryId"):
        try:
            await acp_call(cli_bin, root, "_kiro/memory/delete", {key: memory_id}, api_key=api_key, with_session=True)
            return
        except AcpError as exc:
            last = exc
    raise last or AcpError("Could not delete the memory.")


async def _settings(cli_bin: str, root: Path, *args: str) -> tuple[int, str]:
    resolved = shutil.which(cli_bin)
    if not resolved:
        raise KiroEngineError(code="KIRO_BINARY_NOT_FOUND", message="kiro-cli was not found.", status_code=503)
    proc = await asyncio.create_subprocess_exec(
        resolved,
        "settings",
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        cwd=str(root),
        env=build_child_env(None),
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=15)
    except asyncio.TimeoutError as exc:
        proc.kill()
        raise AcpError("kiro-cli settings timed out.", status_code=504) from exc
    return proc.returncode or 0, out.decode("utf-8", errors="replace").strip()


def parse_memory_mode(text: str) -> str:
    """`kiro-cli settings memory.mode` prints e.g. `read_only (global)`; anything else means not set."""
    first = text.strip().split()[0].strip('"') if text.strip() else ""
    return first if first in MEMORY_MODES else "disabled"


async def read_memory_mode(cli_bin: str, root: Path) -> str:
    code, text = await _settings(cli_bin, root, "memory.mode")
    return parse_memory_mode(text) if code == 0 else "disabled"


async def write_memory_mode(cli_bin: str, root: Path, mode: str) -> str:
    if mode not in MEMORY_MODES:
        raise KiroEngineError(code="INVALID_MEMORY", message="Unknown memory mode.", status_code=422, field="mode")
    code, _ = await _settings(cli_bin, root, "memory.mode", mode)
    if code != 0:
        raise AcpError("Could not change the memory setting.")
    return mode

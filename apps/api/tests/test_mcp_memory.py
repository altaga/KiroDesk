"""MCP server admin (safe subset) and Kiro memory over ACP."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from app.kiro.mcp_admin import add_remote, list_servers, remove_remote, set_disabled
from app.kiro.memory import create_memory, delete_memory, list_memories, parse_memory_mode, read_memory_mode, write_memory_mode
from app.kiro.types import KiroEngineError


@pytest.fixture()
def ws(tmp_path: Path) -> Path:
    (tmp_path / ".kiro" / "settings").mkdir(parents=True)
    (tmp_path / ".kiro" / "settings" / "mcp.json").write_text(
        json.dumps({"mcpServers": {"board": {"command": "python3", "args": ["/srv/secret/server.py"], "timeout": 15000}}, "other": 1}),
        encoding="utf-8",
    )
    return tmp_path


def test_list_hides_arguments_and_shows_state(ws: Path) -> None:
    (server,) = list_servers(ws)
    assert server == {"name": "board", "kind": "local", "runs": "python3", "disabled": False}
    assert "secret" not in json.dumps(server)


def test_toggle_preserves_everything_else(ws: Path) -> None:
    set_disabled(ws, "board", True)
    data = json.loads((ws / ".kiro" / "settings" / "mcp.json").read_text(encoding="utf-8"))
    assert data["mcpServers"]["board"]["disabled"] is True
    assert data["mcpServers"]["board"]["args"] == ["/srv/secret/server.py"]
    assert data["other"] == 1
    set_disabled(ws, "board", False)
    assert "disabled" not in json.loads((ws / ".kiro" / "settings" / "mcp.json").read_text(encoding="utf-8"))["mcpServers"]["board"]
    with pytest.raises(KiroEngineError):
        set_disabled(ws, "missing", True)


def test_add_and_remove_remote_server(ws: Path) -> None:
    added = add_remote(ws, "docs", "https://mcp.example.com/sse")
    assert added["kind"] == "remote" and added["runs"] == "mcp.example.com"
    with pytest.raises(KiroEngineError):
        add_remote(ws, "docs", "https://mcp.example.com/sse")  # duplicate
    remove_remote(ws, "docs")
    assert [s["name"] for s in list_servers(ws)] == ["board"]


@pytest.mark.parametrize(
    "url",
    [
        "http://mcp.example.com",
        "https://user:pw@mcp.example.com",
        "https://mcp.example.com/x?key=abc",
        "https://localhost/x",
        "https://127.0.0.1/x",
        "https://169.254.169.254/latest",
        "https://10.0.0.5/x",
        "https://printer.local/x",
        "https://intranet/x",
        "ftp://mcp.example.com",
        "javascript:alert(1)",
    ],
)
def test_remote_urls_must_be_public_https_without_secrets(ws: Path, url: str) -> None:
    with pytest.raises(KiroEngineError):
        add_remote(ws, "bad", url)


def test_local_servers_cannot_be_removed_or_added_from_the_interface(ws: Path) -> None:
    with pytest.raises(KiroEngineError):
        remove_remote(ws, "board")
    with pytest.raises(KiroEngineError):
        add_remote(ws, "bad name!", "https://mcp.example.com")


FAKE = r'''
import json, os, sys
store = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mem.json')
mem = json.load(open(store)) if os.path.exists(store) else []
def persist():
    json.dump(mem, open(store, 'w'))
for line in sys.stdin:
    msg = json.loads(line); m = msg.get("method"); p = msg.get("params", {})
    def reply(result=None, error=None):
        out = {"jsonrpc": "2.0", "id": msg["id"]}
        out["error" if error else "result"] = error or result
        sys.stdout.write(json.dumps(out) + "\n"); sys.stdout.flush()
    if m == "initialize": reply({"protocolVersion": 1})
    elif m == "session/new": reply({"sessionId": "sess_x"})
    elif m == "_kiro/memory/list": reply({"memories": mem})
    elif m == "_kiro/memory/create":
        if p.get("sessionId") != "sess_x" or p["scopes"][0] not in ("Global",) and not p["scopes"][0].startswith("workspace:"):
            reply(error={"code": -32603, "message": "bad"})
        else:
            mem.append({"id": "m1", "title": p["title"], "summary": p["summary"], "memoryType": p["memoryType"], "scopes": p["scopes"], "content": p["content"]})
            persist(); reply({"memory": mem[-1]})
    elif m == "_kiro/memory/delete":
        if p.get("memoryId") == "m1":
            mem.clear(); persist(); reply({})
        else:
            reply(error={"code": -32602, "message": "needs memoryId"})
    else: reply(error={"code": -32601, "message": "nope"})
'''


@pytest.fixture()
def fake_cli(tmp_path: Path) -> str:
    script = tmp_path / "fake_mem.py"
    script.write_text(FAKE, encoding="utf-8")
    if sys.platform == "win32":
        wrapper = tmp_path / "fake-kiro.cmd"
        wrapper.write_text(f'@echo off\r\n"{sys.executable}" "{script}"\r\n', encoding="utf-8")
    else:
        wrapper = tmp_path / "fake-kiro"
        wrapper.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}"\n', encoding="utf-8")
        wrapper.chmod(0o755)
    return str(wrapper)


@pytest.mark.asyncio
async def test_memory_create_list_delete_roundtrip(fake_cli: str, tmp_path: Path) -> None:
    assert await list_memories(fake_cli, tmp_path) == []
    created = await create_memory(
        fake_cli, tmp_path, memory_type="USER_PREFERENCE", scope="global", title="Tone", summary="Short answers", content="Keep answers short."
    )
    assert created["id"] == "m1" and created["scopes"] == ["Global"]
    assert [m["title"] for m in await list_memories(fake_cli, tmp_path)] == ["Tone"]
    await delete_memory(fake_cli, tmp_path, "m1")  # first key ("id") is rejected, second ("memoryId") works
    assert await list_memories(fake_cli, tmp_path) == []


@pytest.mark.asyncio
async def test_memory_rejects_bad_input_before_spawning(tmp_path: Path) -> None:
    with pytest.raises(KiroEngineError):
        await create_memory("nope", tmp_path, memory_type="OTHER", scope="global", title="t", summary="s", content="c")
    with pytest.raises(KiroEngineError):
        await delete_memory("nope", tmp_path, "../../x")
    with pytest.raises(KiroEngineError):
        await write_memory_mode("nope", tmp_path, "everything")


@pytest.mark.asyncio
async def test_memory_mode_defaults_to_disabled_when_cli_missing(tmp_path: Path) -> None:
    with pytest.raises(KiroEngineError):
        await read_memory_mode("definitely-not-installed", tmp_path)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("read_only (global)", "read_only"),
        ('"read_write" (workspace)', "read_write"),
        ("disabled (global)", "disabled"),
        ("error: No value associated with memory.mode", "disabled"),
        ("", "disabled"),
        ("everything (global)", "disabled"),
    ],
)
def test_memory_mode_parsing(text: str, expected: str) -> None:
    assert parse_memory_mode(text) == expected


@pytest.mark.parametrize("title", ["Team mascot", "under_score", "dots.dot", "", "a" * 121, "emoji-🐙"])
def test_memory_title_follows_kiros_rule(title: str) -> None:
    from pydantic import ValidationError

    from app.kiro.routes import MemoryBody

    with pytest.raises(ValidationError):
        MemoryBody(memory_type="SEMANTIC", title=title, summary="s", content="c")
    MemoryBody(memory_type="SEMANTIC", title="team-mascot-2", summary="s", content="c")

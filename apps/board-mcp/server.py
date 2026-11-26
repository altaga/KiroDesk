#!/usr/bin/env python3
"""KiroDesk board MCP server: read-only edge-node tools over stdio JSON-RPC.

Exposes host telemetry, allowlisted service status/logs, and spec progress to Kiro
agents so they can reason about the physical node. Standard library only; no tool
mutates state, spawns a shell, or accepts free-form commands.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "kirodesk-board", "version": "0.1.0"}

WORKSPACE_ROOT = Path(
    os.environ.get("KIRODESK_WORKSPACE", str(Path(__file__).resolve().parents[2]))
).resolve()

ALLOWED_UNITS = tuple(
    unit.strip()
    for unit in os.environ.get(
        "KIRODESK_MCP_UNITS", "kirodesk-api,kirodesk-agent,ollama"
    ).split(",")
    if unit.strip()
)
MAX_LOG_LINES = 200
_SPEC_NAME = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _run(argv: list[str], timeout: float = 6.0) -> str:
    """Run a fixed argv without a shell and return trimmed stdout (or a short error)."""
    try:
        proc = subprocess.run(
            argv,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C"},
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return f"unavailable: {exc.__class__.__name__}"
    return (proc.stdout or proc.stderr or "").strip()


def _read_text(path: str) -> str | None:
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None


def tool_edge_metrics(_: dict[str, Any]) -> dict[str, Any]:
    """Host CPU load, memory, disk, uptime, and thermal zones."""
    meminfo: dict[str, int] = {}
    raw_mem = _read_text("/proc/meminfo") or ""
    for line in raw_mem.splitlines():
        key, _, rest = line.partition(":")
        digits = rest.strip().split(" ")[0]
        if digits.isdigit():
            meminfo[key] = int(digits)

    thermals: dict[str, float] = {}
    thermal_root = Path("/sys/class/thermal")
    if thermal_root.is_dir():
        for zone in sorted(thermal_root.glob("thermal_zone*")):
            kind = _read_text(str(zone / "type")) or zone.name
            raw = _read_text(str(zone / "temp"))
            if raw and raw.lstrip("-").isdigit():
                thermals[kind] = round(int(raw) / 1000.0, 1)

    disk = shutil.disk_usage(str(WORKSPACE_ROOT))
    uptime_raw = (_read_text("/proc/uptime") or "0").split(" ")[0]
    load = os.getloadavg() if hasattr(os, "getloadavg") else (0.0, 0.0, 0.0)
    return {
        "hostname": os.uname().nodename if hasattr(os, "uname") else "unknown",
        "arch": os.uname().machine if hasattr(os, "uname") else "unknown",
        "cpu_count": os.cpu_count(),
        "load_avg_1_5_15": [round(v, 2) for v in load],
        "uptime_seconds": int(float(uptime_raw)) if uptime_raw.replace(".", "", 1).isdigit() else None,
        "memory_mb": {
            "total": meminfo.get("MemTotal", 0) // 1024,
            "available": meminfo.get("MemAvailable", 0) // 1024,
        },
        "disk_gb": {
            "total": round(disk.total / 1e9, 1),
            "used": round(disk.used / 1e9, 1),
            "free": round(disk.free / 1e9, 1),
        },
        "thermal_celsius": thermals,
    }


def tool_service_status(args: dict[str, Any]) -> dict[str, Any]:
    """Status of allowlisted systemd units (all of them when `unit` is omitted)."""
    requested = args.get("unit")
    if requested is not None and requested not in ALLOWED_UNITS:
        raise ValueError(f"unit must be one of: {', '.join(ALLOWED_UNITS)}")
    units = [requested] if requested else list(ALLOWED_UNITS)
    result: dict[str, Any] = {}
    for unit in units:
        props = _run(
            ["systemctl", "show", f"{unit}.service", "-p",
             "ActiveState,SubState,MainPID,MemoryCurrent,ActiveEnterTimestamp"]
        )
        result[unit] = dict(
            line.split("=", 1) for line in props.splitlines() if "=" in line
        ) or {"error": props or "no data"}
    return result


def tool_service_logs(args: dict[str, Any]) -> dict[str, Any]:
    """Last N journal lines for one allowlisted unit."""
    unit = args.get("unit")
    if unit not in ALLOWED_UNITS:
        raise ValueError(f"unit must be one of: {', '.join(ALLOWED_UNITS)}")
    lines = args.get("lines", 50)
    if not isinstance(lines, int) or isinstance(lines, bool) or not 1 <= lines <= MAX_LOG_LINES:
        raise ValueError(f"lines must be an integer between 1 and {MAX_LOG_LINES}")
    text = _run(
        ["journalctl", "-u", f"{unit}.service", "-n", str(lines), "--no-pager", "-o", "short"],
        timeout=8.0,
    )
    return {"unit": unit, "lines": lines, "log": text[-12000:]}


def tool_spec_progress(args: dict[str, Any]) -> dict[str, Any]:
    """Checklist progress for every spec (or one spec) under .kiro/specs."""
    specs_dir = WORKSPACE_ROOT / ".kiro" / "specs"
    requested = args.get("spec")
    if requested is not None and not _SPEC_NAME.match(str(requested)):
        raise ValueError("spec must match [A-Za-z0-9_-]{1,64}")
    report: dict[str, Any] = {}
    if not specs_dir.is_dir():
        return {"specs": report}
    for spec in sorted(p for p in specs_dir.iterdir() if p.is_dir()):
        if requested and spec.name != requested:
            continue
        tasks = spec / "tasks.md"
        text = tasks.read_text(encoding="utf-8", errors="replace") if tasks.is_file() else ""
        done = len(re.findall(r"^\s*[-*] \[[xX]\]", text, flags=re.M))
        todo = len(re.findall(r"^\s*[-*] \[ \]", text, flags=re.M))
        report[spec.name] = {
            "files": sorted(f.name for f in spec.glob("*.md")),
            "tasks_done": done,
            "tasks_open": todo,
        }
    return {"specs": report}


def tool_kiro_workspace(_: dict[str, Any]) -> dict[str, Any]:
    """Names of steering docs, specs, hooks, and agents present in .kiro/."""
    kiro = WORKSPACE_ROOT / ".kiro"

    def names(sub: str, pattern: str) -> list[str]:
        folder = kiro / sub
        return sorted(p.name for p in folder.glob(pattern)) if folder.is_dir() else []

    specs_dir = kiro / "specs"
    return {
        "steering": names("steering", "*.md"),
        "specs": sorted(p.name for p in specs_dir.iterdir() if p.is_dir()) if specs_dir.is_dir() else [],
        "hooks": names("hooks", "*.json"),
        "agents": names("agents", "*.json"),
    }


_EMPTY_SCHEMA = {"type": "object", "properties": {}, "additionalProperties": False}
_UNIT_ENUM = {"type": "string", "enum": list(ALLOWED_UNITS)}

TOOLS: dict[str, tuple[str, dict[str, Any], Callable[[dict[str, Any]], dict[str, Any]]]] = {
    "edge_metrics": (
        "Live edge-node telemetry: CPU load, memory, disk, uptime, thermal zones.",
        _EMPTY_SCHEMA,
        tool_edge_metrics,
    ),
    "service_status": (
        "systemd state of the KiroDesk services (api, agent, ollama).",
        {
            "type": "object",
            "properties": {"unit": _UNIT_ENUM},
            "additionalProperties": False,
        },
        tool_service_status,
    ),
    "service_logs": (
        "Recent journal lines for one KiroDesk service.",
        {
            "type": "object",
            "properties": {
                "unit": _UNIT_ENUM,
                "lines": {"type": "integer", "minimum": 1, "maximum": MAX_LOG_LINES},
            },
            "required": ["unit"],
            "additionalProperties": False,
        },
        tool_service_logs,
    ),
    "spec_progress": (
        "Task checklist progress for the specs under .kiro/specs.",
        {
            "type": "object",
            "properties": {"spec": {"type": "string", "pattern": "^[A-Za-z0-9_-]{1,64}$"}},
            "additionalProperties": False,
        },
        tool_spec_progress,
    ),
    "kiro_workspace": (
        "Inventory of .kiro steering docs, specs, hooks, and agents on this node.",
        _EMPTY_SCHEMA,
        tool_kiro_workspace,
    ),
}


def _reply(msg_id: Any, result: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": msg_id, "result": result}) + "\n")
    sys.stdout.flush()


def _error(msg_id: Any, code: int, message: str) -> None:
    sys.stdout.write(
        json.dumps({"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}}) + "\n"
    )
    sys.stdout.flush()


def handle(message: dict[str, Any]) -> None:
    method = message.get("method")
    msg_id = message.get("id")
    params = message.get("params") if isinstance(message.get("params"), dict) else {}

    if msg_id is None:  # notification: no response
        return

    if method == "initialize":
        client_version = params.get("protocolVersion")
        _reply(
            msg_id,
            {
                "protocolVersion": client_version if isinstance(client_version, str) else PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": SERVER_INFO,
            },
        )
    elif method == "ping":
        _reply(msg_id, {})
    elif method == "tools/list":
        _reply(
            msg_id,
            {
                "tools": [
                    {"name": name, "description": desc, "inputSchema": schema}
                    for name, (desc, schema, _) in TOOLS.items()
                ]
            },
        )
    elif method == "tools/call":
        name = params.get("name")
        entry = TOOLS.get(name) if isinstance(name, str) else None
        if entry is None:
            _error(msg_id, -32602, "Unknown tool")
            return
        arguments = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        try:
            payload = entry[2](arguments)
            _reply(msg_id, {"content": [{"type": "text", "text": json.dumps(payload, indent=2)}], "isError": False})
        except ValueError as exc:
            _reply(msg_id, {"content": [{"type": "text", "text": str(exc)}], "isError": True})
    else:
        _error(msg_id, -32601, "Method not found")


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(message, dict):
            handle(message)


if __name__ == "__main__":
    main()

"""Real host machine metrics collected using the Python standard library."""

from __future__ import annotations

import os
import platform
import re
import shutil
import socket
import subprocess
import sys
from pathlib import Path
from typing import Any

_UNIT_NAME_RE = re.compile(r"^[A-Za-z0-9_.@-]{1,64}$")
_DEFAULT_SERVICE_UNITS = ("kirodesk-api", "kirodesk-agent", "ollama")


def _read_memory(meminfo_path: Path = Path("/proc/meminfo")) -> dict[str, float] | None:
    """Parse Linux /proc/meminfo into total, used, free GB and utilization percentage."""
    try:
        raw = meminfo_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None

    fields_kb: dict[str, int] = {}
    for line in raw.splitlines():
        if ":" not in line:
            continue
        key, rest = line.split(":", 1)
        parts = rest.strip().split()
        if not parts:
            continue
        try:
            fields_kb[key] = int(parts[0])
        except ValueError:
            continue

    total_kb = fields_kb.get("MemTotal", 0)
    if total_kb <= 0:
        return None

    avail_kb = fields_kb.get("MemAvailable")
    if avail_kb is None:
        if "MemFree" not in fields_kb:
            return None
        avail_kb = fields_kb["MemFree"] + fields_kb.get("Buffers", 0) + fields_kb.get("Cached", 0)

    avail_kb = max(0, min(avail_kb, total_kb))
    used_kb = total_kb - avail_kb
    kb_per_gb = 1024.0 * 1024.0

    return {
        "total_gb": round(total_kb / kb_per_gb, 2),
        "used_gb": round(used_kb / kb_per_gb, 2),
        "free_gb": round(avail_kb / kb_per_gb, 2),
        "used_pct": round((used_kb / total_kb) * 100.0, 1),
    }


def _read_load_avg() -> list[float] | None:
    """Return 1m, 5m, 15m OS load averages when supported by the host."""
    if not hasattr(os, "getloadavg"):
        return None
    try:
        return [round(v, 2) for v in os.getloadavg()]
    except OSError:
        return None


def _read_uptime_seconds(uptime_path: Path = Path("/proc/uptime")) -> int | None:
    """Return host uptime in whole seconds from /proc/uptime when available."""
    try:
        raw = uptime_path.read_text(encoding="utf-8", errors="replace").strip()
        first = raw.split()[0]
        secs = float(first)
        return int(secs) if secs >= 0 else None
    except (OSError, IndexError, ValueError):
        return None


def _read_temp_c(thermal_root: Path = Path("/sys/class/thermal")) -> float | None:
    """Return peak plausible Celsius reading across Linux thermal_zone sensors."""
    if not thermal_root.exists():
        return None

    readings: list[float] = []
    for zone_file in thermal_root.glob("thermal_zone*/temp"):
        try:
            raw = float(zone_file.read_text(encoding="utf-8", errors="replace").strip())
        except (OSError, ValueError):
            continue
        celsius = raw / 1000.0 if raw > 1000.0 else raw
        if 0.0 < celsius < 130.0:
            readings.append(celsius)

    return round(max(readings), 1) if readings else None


def parse_systemctl_show_output(raw: str) -> list[dict[str, Any]]:
    """Parse blank-line-separated `systemctl show` property blocks into service records."""
    services: list[dict[str, Any]] = []
    blocks = raw.replace("\r\n", "\n").strip().split("\n\n")
    for block in blocks:
        if not block.strip():
            continue
        props: dict[str, str] = {}
        for line in block.splitlines():
            key, sep, val = line.partition("=")
            if sep:
                props[key.strip()] = val.strip()

        unit_id = props.get("Id", "")
        if not unit_id:
            continue
        name = unit_id[:-8] if unit_id.endswith(".service") else unit_id
        active_state = props.get("ActiveState") or "unknown"
        sub_state = props.get("SubState") or "unknown"

        memory_mb: float | None = None
        mem_raw = props.get("MemoryCurrent", "")
        if mem_raw.isdigit():
            mem_bytes = int(mem_raw)
            if 0 < mem_bytes < (1 << 62):
                memory_mb = round(mem_bytes / (1024.0 * 1024.0), 1)

        services.append(
            {
                "name": name,
                "active_state": active_state,
                "sub_state": sub_state,
                "memory_mb": memory_mb,
            }
        )
    return services


def _read_services(units: tuple[str, ...] | None = None) -> list[dict[str, Any]] | None:
    """Inspect allowlisted systemd unit states without spawning a shell."""
    raw_units = units
    if raw_units is None:
        env_units = os.environ.get("KIRODESK_MCP_UNITS", "")
        parsed_env = tuple(u.strip() for u in env_units.split(",") if u.strip())
        raw_units = parsed_env or _DEFAULT_SERVICE_UNITS

    unit_list: list[str] = []
    seen: set[str] = set()
    for unit in raw_units:
        clean = unit.strip()
        if clean.endswith(".service"):
            clean = clean[:-8]
        if clean and _UNIT_NAME_RE.match(clean) and clean not in seen:
            seen.add(clean)
            unit_list.append(clean)

    if not unit_list or shutil.which("systemctl") is None:
        return None

    argv = [
        "systemctl",
        "show",
        *(f"{unit}.service" for unit in unit_list),
        "-p",
        "Id,ActiveState,SubState,MemoryCurrent",
        "--no-pager",
    ]
    try:
        proc = subprocess.run(
            argv,
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
            env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C"},
        )
    except (OSError, subprocess.SubprocessError):
        return None

    parsed = parse_systemctl_show_output(proc.stdout or "")
    return parsed or None


def get_node_metrics(workspace_root: Path, *, node_name: str | None = None) -> dict[str, Any]:
    """Return host OS, architecture, CPU, Python, memory, load, uptime, thermals, disk, and services."""
    target = workspace_root.resolve()
    disk_target = target if target.exists() else Path.cwd()
    usage = shutil.disk_usage(disk_target)
    gb = 1024**3
    resolved_name = node_name.strip() if isinstance(node_name, str) and node_name.strip() else socket.gethostname()
    disk_used_pct = round((usage.used / usage.total) * 100.0, 1) if usage.total > 0 else 0.0

    return {
        "hostname": resolved_name,
        "os": platform.system(),
        "os_release": platform.release(),
        "architecture": platform.machine(),
        "cpu_count": os.cpu_count() or 1,
        "python_version": sys.version.split()[0],
        "disk": {
            "total_gb": round(usage.total / gb, 2),
            "used_gb": round(usage.used / gb, 2),
            "free_gb": round(usage.free / gb, 2),
            "used_pct": disk_used_pct,
        },
        "memory": _read_memory(),
        "load_avg": _read_load_avg(),
        "uptime_seconds": _read_uptime_seconds(),
        "temp_c": _read_temp_c(),
        "services": _read_services(),
    }

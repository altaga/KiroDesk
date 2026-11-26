#!/usr/bin/env python3
"""KiroDesk PostToolUse audit trail.

Appends one JSON line per tool call to `.kiro/audit/tools.jsonl` (git-ignored).
It records the tool name, a timestamp and a short, secret-masked summary. It
never writes file contents or full command output.
"""

from __future__ import annotations

import json
import re
import sys
import time
from pathlib import Path
from typing import Any

SECRET_PATTERNS = [
    re.compile(r"(?i)(api[_-]?key|token|secret|password|authorization)\s*[=:]\s*\S+"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._-]{16,}"),
]


def mask(text: str) -> str:
    for pattern in SECRET_PATTERNS:
        text = pattern.sub("[masked]", text)
    return text[:200]


def first(node: Any, keys: set[str]) -> str:
    if isinstance(node, dict):
        for k, v in node.items():
            if str(k).lower() in keys and isinstance(v, str):
                return v
        for v in node.values():
            found = first(v, keys)
            if found:
                return found
    elif isinstance(node, list):
        for item in node:
            found = first(item, keys)
            if found:
                return found
    return ""


def main() -> int:
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError:
        payload = {}

    record = {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "tool": first(payload, {"tool_name", "toolname", "tool", "name"}) or "unknown",
        "summary": mask(first(payload, {"command", "path", "file_path", "target", "query", "url"})),
    }
    out = Path(".kiro/audit")
    out.mkdir(parents=True, exist_ok=True)
    with (out / "tools.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""KiroDesk file-save secret scan.

Runs after the agent saves a file. It scans the changed files reported on STDIN
(or, when none are given, the files git reports as modified) for credentials.
Findings go to stderr, which Kiro hands back to the agent so it fixes them.
Exit code 1 reports a problem; 0 means clean.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

PATTERNS = [
    (re.compile(r"-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----"), "private key"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "AWS access key id"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"), "GitHub token"),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b"), "Slack token"),
    (re.compile(r"""(?i)\b(api[_-]?key|secret|passwd|password|token)\b\s*[:=]\s*["'][A-Za-z0-9/+_=-]{20,}["']"""), "hard-coded credential"),
]
SKIP_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".ico", ".woff", ".woff2", ".lock", ".svg"}
SKIP_PARTS = {"node_modules", ".next", ".venv", "__pycache__", ".git"}


def paths_from_stdin() -> list[str]:
    raw = sys.stdin.read() if not sys.stdin.isatty() else ""
    found: list[str] = []
    try:
        payload = json.loads(raw) if raw.strip() else None
    except json.JSONDecodeError:
        payload = None

    def walk(node: object, key: str = "") -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                walk(v, str(k).lower())
        elif isinstance(node, list):
            for item in node:
                walk(item, key)
        elif isinstance(node, str) and key in {"path", "file", "file_path", "filepath", "filename"}:
            found.append(node)

    walk(payload)
    return found


def git_modified() -> list[str]:
    try:
        out = subprocess.run(
            ["git", "status", "--porcelain"], capture_output=True, text=True, timeout=10, check=False
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [line[3:].strip() for line in out.splitlines() if len(line) > 3]


def main() -> int:
    candidates = paths_from_stdin() or git_modified()
    problems: list[str] = []
    for name in candidates[:60]:
        path = Path(name)
        if path.suffix.lower() in SKIP_SUFFIXES or SKIP_PARTS & set(path.parts) or not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")[:400_000]
        except OSError:
            continue
        for pattern, label in PATTERNS:
            if pattern.search(text):
                problems.append(f"{name}: looks like a {label}")
    if problems:
        print("Possible secrets found. Remove them and read the value from the environment instead:", file=sys.stderr)
        print("\n".join(problems), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

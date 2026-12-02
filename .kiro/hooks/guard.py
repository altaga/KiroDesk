#!/usr/bin/env python3
"""KiroDesk PreToolUse guard.

Kiro runs this before every shell or write tool call and passes the session
context as JSON on STDIN. Exit code 2 blocks the call and returns stderr to the
model; any other exit code lets it through. The script fails closed on a
dangerous match and fails open only when the payload carries nothing to judge
(the permission rules still apply in that case).

The patterns here are a second line of defence behind `permissions.rules`, not
a replacement for them.
"""

from __future__ import annotations

import json
import re
import sys
from typing import Any, Iterator

DENIED_COMMANDS = [
    (r"\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\b", "recursive force delete"),
    # Same rule as apps/api/app/chat/guardrails.py (bulk_delete): whole folders are never deleted from a run.
    (r"\brm\b[^;&|]*\s(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(\s|$)", "recursive delete"),
    (r"--no-preserve-root", "recursive delete"),
    (r"\bfind\b[^;&|]*\s-delete\b", "recursive delete"),
    (r"\bfind\b[^;&|]*-exec\s+rm\b", "recursive delete"),
    (r"\bgit\s+clean\b[^;&|]*\s-[a-zA-Z]*d", "recursive delete"),
    (r"\b(shutil\.rmtree|rimraf|Remove-Item\b[^;&|]*-Recurse)", "recursive delete"),
    (r"(^|[;&|\s])(su|doas|pkexec)(\s|$)", "privilege escalation"),
    (r"\bsudo\b", "privilege escalation"),
    (r"\b(mkfs|fdisk|parted|wipefs)\b", "disk partitioning or formatting"),
    (r"\bdd\s+[^|;]*\bof=/dev/", "raw write to a block device"),
    (r">\s*/dev/(sd|nvme|mmcblk)", "raw write to a block device"),
    (r"\b(shutdown|reboot|poweroff|halt)\b", "power control"),
    (r"\bsystemctl\s+(stop|disable|mask)\s+(kirodesk|ssh|sshd|networking|NetworkManager)", "stopping a core service"),
    (r"\bcurl\b[^|;]*\|\s*(sudo\s+)?(ba)?sh\b", "piping a download into a shell"),
    (r"\bwget\b[^|;]*\|\s*(sudo\s+)?(ba)?sh\b", "piping a download into a shell"),
    (r"\bchmod\s+(-R\s+)?[0-7]*7[0-7]{0,2}\s+/", "world-writable permissions on a system path"),
    (r"169\.254\.169\.254", "cloud metadata endpoint"),
    (r"\bgit\s+push\b[^;|&]*(--force|-f)\b", "force push"),
    (r"\bgit\s+push\b[^;|&]*\b(main|master)\b", "push to a protected branch"),
    (r"(cat|less|more|head|tail|cp|scp|base64)\s+[^;|&]*(\.env\b|id_rsa|id_ed25519|\.pem\b|credentials|\.aws/|\.ssh/)", "reading a secret file"),
    (r"\b(env|printenv)\b\s*($|[|;&>])", "dumping the environment"),
]

DENIED_WRITE_PATHS = [
    r"(^|/)\.env($|\.)",
    r"(^|/)\.ssh/",
    r"(^|/)\.aws/",
    r"\.(pem|key|p12|pfx)$",
    r"(^|/)id_(rsa|ed25519)",
    r"(^|/)\.kiro/hooks/",
    r"(^|/)\.kiro/settings/",
    r"(^|/)secrets?\.(env|json|ya?ml)$",
]

COMMAND_KEYS = {"command", "cmd", "script", "shell_command", "commandline"}
PATH_KEYS = {"path", "file", "file_path", "filepath", "filename", "target", "paths"}


def walk(node: Any, key: str = "") -> Iterator[tuple[str, str]]:
    """Yield (key, string value) for every string in the payload, however it is nested."""
    if isinstance(node, dict):
        for k, v in node.items():
            yield from walk(v, str(k).lower())
    elif isinstance(node, list):
        for item in node:
            yield from walk(item, key)
    elif isinstance(node, str):
        yield key, node


def main() -> int:
    raw = sys.stdin.read()
    if not raw.strip():
        return 0  # nothing to judge; the permission rules still apply
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        # A payload we cannot read could hide a dangerous call: fail closed.
        print("KiroDesk guard could not read this tool call, so it was blocked.", file=sys.stderr)
        return 2

    for key, value in walk(payload):
        if key in COMMAND_KEYS:
            for pattern, reason in DENIED_COMMANDS:
                if re.search(pattern, value, re.IGNORECASE):
                    print(f"KiroDesk guard blocked this command: {reason}. Propose a safer alternative.", file=sys.stderr)
                    return 2
        if key in PATH_KEYS:
            normalised = value.replace("\\", "/")
            for pattern in DENIED_WRITE_PATHS:
                if re.search(pattern, normalised, re.IGNORECASE):
                    print(
                        "KiroDesk guard blocked a write to a protected path (secrets, SSH or AWS config, hooks, Kiro settings).",
                        file=sys.stderr,
                    )
                    return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())

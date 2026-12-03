"""Minimal Agent Client Protocol client for read-only Kiro queries.

`kiro-cli acp` speaks JSON-RPC 2.0 over stdio. KiroDesk uses it where Kiro exposes
structured data that headless chat cannot return, today the workflow run history
(`_kiro/workflow/list` and `_kiro/workflow/inspect`).

Every call spawns a short-lived process, initialises it, asks one question and
terminates it, so there is no long-lived state to leak between users. The child
environment is sanitised the same way as for chat runs.
"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
from pathlib import Path
from typing import Any

from app.kiro.runner import build_child_env
from app.kiro.types import KiroEngineError

_WORKFLOW_ID = re.compile(r"^wf_[a-f0-9]{8,32}$")
_MAX_LINE = 4 * 1024 * 1024


class AcpError(KiroEngineError):
    """Raised when the ACP child fails, times out or answers with a JSON-RPC error."""

    def __init__(self, message: str, *, status_code: int = 502) -> None:
        super().__init__(code="KIRO_ACP_FAILED", message=message, status_code=status_code, retryable=True)


async def acp_call(
    cli_bin: str,
    root: Path,
    method: str,
    params: dict[str, Any],
    *,
    api_key: str | None = None,
    timeout: float = 25.0,
    with_session: bool = False,
) -> dict[str, Any]:
    """Run one JSON-RPC request against a fresh `kiro-cli acp` process and return its result.

    With `with_session` a throw-away session is opened first and its id is added to the params,
    for methods that act on a session (memory writes, for example).
    """
    resolved = shutil.which(cli_bin) or cli_bin
    try:
        proc = await asyncio.create_subprocess_exec(
            resolved,
            "acp",
            "--agent-engine",
            "v3",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            cwd=str(root),
            env=build_child_env(api_key),
            limit=_MAX_LINE,
        )
    except OSError as exc:
        raise AcpError("kiro-cli could not be started.") from exc

    assert proc.stdin is not None and proc.stdout is not None

    async def request(request_id: int, name: str, body: dict[str, Any]) -> dict[str, Any]:
        proc.stdin.write((json.dumps({"jsonrpc": "2.0", "id": request_id, "method": name, "params": body}) + "\n").encode())
        await proc.stdin.drain()
        while True:
            raw = await proc.stdout.readline()
            if not raw:
                raise AcpError("kiro-cli closed the ACP stream unexpectedly.")
            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if message.get("id") != request_id:
                continue  # notifications and other replies
            if "error" in message:
                error = message["error"] if isinstance(message["error"], dict) else {}
                data = error.get("data") if isinstance(error.get("data"), dict) else {}
                details = " ".join(str(data.get("details") or "").split())[:200]
                raise AcpError(f"kiro-cli rejected the request: {details}" if details else "kiro-cli rejected the request. If this board is not signed in to Kiro, sign in and retry.", status_code=502)
            result = message.get("result")
            return result if isinstance(result, dict) else {}

    async def exchange() -> dict[str, Any]:
        await request(1, "initialize", {"protocolVersion": 1, "clientCapabilities": {}})
        body = dict(params)
        if with_session:
            opened = await request(2, "session/new", {"cwd": str(root), "mcpServers": []})
            session_id = opened.get("sessionId")
            if not isinstance(session_id, str):
                raise AcpError("kiro-cli did not open a session.")
            body["sessionId"] = session_id
        return await request(3, method, body)

    try:
        return await asyncio.wait_for(exchange(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        raise AcpError("kiro-cli did not answer in time.", status_code=504) from exc
    finally:
        if not proc.stdin.is_closing():
            proc.stdin.close()
        if proc.returncode is None:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=3)
            except asyncio.TimeoutError:
                proc.kill()


def _compact_run(run: dict[str, Any]) -> dict[str, Any]:
    keys = ("workflowId", "workflowName", "name", "status", "createdAt", "startedAt", "endedAt")
    return {k: run.get(k) for k in keys if k in run}


async def list_workflow_runs(cli_bin: str, root: Path, *, api_key: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
    """Recent workflow runs for a workspace, newest first."""
    result = await acp_call(cli_bin, root, "_kiro/workflow/list", {"workspacePaths": [str(root)]}, api_key=api_key)
    runs = [_compact_run(r) for r in result.get("runs", []) if isinstance(r, dict)]
    runs.sort(key=lambda r: str(r.get("createdAt") or ""), reverse=True)
    return runs[:limit]


async def inspect_workflow_run(cli_bin: str, root: Path, workflow_id: str, *, api_key: str | None = None) -> dict[str, Any]:
    """Status, inputs and captured step outputs of one run."""
    if not _WORKFLOW_ID.fullmatch(workflow_id):
        raise KiroEngineError(code="INVALID_WORKFLOW_ID", message="Invalid workflow run id.", status_code=422, field="workflow_id")
    result = await acp_call(
        cli_bin,
        root,
        "_kiro/workflow/inspect",
        {"workspacePaths": [str(root)], "workflowId": workflow_id},
        api_key=api_key,
    )
    state = result.get("state") if isinstance(result.get("state"), dict) else {}
    outputs = state.get("capturedOutputs") if isinstance(state.get("capturedOutputs"), dict) else {}
    return {
        "workflow_id": workflow_id,
        "workflow_name": state.get("workflowName"),
        "status": state.get("status"),
        "inputs": state.get("inputs") or {},
        "steps": {str(k): str(v)[:6000] for k, v in outputs.items()},
    }

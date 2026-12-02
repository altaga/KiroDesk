"""Async execution orchestrator for local Ollama and headless kiro-cli."""

from __future__ import annotations

import asyncio
import re
import contextlib
import os
import shutil
import subprocess
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx

from app.config import Settings
from app.edge.monitor import get_node_metrics
from app.chat.guardrails import RiskLevel, evaluate_action
from app.kiro.grants import ApprovalGrantStore
from app.kiro.security_hooks import ensure_security_hooks
from app.kiro.guard import SessionRunGuard, is_test_environment
from app.kiro.projects import resolve_project_root
from app.kiro.agent_admin import ensure_generated_agent
from app.kiro.agents import require_known_agent, validate_approval_tokens
from app.kiro.normalizer import StreamNormalizer
from app.kiro.specs_fs import list_kiro_workspace
from app.kiro.types import (
    EngineMode,
    KiroEngineError,
    KiroEventType,
    KiroProgressEvent,
    KiroRunRequest,
    KiroStage,
)

WORKFLOW_TRUST_TOOLS = (
    "read_file",
    "grep_search",
    "file_search",
    "list_directory",
    "invoke_sub_agent",
    "disclose_context",
)
WORKFLOW_MIN_TIMEOUT_SECONDS = 420
STREAM_LINE_LIMIT_BYTES = 8 * 1024 * 1024

_FORBIDDEN_TRUST_TOOLS = frozenset({"*", "all", "trust-all-tools"})
_ALLOWED_ENV_KEYS = (
    "PATH",
    "HOME",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "USERPROFILE",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "LANG",
    "LC_ALL",
    "TERM",
)


def build_kiro_argv(
    cli_bin: str,
    prompt: str,
    trust_tools: list[str] | None,
    agent: str | None = None,
    *,
    trust_workspace: bool = True,
    engine: str | None = None,
    mode: str | None = None,
    model: str | None = None,
    effort: str | None = None,
    resume_id: str | None = None,
    sandbox: bool = False,
    require_mcp_startup: bool = False,
) -> list[str]:
    """Build non-interactive kiro-cli 3.5+ arguments without shell interpolation.

    `trust_tools=None` omits the flag so the selected agent's own allow-list governs.
    The prompt follows `--` so it can never be parsed as an option.
    """
    cleaned_tools = [tool.strip() for tool in (trust_tools or []) if tool.strip()]
    for tool in cleaned_tools:
        if tool.lower() in _FORBIDDEN_TRUST_TOOLS or "*" in tool or "?" in tool:
            raise KiroEngineError(
                code="KIRO_UNSAFE_TOOL_POLICY",
                message=f"Forbidden trust-tool token {tool!r}; unattended --trust-all-tools is prohibited.",
                status_code=400,
                field="trust_tools",
            )
    if mode and engine != "v3":
        raise KiroEngineError(
            code="KIRO_INVALID_ENGINE_MODE",
            message="Spec mode requires the v3 engine.",
            status_code=400,
            field="mode",
        )

    argv = [
        cli_bin,
        "chat",
        "--no-interactive",
        "--output-format",
        "stream-json",
    ]
    if engine:
        argv.extend(["--agent-engine", engine])
    if mode:
        argv.extend(["--mode", mode])
    if model:
        argv.extend(["--model", model])
    if effort:
        argv.extend(["--effort", effort])
    if resume_id:
        argv.extend(["--resume-id", resume_id])
    if sandbox:
        argv.append("--sandbox")
    if require_mcp_startup:
        argv.append("--require-mcp-startup")
    if trust_workspace:
        argv.append("--trust-workspace")
    if trust_tools is not None:
        if cleaned_tools:
            argv.extend(["--trust-tools", ",".join(cleaned_tools)])
        else:
            argv.append("--trust-tools=")
    if agent:
        argv.extend(["--agent", agent])
    argv.extend(["--", prompt])
    return argv


NO_SHELL_HINT = (
    "(The shell is switched off on this board: do not run any command. "
    "Read, list and search files with your read, glob and grep tools only.)"
)


def build_child_env(api_key: str | None = None) -> dict[str, str]:
    """Create a minimal sanitized subprocess environment stripping unrelated secrets."""
    env = {key: os.environ[key] for key in _ALLOWED_ENV_KEYS if key in os.environ}
    if api_key and api_key.strip():
        env["KIRO_API_KEY"] = api_key.strip()
    return env


def _has_cli_session(resolved_bin: str) -> bool:
    """Return True if kiro-cli reports an authenticated local session via whoami."""
    try:
        proc = subprocess.run(
            [resolved_bin, "whoami"],
            env=build_child_env(None),
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        return proc.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


_BOARD_HEALTH_CATEGORIES = (
    re.compile(r"\b(?:temp|temperature|thermals?)\b", re.IGNORECASE),
    re.compile(r"\b(?:mem|memory|ram)\b", re.IGNORECASE),
    re.compile(r"\b(?:disk|storage)\b", re.IGNORECASE),
    re.compile(r"\b(?:service|services|systemd|daemons?)\b", re.IGNORECASE),
    re.compile(r"\b(?:cpu|cpus|load)\b", re.IGNORECASE),
    re.compile(r"\buptime\b", re.IGNORECASE),
)
_BOARD_HEALTH_PHRASE = re.compile(r"\b(?:board|node|system)\s+health\b", re.IGNORECASE)


def _format_uptime(seconds: int) -> str:
    days, rem = divmod(max(0, int(seconds)), 86400)
    hours, rem = divmod(rem, 3600)
    mins = rem // 60
    if days > 0:
        return f"{days}d {hours}h {mins}m"
    if hours > 0:
        return f"{hours}h {mins}m"
    return f"{mins}m"


def _format_memory_mb(mb: float) -> str:
    return f"{mb / 1024.0:.2f} GB" if mb >= 1024.0 else f"{mb:.1f} MB"


def _is_board_health_query(prompt: str) -> bool:
    if _BOARD_HEALTH_PHRASE.search(prompt):
        return True
    matched = sum(1 for pat in _BOARD_HEALTH_CATEGORIES if pat.search(prompt))
    return matched >= 2


def _format_board_health_report(metrics: dict[str, Any], prompt: str) -> str:
    disk = metrics["disk"]
    memory = metrics.get("memory")
    temp_c = metrics.get("temp_c")
    load_avg = metrics.get("load_avg")
    uptime_seconds = metrics.get("uptime_seconds")
    services = metrics.get("services")

    temp_status = None
    if temp_c is not None:
        temp_status = "High" if temp_c >= 80 else "Elevated" if temp_c >= 70 else "Normal"

    load_detail = (
        f"load {load_avg[0]:.2f} / {load_avg[1]:.2f} / {load_avg[2]:.2f}"
        if isinstance(load_avg, list) and len(load_avg) >= 3
        else (f"load {load_avg[0]}" if isinstance(load_avg, list) and load_avg else f"Python {metrics['python_version']}")
    )

    if re.search(r"\bbullets?\b", prompt, re.IGNORECASE):
        compute_parts = [f"**{metrics['hostname']}**: {metrics['cpu_count']} CPUs ({load_detail})"]
        if temp_c is not None:
            compute_parts.append(f"{temp_c}°C ({temp_status})")
        if uptime_seconds is not None:
            compute_parts.append(f"up {_format_uptime(uptime_seconds)}")
        bullet_1 = "- " + ", ".join(compute_parts) + "."

        mem_text = (
            f"RAM {memory['used_gb']}/{memory['total_gb']} GB ({memory['used_pct']}% used)"
            if isinstance(memory, dict)
            else "RAM telemetry unavailable on this host"
        )
        disk_text = (
            f"Disk {disk['free_gb']} GB free of {disk['total_gb']} GB total ({disk.get('used_pct', 0)}% used)"
        )
        bullet_2 = f"- {mem_text}; {disk_text}."

        if isinstance(services, list) and services:
            svc_parts = []
            for svc in services:
                mem_part = f", {_format_memory_mb(svc['memory_mb'])}" if svc.get("memory_mb") is not None else ""
                svc_parts.append(f"`{svc['name']}` {svc['active_state']} ({svc['sub_state']}{mem_part})")
            bullet_3 = "- Services: " + "; ".join(svc_parts) + "."
        else:
            bullet_3 = "- Service telemetry is unavailable on this host."
        return "\n".join([bullet_1, bullet_2, bullet_3])

    host_rows = [
        f"| Node | `{metrics['hostname']}` | {metrics['os']} ({metrics['architecture']}) |",
        f"| CPU & load | {metrics['cpu_count']} cores | {load_detail} |",
        (
            f"| Memory | {memory['used_gb']} / {memory['total_gb']} GB | {memory['used_pct']}% used |"
            if isinstance(memory, dict)
            else "| Memory | Unavailable | Non-Linux host |"
        ),
        f"| Disk | {disk['free_gb']} GB free | {disk['used_gb']} / {disk['total_gb']} GB used ({disk.get('used_pct', 0)}%) |",
    ]
    if temp_c is not None:
        host_rows.append(f"| Temperature | {temp_c}°C | {temp_status} |")
    if uptime_seconds is not None:
        host_rows.append(f"| Uptime | {_format_uptime(uptime_seconds)} | Python {metrics['python_version']} |")

    sections = [
        "### Host telemetry",
        "",
        "| Metric | Value | Detail |",
        "| :--- | :--- | :--- |",
        *host_rows,
        "",
        "### Services",
        "",
    ]
    if isinstance(services, list) and services:
        sections.extend(
            [
                "| Service | State | Memory |",
                "| :--- | :--- | :--- |",
                *[
                    f"| `{svc['name']}` | {svc['active_state']} ({svc['sub_state']}) | "
                    f"{_format_memory_mb(svc['memory_mb']) if svc.get('memory_mb') is not None else '–'} |"
                    for svc in services
                ],
            ]
        )
    else:
        sections.append("Service telemetry is unavailable on this host.")

    return "\n".join(sections)


class KiroRunner:
    """Dispatches KiroDesk turns to local Ollama or headless kiro-cli."""

    def __init__(
        self,
        settings: Settings,
        guard: SessionRunGuard,
        grants: ApprovalGrantStore | None = None,
    ) -> None:
        self._settings = settings
        self._guard = guard
        self._grants = grants if grants is not None else ApprovalGrantStore()

    def resolve_mode(self, request: KiroRunRequest) -> EngineMode:
        """Effective engine mode: the board's mode is the ceiling, a client may only step down to local."""
        board_mode = self._settings.kiro_engine_mode
        if not self._settings.local_inference_enabled:
            if board_mode != EngineMode.KIRO_CLI or request.mode_override == EngineMode.LOCAL:
                raise KiroEngineError(
                    code="LOCAL_INFERENCE_DISABLED",
                    message="This board has no on-board model. Use Kiro (KIRO_ENGINE_MODE=kiro_cli).",
                    status_code=403,
                    field="mode_override",
                )
            return EngineMode.KIRO_CLI
        if request.mode_override == EngineMode.LOCAL:
            return EngineMode.LOCAL
        if request.mode_override == EngineMode.KIRO_CLI and board_mode != EngineMode.KIRO_CLI:
            raise KiroEngineError(
                code="KIRO_MODE_FORBIDDEN",
                message="This board runs in local mode. Ask the board owner to enable Kiro (KIRO_ENGINE_MODE=kiro_cli).",
                status_code=403,
                field="mode_override",
            )
        return board_mode

    def _preflight_kiro_cli(self, request: KiroRunRequest, allow_live_in_tests: bool) -> tuple[str, str]:
        """Validate safety lock, binary presence, credentials, and session budget."""
        if is_test_environment() and not allow_live_in_tests:
            raise KiroEngineError(
                code="KIRO_TEST_LOCK",
                message="Live kiro-cli execution is blocked during automated tests; use local mode.",
                status_code=403,
            )

        resolved_bin = shutil.which(self._settings.kiro_cli_bin)
        if not resolved_bin:
            raise KiroEngineError(
                code="KIRO_BINARY_NOT_FOUND",
                message=f"Executable '{self._settings.kiro_cli_bin}' was not found on PATH.",
                status_code=503,
                retryable=False,
            )

        api_key = self._settings.kiro_api_key.get_secret_value().strip() if self._settings.kiro_api_key else ""
        if not api_key and not _has_cli_session(resolved_bin):
            raise KiroEngineError(
                code="KIRO_AUTH_MISSING",
                message="Neither KIRO_API_KEY nor an active kiro-cli login session was found.",
                status_code=401,
            )

        require_known_agent(self._project_root(request), request.agent)
        if self._settings.kiro_require_guard_hooks:
            # The PreToolUse guard is what stops destructive commands Kiro runs itself.
            ensure_security_hooks(self._project_root(request), self._settings.kiro_workspace_root)
        approvals = validate_approval_tokens(
            request.approve_tools,
            allow_shell=self._settings.kiro_allow_shell_approval,
        )

        self._guard.acquire(
            request.session_id,
            EngineMode.KIRO_CLI,
            allow_live_in_tests=allow_live_in_tests,
        )
        # Each trusted write or shell token must answer a prompt this board raised for this session.
        self._grants.consume(
            session_id=request.session_id,
            resume_id=request.resume_id,
            tokens=approvals,
        )
        return resolved_bin, api_key

    def _project_root(self, request: KiroRunRequest) -> Path:
        """Workspace directory for this request's project (the default workspace when unset)."""
        return resolve_project_root(self._settings, request.project)

    def _effective_agent(self, request: KiroRunRequest) -> tuple[str | None, dict | None]:
        """Resolve the agent to launch: the requested one, or a generated one with chat MCP servers."""
        if request.mcp_servers:
            name, info = ensure_generated_agent(
                self._project_root(request),
                request.agent,
                request.mcp_servers,
                catalog_root=self._settings.kiro_workspace_root,
            )
            return name, info
        info = require_known_agent(self._project_root(request), request.agent)
        return request.agent, info

    def _resolve_trust_tools(self, request: KiroRunRequest) -> list[str] | None:
        """Compute the trust list: read-only base, agent grants, and operator approvals."""
        approvals = validate_approval_tokens(
            request.approve_tools,
            allow_shell=self._settings.kiro_allow_shell_approval,
        )
        if request.workflow:
            # A workflow fans out to sub-agents and loads skills; nothing here can write or run shell.
            servers = [
                f"@{item['name']}"
                for item in list_kiro_workspace(self._project_root(request)).get("mcp_servers", [])
                if not item.get("disabled")
            ]
            base = [*self._settings.trust_tools_list(), *WORKFLOW_TRUST_TOOLS, *servers, *approvals]
            return list(dict.fromkeys(base))

        _, agent_info = self._effective_agent(request)
        if agent_info is not None and not approvals:
            return None

        trust = list(self._settings.trust_tools_list())
        if agent_info is not None:
            trust.extend(agent_info.get("allowed_tools", []))
            trust.extend(f"@{server}" for server in agent_info.get("mcp_servers", []))
        trust.extend(approvals)
        return list(dict.fromkeys(trust))

    def start_stream(
        self,
        request: KiroRunRequest,
        *,
        allow_live_in_tests: bool = False,
    ) -> AsyncIterator[KiroProgressEvent]:
        """Run synchronous preflight/budget checks before returning the event stream."""
        mode = self.resolve_mode(request)

        if mode == EngineMode.LOCAL:
            return self._stream_local_ollama(request)

        resolved_bin, api_key = self._preflight_kiro_cli(request, allow_live_in_tests)
        return self._stream_kiro_cli(request, resolved_bin, api_key)

    async def stream_run(
        self,
        request: KiroRunRequest,
        *,
        allow_live_in_tests: bool = False,
    ) -> AsyncIterator[KiroProgressEvent]:
        """Validate mode/guards and stream normalized KiroProgressEvent records."""
        async for event in self.start_stream(request, allow_live_in_tests=allow_live_in_tests):
            yield event

    async def _stream_local_ollama(self, request: KiroRunRequest) -> AsyncIterator[KiroProgressEvent]:
        """Run a lightweight zero-credit turn against local Ollama with live node context."""
        metrics = get_node_metrics(
            self._settings.kiro_workspace_root,
            node_name=self._settings.kirodesk_node_name,
        )
        if _is_board_health_query(request.prompt):
            yield KiroProgressEvent(
                type=KiroEventType.PROGRESS,
                mode=EngineMode.LOCAL,
                stage=KiroStage.TOOL_USE,
                summary="Collected live host telemetry and service status (0 credits).",
                payload={"session_id": request.session_id, "credits_used": 0},
            )
            report = _format_board_health_report(metrics, request.prompt)
            yield KiroProgressEvent(
                type=KiroEventType.DELTA,
                mode=EngineMode.LOCAL,
                stage=KiroStage.SYNTHESIZING,
                summary="Formatted live board telemetry report.",
                payload={"text": report},
            )
            yield KiroProgressEvent(
                type=KiroEventType.RESULT,
                mode=EngineMode.LOCAL,
                stage=KiroStage.DONE,
                summary="Completed live telemetry check with 0 credits used.",
                payload={
                    "session_id": request.session_id,
                    "mode": EngineMode.LOCAL.value,
                    "output": report,
                    "credits_used": 0,
                    "exit_code": 0,
                },
            )
            return

        yield KiroProgressEvent(
            type=KiroEventType.PROGRESS,
            mode=EngineMode.LOCAL,
            stage=KiroStage.PLANNING,
            summary=f"Routing lightweight turn to local model {self._settings.ollama_model}.",
            payload={"session_id": request.session_id, "credits_used": 0},
        )

        ws = list_kiro_workspace(self._settings.kiro_workspace_root)
        spec_names = ", ".join(item["name"] for item in ws.get("specs", [])) or "none"
        steering_names = ", ".join(item["name"] for item in ws.get("steering", [])) or "none"
        hook_names = ", ".join(item["name"] for item in ws.get("hooks", [])) or "none"
        disk = metrics["disk"]
        facts = [
            f"node={metrics['hostname']}",
            f"os={metrics['os']} {metrics['os_release']} ({metrics['architecture']})",
            f"cpus={metrics['cpu_count']}",
            f"python={metrics['python_version']}",
            f"disk={disk['free_gb']} GB free of {disk['total_gb']} GB total ({disk.get('used_pct', 0)}% used)",
        ]
        memory = metrics.get("memory")
        if isinstance(memory, dict):
            facts.append(f"memory={memory['used_gb']}/{memory['total_gb']} GB ({memory['used_pct']}% used)")
        if metrics.get("temp_c") is not None:
            facts.append(f"temp={metrics['temp_c']} C")
        load_avg = metrics.get("load_avg")
        if isinstance(load_avg, list) and load_avg:
            facts.append(f"load_1m={load_avg[0]}")
        if metrics.get("uptime_seconds") is not None:
            facts.append(f"uptime_seconds={metrics['uptime_seconds']}")
        services = metrics.get("services")
        if isinstance(services, list) and services:
            svc_summary = ", ".join(
                f"{svc['name']}={svc['active_state']}({svc['sub_state']})"
                + (f"/{_format_memory_mb(svc['memory_mb'])}" if svc.get("memory_mb") is not None else "")
                for svc in services
            )
            facts.append(f"services=[{svc_summary}]")
        facts.extend(
            [
                f"workspace_spec_docs=[{spec_names}]",
                f"workspace_steering_docs=[{steering_names}]",
                f"workspace_hook_configs=[{hook_names}]",
            ]
        )
        system_prompt = (
            "You are the local assistant on a KiroDesk edge node. Answer concisely in English "
            "using ONLY these verified live node facts. Quote numbers verbatim with their exact units, "
            "never invent, estimate, or add numbers, and follow the user's requested format (such as bullet count). "
            "Host metrics (temperature, memory, disk, CPU) apply to the whole board, not individual services. "
            "Workspace spec/steering/hook items are documentation files, not running services. "
            "When writing Markdown tables or lists, put every row or item on its own new line: "
            + "; ".join(facts)
            + "."
        )

        endpoint = f"{self._settings.ollama_base_url.rstrip('/')}/api/generate"
        payload = {
            "model": self._settings.ollama_model,
            "system": system_prompt,
            "prompt": request.prompt,
            "stream": False,
            "options": {"temperature": 0.1},
        }
        try:
            async with httpx.AsyncClient(timeout=self._settings.kiro_timeout_seconds) as client:
                response = await client.post(endpoint, json=payload)
                response.raise_for_status()
                data = response.json()
        except httpx.HTTPError as exc:
            raise KiroEngineError(
                code="LOCAL_LLM_UNAVAILABLE",
                message="Local Ollama inference endpoint failed or is unavailable.",
                status_code=503,
                retryable=True,
            ) from exc

        output = str(data.get("response") or "").strip()
        yield KiroProgressEvent(
            type=KiroEventType.DELTA,
            mode=EngineMode.LOCAL,
            stage=KiroStage.SYNTHESIZING,
            summary="Received local model response.",
            payload={"text": output},
        )
        yield KiroProgressEvent(
            type=KiroEventType.RESULT,
            mode=EngineMode.LOCAL,
            stage=KiroStage.DONE,
            summary="Completed local inference turn with 0 credits used.",
            payload={
                "session_id": request.session_id,
                "mode": EngineMode.LOCAL.value,
                "output": output,
                "credits_used": 0,
                "exit_code": 0,
            },
        )

    async def _stream_kiro_cli(
        self,
        request: KiroRunRequest,
        resolved_bin: str,
        api_key: str,
    ) -> AsyncIterator[KiroProgressEvent]:
        """Execute headless kiro-cli and stream stdout JSON Lines in real time."""
        workspace_root = self._project_root(request)
        engine = request.engine or self._settings.kiro_engine
        prompt = request.prompt
        if request.workflow:
            known = {
                re.sub(r"\.workflow\.(json|ya?ml)$", "", item["name"])
                for item in list_kiro_workspace(workspace_root).get("workflows", [])
            }
            if request.workflow not in known:
                raise KiroEngineError(
                    code="KIRO_WORKFLOW_NOT_FOUND",
                    message=f"Workflow {request.workflow!r} was not found in this project.",
                    status_code=404,
                    field="workflow",
                )
            detail = f" Inputs: {request.workflow_input.strip()}." if request.workflow_input and request.workflow_input.strip() else ""
            prompt = f"Run the workflow {request.workflow}.{detail}"
        if not self._settings.kiro_allow_shell_approval:
            # A shell request could only end in a refused approval, so say it up front.
            prompt = f"{prompt}\n\n{NO_SHELL_HINT}"
        language = self._settings.kirodesk_response_language.strip()
        if language:
            prompt = f"{prompt}\n\n(Respond in {language}.)"
        agent_name, _ = self._effective_agent(request)
        argv = build_kiro_argv(
            resolved_bin,
            prompt,
            self._resolve_trust_tools(request),
            agent=agent_name,
            engine=engine,
            mode=request.mode,
            model=request.model or self._settings.kiro_default_model,
            effort=request.effort,
            resume_id=request.resume_id,
            sandbox=self._settings.kiro_sandbox,
            require_mcp_startup=self._settings.kiro_require_mcp_startup,
        )

        proc: asyncio.subprocess.Process | None = None
        chunks: list[str] = []
        normalizer = StreamNormalizer(EngineMode.KIRO_CLI)
        final_text = ""
        gated = False
        run_timeout = (
            max(self._settings.kiro_timeout_seconds, WORKFLOW_MIN_TIMEOUT_SECONDS)
            if request.workflow
            else self._settings.kiro_timeout_seconds
        )
        deadline = time.monotonic() + run_timeout

        try:
            proc = await asyncio.create_subprocess_exec(
                *argv,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                cwd=str(workspace_root),
                env=build_child_env(api_key),
                # Workflow and tool-heavy runs emit single JSON lines far above asyncio's 64 KiB default.
                limit=STREAM_LINE_LIMIT_BYTES,
            )

            assert proc.stdout is not None
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    await _terminate_process(proc)
                    raise KiroEngineError(
                        code="KIRO_TIMEOUT",
                        message=f"kiro-cli timed out after {self._settings.kiro_timeout_seconds}s.",
                        status_code=504,
                        retryable=True,
                    )

                try:
                    raw_bytes = await asyncio.wait_for(proc.stdout.readline(), timeout=remaining)
                except asyncio.TimeoutError as exc:
                    await _terminate_process(proc)
                    raise KiroEngineError(
                        code="KIRO_TIMEOUT",
                        message=f"kiro-cli timed out after {self._settings.kiro_timeout_seconds}s.",
                        status_code=504,
                        retryable=True,
                    ) from exc

                if not raw_bytes:
                    break

                line = raw_bytes.decode("utf-8", errors="replace").strip()
                if not line:
                    continue

                for event in normalizer.feed(line):
                    if event.type == KiroEventType.DELTA and isinstance(event.payload.get("text"), str):
                        chunks.append(event.payload["text"])
                    elif event.type == KiroEventType.RESULT and isinstance(event.payload.get("output"), str):
                        candidate = event.payload["output"].strip()
                        if candidate:
                            final_text = candidate

                    if event.type == KiroEventType.RESULT:
                        continue
                    yield event
                    if event.type == KiroEventType.INTERACTION:
                        gated = True
                if gated:
                    # Headless runs cannot answer; stop here so the operator decides, then resume.
                    await _terminate_process(proc)
                    break

            if not gated:
                for event in normalizer.flush():
                    normalizer.interaction = event.payload
                    yield event
                    gated = True

            exit_code = 0
            if not gated:
                remaining_wait = max(1.0, deadline - time.monotonic())
                try:
                    exit_code = await asyncio.wait_for(proc.wait(), timeout=remaining_wait)
                except asyncio.TimeoutError as exc:
                    await _terminate_process(proc)
                    raise KiroEngineError(
                        code="KIRO_TIMEOUT",
                        message=f"kiro-cli timed out after {self._settings.kiro_timeout_seconds}s.",
                        status_code=504,
                        retryable=True,
                    ) from exc

                if exit_code != 0:
                    raise KiroEngineError(
                        code="KIRO_CLI_FAILED",
                        message=f"kiro-cli exited with status code {exit_code}.",
                        status_code=502,
                        retryable=False,
                    )

            pending = dict(normalizer.interaction) if gated and normalizer.interaction else None
            if pending and pending.get("interaction_type") == "tool_approval" and pending.get("approve_token"):
                verdict = evaluate_action(str(pending.get("tool_title") or "run"), str(pending.get("tool_input") or ""))
                if verdict.risk == RiskLevel.BLOCKED:
                    # Never offer an approval for a command the guardrails forbid outright.
                    pending["approve_token"] = None
                    pending["blocked_reason"] = verdict.reason
            if pending and pending.get("interaction_type") == "tool_approval" and pending.get("approve_token"):
                grant = self._grants.issue(
                    session_id=request.session_id,
                    kiro_session_id=normalizer.session_id,
                    token=str(pending["approve_token"]),
                )
                pending["approval_id"] = grant.id

            output = (
                normalizer.final_text
                or final_text
                or "".join(chunks).strip()
                or "\n".join(normalizer.plain_lines).strip()
            )
            yield KiroProgressEvent(
                type=KiroEventType.RESULT,
                mode=EngineMode.KIRO_CLI,
                stage=KiroStage.DONE,
                summary=(
                    "Waiting for operator input."
                    if gated
                    else "Completed headless kiro-cli run."
                ),
                payload={
                    "session_id": request.session_id,
                    "mode": EngineMode.KIRO_CLI.value,
                    "output": output,
                    "credits_used": round(normalizer.credits, 4),
                    "credits_partial": gated,
                    "exit_code": 0,
                    "status": "awaiting_input" if gated else "completed",
                    "kiro_session_id": normalizer.session_id,
                    "engine": engine,
                    "kiro_mode": request.mode,
                    "agent": request.agent,
                    "model": request.model or self._settings.kiro_default_model,
                    "context_usage_pct": normalizer.context_pct,
                    "pending": pending,
                },
            )
        except asyncio.CancelledError:
            await _terminate_process(proc)
            raise


async def _terminate_process(proc: asyncio.subprocess.Process | None) -> None:
    """Terminate an active child subprocess cleanly."""
    if proc is None or proc.returncode is not None:
        return
    with contextlib.suppress(ProcessLookupError):
        proc.terminate()
    try:
        await asyncio.wait_for(proc.wait(), timeout=3.0)
    except asyncio.TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        with contextlib.suppress(ProcessLookupError):
            await proc.wait()

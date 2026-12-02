"""FastAPI routes for the Kiro engine and .kiro workspace inspector."""

from __future__ import annotations

import hmac
import json
import logging
import shutil
from collections.abc import AsyncIterator
from functools import lru_cache
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from fastapi import APIRouter, Depends, Path as PathParam, Query, Request
from sse_starlette.sse import EventSourceResponse

from app.config import Settings, get_settings
from app.kiro.agent_admin import (
    APPROVAL_TOOLS,
    UNATTENDED_TOOLS,
    AgentSpec,
    delete_agent,
    describe_catalog,
    read_agent,
    save_agent,
)
from app.kiro.acp import inspect_workflow_run, list_workflow_runs
from app.kiro.assets import delete_asset, read_asset, save_asset
from app.kiro.mcp_admin import add_remote, list_servers, remove_remote, set_disabled
from app.kiro.memory import create_memory, delete_memory, list_memories, read_memory_mode, write_memory_mode
from app.kiro.agents import list_agents, list_models
from app.kiro.grants import ApprovalGrantStore
from app.kiro.guard import SessionRunGuard
from app.kiro.projects import create_project, list_projects, resolve_project_root
from app.kiro.runner import KiroRunner
from app.kiro.specs_fs import list_kiro_workspace, read_kiro_file
from app.kiro.types import EngineMode, KiroEngineError, KiroEventType, KiroRunRequest, KiroStage

logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def get_run_guard() -> SessionRunGuard:
    """Return process-wide run guard; counts persist next to the edge database."""
    settings = get_settings()
    return SessionRunGuard(
        max_runs_per_session=settings.kiro_max_runs_per_session,
        max_runs_per_day=settings.kiro_max_runs_per_day,
        state_path=settings.kirodesk_db_path.parent / "run-guard.json",
    )


@lru_cache(maxsize=1)
def get_grant_store() -> ApprovalGrantStore:
    """Return the process-wide store of approval grants raised by gated runs."""
    return ApprovalGrantStore()


def get_kiro_runner(
    settings: Settings = Depends(get_settings),
    guard: SessionRunGuard = Depends(get_run_guard),
    grants: ApprovalGrantStore = Depends(get_grant_store),
) -> KiroRunner:
    """Build a KiroRunner bound to active runtime settings, session guard and approval grants."""
    return KiroRunner(settings=settings, guard=guard, grants=grants)


def verify_operator_bearer(auth_header: str | None, settings: Settings) -> str:
    """Verify operator bearer token fail-closed using constant-time comparison."""
    expected = (
        settings.kirodesk_operator_token.get_secret_value().strip()
        if settings.kirodesk_operator_token
        else ""
    )
    if not expected:
        raise KiroEngineError(
            code="OPERATOR_AUTH_UNCONFIGURED",
            message="Operator authentication token is not configured.",
            status_code=401,
        )

    if not auth_header:
        raise KiroEngineError(
            code="UNAUTHORIZED",
            message="Missing Authorization bearer token.",
            status_code=401,
        )

    scheme, _, token = auth_header.partition(" ")
    if scheme.lower() != "bearer" or not token or not hmac.compare_digest(token, expected):
        raise KiroEngineError(
            code="UNAUTHORIZED",
            message="Invalid operator bearer token.",
            status_code=401,
        )
    return "operator"


def require_operator(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> str:
    """FastAPI dependency enforcing fail-closed operator authentication."""
    return verify_operator_bearer(request.headers.get("authorization"), settings)


_PROJECT_QUERY = Query(default=None, pattern=r"^[a-z0-9][a-z0-9-]{1,39}$")


router = APIRouter(
    prefix="/api/kiro",
    tags=["kiro"],
    dependencies=[Depends(require_operator)],
)


def _ok(request: Request, data: Any) -> dict[str, Any]:
    return {
        "ok": True,
        "data": data,
        "meta": {"request_id": getattr(request.state, "request_id", "")},
    }


@router.get("/status")
def kiro_status(
    request: Request,
    settings: Settings = Depends(get_settings),
    guard: SessionRunGuard = Depends(get_run_guard),
    session_id: str | None = Query(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$"),
) -> dict[str, Any]:
    """Return active engine mode, tool policy, binary presence, and session budget."""
    data: dict[str, Any] = {
        "mode": settings.kiro_engine_mode.value,
        "local_inference": settings.local_inference_enabled,
        "max_runs_per_session": guard.max_runs_per_session,
        "trust_tools": settings.trust_tools_list(),
        "binary_available": bool(shutil.which(settings.kiro_cli_bin)),
        "engine": settings.kiro_engine,
    }
    if session_id is not None:
        data["session"] = {
            "session_id": session_id,
            "used": guard.used(session_id),
            "remaining": guard.remaining(session_id),
        }
    return _ok(request, data)


@router.get("/capabilities")
def kiro_capabilities(
    request: Request,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Describe the agents, models, modes and approval policy the cockpit can drive."""
    return _ok(
        request,
        {
            "engine": settings.kiro_engine,
            "default_model": settings.kiro_default_model,
            "agents": list_agents(resolve_project_root(settings, project)),
            "models": list_models(settings.kiro_cli_bin),
            "modes": ["default", "spec"],
            "efforts": ["low", "medium", "high", "xhigh", "max"],
            "shell_approval_enabled": settings.kiro_allow_shell_approval,
            "mcp_catalog": describe_catalog(settings.kiro_workspace_root),
            "agent_tools": {"unattended": list(UNATTENDED_TOOLS), "needs_approval": list(APPROVAL_TOOLS)},
        },
    )


_AGENT_NAME_PARAM = PathParam(pattern=r"^[A-Za-z0-9_-]{1,64}$")


@router.get("/mcp/catalog")
def kiro_mcp_catalog(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """List the vetted MCP servers that agents and chats may use."""
    return _ok(request, {"servers": describe_catalog(settings.kiro_workspace_root)})


@router.get("/agents/{name}")
def kiro_agent_get(
    request: Request,
    name: str = _AGENT_NAME_PARAM,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Return the editable fields of a workspace agent."""
    return _ok(request, read_agent(resolve_project_root(settings, project), name))


@router.put("/agents/{name}")
def kiro_agent_put(
    request: Request,
    body: AgentSpec,
    name: str = _AGENT_NAME_PARAM,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Create or replace a workspace agent (unattended write/shell access is never granted)."""
    return _ok(request, save_agent(resolve_project_root(settings, project), name, body, catalog_root=settings.kiro_workspace_root))


@router.delete("/agents/{name}")
def kiro_agent_delete(
    request: Request,
    name: str = _AGENT_NAME_PARAM,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Delete a workspace agent."""
    delete_agent(resolve_project_root(settings, project), name)
    return _ok(request, {"deleted": name})


@router.get("/workspace")
def kiro_workspace(
    request: Request,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """List workspace .kiro/ steering, specs, hooks, and MCP server names."""
    return _ok(request, list_kiro_workspace(resolve_project_root(settings, project)))


@router.get("/workspace/file")
def kiro_workspace_file(
    request: Request,
    path: str = Query(min_length=1, max_length=512),
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Read a specific file strictly inside .kiro/."""
    return _ok(request, read_kiro_file(resolve_project_root(settings, project), path))


class MemoryBody(BaseModel):
    """A new Kiro memory."""

    model_config = ConfigDict(extra="forbid")

    memory_type: Literal["USER_PREFERENCE", "SEMANTIC"]
    scope: Literal["global", "workspace"] = "global"
    # Kiro itself only accepts letters, digits and hyphens in a memory title.
    title: str = Field(pattern=r"^[A-Za-z0-9-]{1,120}$")
    summary: str = Field(min_length=1, max_length=300)
    content: str = Field(min_length=1, max_length=4000)


class MemoryModeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["read_write", "read_only", "disabled"]


class McpToggleBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    disabled: bool


class McpRemoteBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
    url: str = Field(min_length=8, max_length=300)


def _need_cli(settings: Settings) -> None:
    if shutil.which(settings.kiro_cli_bin) is None:
        raise KiroEngineError(code="KIRO_BINARY_NOT_FOUND", message="kiro-cli is not installed on this board.", status_code=503)


@router.get("/memory")
async def kiro_memory_list(
    request: Request,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """What Kiro remembers, plus whether new sessions may read and write memory."""
    if shutil.which(settings.kiro_cli_bin) is None:
        return _ok(request, {"available": False, "mode": "disabled", "memories": []})
    root = resolve_project_root(settings, project)
    memories = await list_memories(settings.kiro_cli_bin, root, api_key=_acp_key(settings))
    mode = await read_memory_mode(settings.kiro_cli_bin, root)
    return _ok(request, {"available": True, "mode": mode, "memories": memories})


@router.post("/memory", status_code=201)
async def kiro_memory_create(
    body: MemoryBody,
    request: Request,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    _need_cli(settings)
    root = resolve_project_root(settings, project)
    created = await create_memory(
        settings.kiro_cli_bin,
        root,
        memory_type=body.memory_type,
        scope=body.scope,
        title=body.title,
        summary=body.summary,
        content=body.content,
        api_key=_acp_key(settings),
    )
    return _ok(request, {"memory": created})


@router.put("/memory/mode")
async def kiro_memory_mode(
    body: MemoryModeBody,
    request: Request,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    _need_cli(settings)
    root = resolve_project_root(settings, project)
    return _ok(request, {"mode": await write_memory_mode(settings.kiro_cli_bin, root, body.mode)})


@router.delete("/memory/{memory_id}")
async def kiro_memory_delete(
    request: Request,
    memory_id: str = PathParam(pattern=r"^[A-Za-z0-9_.:-]{1,120}$"),
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    _need_cli(settings)
    root = resolve_project_root(settings, project)
    await delete_memory(settings.kiro_cli_bin, root, memory_id, api_key=_acp_key(settings))
    return _ok(request, {"deleted": memory_id})


@router.get("/mcp/servers")
def kiro_mcp_servers(
    request: Request,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Every MCP server configured for the project, with on/off state."""
    return _ok(request, {"servers": list_servers(resolve_project_root(settings, project))})


@router.post("/mcp/servers", status_code=201)
def kiro_mcp_add(
    body: McpRemoteBody,
    request: Request,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    return _ok(request, {"server": add_remote(resolve_project_root(settings, project), body.name, body.url)})


@router.put("/mcp/servers/{name}")
def kiro_mcp_toggle(
    body: McpToggleBody,
    request: Request,
    name: str = PathParam(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"),
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    return _ok(request, {"server": set_disabled(resolve_project_root(settings, project), name, body.disabled)})


@router.delete("/mcp/servers/{name}")
def kiro_mcp_remove(
    request: Request,
    name: str = PathParam(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"),
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    remove_remote(resolve_project_root(settings, project), name)
    return _ok(request, {"deleted": name})


class AssetBody(BaseModel):
    """Content of an operator-editable project file."""

    model_config = ConfigDict(extra="forbid")

    content: str = Field(min_length=1, max_length=40_000)


_ASSET_KIND = PathParam(pattern=r"^(steering|skill|hook|workflow)$")
_ASSET_NAME = PathParam(pattern=r"^[a-z0-9][a-z0-9-]{1,39}$")


@router.get("/assets/{kind}/{name}")
def kiro_asset_get(
    request: Request,
    kind: str = _ASSET_KIND,
    name: str = _ASSET_NAME,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Read a steering, skill, hook or workflow file for editing."""
    return _ok(request, read_asset(resolve_project_root(settings, project), kind, name))


@router.put("/assets/{kind}/{name}")
def kiro_asset_put(
    body: AssetBody,
    request: Request,
    kind: str = _ASSET_KIND,
    name: str = _ASSET_NAME,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Create or replace a validated steering, skill, hook or workflow file."""
    return _ok(request, save_asset(resolve_project_root(settings, project), kind, name, body.content))


@router.delete("/assets/{kind}/{name}")
def kiro_asset_delete(
    request: Request,
    kind: str = _ASSET_KIND,
    name: str = _ASSET_NAME,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    delete_asset(resolve_project_root(settings, project), kind, name)
    return _ok(request, {"deleted": name})


def _acp_available(settings: Settings) -> bool:
    """ACP needs the kiro-cli binary; the configured default mode does not matter (runs can override it)."""
    return shutil.which(settings.kiro_cli_bin) is not None


def _acp_key(settings: Settings) -> str | None:
    return settings.kiro_api_key.get_secret_value() if settings.kiro_api_key else None


@router.get("/workflows/runs")
async def kiro_workflow_runs(
    request: Request,
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Recent Kiro workflow runs for the project, read through ACP."""
    if not _acp_available(settings):
        return _ok(request, {"runs": [], "available": False})
    root = resolve_project_root(settings, project)
    runs = await list_workflow_runs(settings.kiro_cli_bin, root, api_key=_acp_key(settings))
    return _ok(request, {"runs": runs, "available": True})


@router.get("/workflows/runs/{workflow_id}")
async def kiro_workflow_run(
    request: Request,
    workflow_id: str = PathParam(pattern=r"^wf_[a-f0-9]{8,32}$"),
    project: str | None = _PROJECT_QUERY,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Status and per-step output of one workflow run."""
    if not _acp_available(settings):
        raise KiroEngineError(code="KIRO_ACP_UNAVAILABLE", message="Workflow history needs the kiro-cli engine.", status_code=404)
    root = resolve_project_root(settings, project)
    return _ok(request, await inspect_workflow_run(settings.kiro_cli_bin, root, workflow_id, api_key=_acp_key(settings)))


@router.post("/runs/stream")
async def stream_kiro_run(
    body: KiroRunRequest,
    runner: KiroRunner = Depends(get_kiro_runner),
) -> EventSourceResponse:
    """Start an engine turn and stream normalized KiroProgressEvent records via SSE."""
    stream = runner.start_stream(body)

    async def _event_generator() -> AsyncIterator[dict[str, str]]:
        try:
            async for event in stream:
                yield {
                    "event": event.type.value,
                    "data": event.model_dump_json(),
                }
        except KiroEngineError as exc:
            err_payload = {
                "type": KiroEventType.ERROR.value,
                "mode": runner.resolve_mode(body).value,
                "stage": KiroStage.DONE.value,
                "tool": None,
                "summary": exc.message,
                "payload": {
                    "code": exc.code,
                    "field": exc.field,
                    "retryable": exc.retryable,
                },
            }
            yield {"event": KiroEventType.ERROR.value, "data": json.dumps(err_payload)}
        except Exception:  # noqa: BLE001 - never end a stream silently; details stay in the server log
            logger.exception("Unexpected failure while streaming a Kiro run")
            err_payload = {
                "type": KiroEventType.ERROR.value,
                "mode": runner.resolve_mode(body).value,
                "stage": KiroStage.DONE.value,
                "tool": None,
                "summary": "The run stopped unexpectedly on the board. Try again.",
                "payload": {"code": "KIRO_INTERNAL", "field": None, "retryable": True},
            }
            yield {"event": KiroEventType.ERROR.value, "data": json.dumps(err_payload)}

    return EventSourceResponse(_event_generator())


class ProjectCreate(BaseModel):
    """Body for creating a project."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=64)


@router.get("/projects")
def kiro_projects(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """List this board's projects (the main workspace plus any under the projects root)."""
    return _ok(
        request,
        {
            "projects": list_projects(settings),
            "can_create": settings.kirodesk_projects_root is not None,
        },
    )


@router.post("/projects", status_code=201)
def kiro_project_create(
    request: Request,
    body: ProjectCreate,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Create an empty project with a .kiro/ skeleton."""
    return _ok(request, {"project": create_project(settings, body.name)})

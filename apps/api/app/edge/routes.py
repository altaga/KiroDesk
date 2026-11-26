"""FastAPI endpoints for edge host telemetry and workspace file browsing."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request

from app.config import Settings, get_settings
from app.edge.files import list_workspace_dir, read_workspace_file
from app.edge.monitor import get_node_metrics
from app.kiro.routes import require_operator

router = APIRouter(
    prefix="/api/edge",
    tags=["edge"],
    dependencies=[Depends(require_operator)],
)


@router.get("/metrics")
def edge_metrics(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Return real edge node OS, CPU, and disk metrics."""
    return {
        "ok": True,
        "data": get_node_metrics(
            settings.kiro_workspace_root,
            node_name=settings.kirodesk_node_name,
        ),
        "meta": {"request_id": getattr(request.state, "request_id", "")},
    }


@router.get("/files")
def edge_files(
    request: Request,
    path: str = Query(default=".", min_length=1, max_length=512),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """List workspace files and directories safely inside the configured root."""
    return {
        "ok": True,
        "data": list_workspace_dir(settings.kiro_workspace_root, path),
        "meta": {"request_id": getattr(request.state, "request_id", "")},
    }


@router.get("/file")
def edge_file(
    request: Request,
    path: str = Query(min_length=1, max_length=512),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Read a specific file inside the workspace root."""
    return {
        "ok": True,
        "data": read_workspace_file(settings.kiro_workspace_root, path),
        "meta": {"request_id": getattr(request.state, "request_id", "")},
    }

"""FastAPI endpoints for edge host telemetry and workspace file browsing and management."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Path as PathParam, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from app.config import Settings, get_settings
from app.edge.file_admin import (
    MAX_EDIT_BYTES,
    MAX_UPLOAD_BYTES,
    UploadStore,
    delete_path,
    get_upload_store,
    make_dir,
    move_path,
    read_chunk,
    write_text_file,
)
from app.edge.files import list_workspace_dir, read_workspace_file
from app.edge.monitor import get_node_metrics
from app.edge.preview import PreviewService, allowed_ports, check_target, get_preview_service
from app.kiro.routes import require_operator

router = APIRouter(
    prefix="/api/edge",
    tags=["edge"],
    dependencies=[Depends(require_operator)],
)

_PATH = Field(min_length=1, max_length=512)
_UPLOAD_ID = PathParam(pattern=r"^[a-f0-9]{32}$")


def _ok(request: Request, data: Any) -> dict[str, Any]:
    return {"ok": True, "data": data, "meta": {"request_id": getattr(request.state, "request_id", "")}}


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class WriteFileBody(_Strict):
    path: str = _PATH
    # Characters, not bytes; the byte limit is checked after encoding.
    content: str = Field(max_length=MAX_EDIT_BYTES)
    base_mtime_ns: int | None = Field(default=None, ge=0)
    create: bool = False


class PathBody(_Strict):
    path: str = _PATH


class MoveBody(_Strict):
    path: str = _PATH
    to: str = _PATH


class UploadStartBody(_Strict):
    path: str = _PATH
    size: int = Field(ge=0, le=MAX_UPLOAD_BYTES)
    overwrite: bool = False


class UploadChunkBody(_Strict):
    offset: int = Field(ge=0, le=MAX_UPLOAD_BYTES)
    data: str = Field(max_length=180_000)


class UploadCompleteBody(_Strict):
    sha256: str | None = Field(default=None, pattern=r"^[A-Fa-f0-9]{64}$")


@router.get("/metrics")
def edge_metrics(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Return real edge node OS, CPU, and disk metrics."""
    return _ok(request, get_node_metrics(settings.kiro_workspace_root, node_name=settings.kirodesk_node_name))


@router.get("/files")
def edge_files(
    request: Request,
    path: str = Query(default=".", min_length=1, max_length=512),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """List workspace files and directories safely inside the configured root."""
    return _ok(request, list_workspace_dir(settings.kiro_workspace_root, path))


@router.get("/file")
def edge_file(
    request: Request,
    path: str = Query(min_length=1, max_length=512),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Read a specific file inside the workspace root."""
    return _ok(request, read_workspace_file(settings.kiro_workspace_root, path))


@router.get("/preview")
async def edge_preview(
    request: Request,
    port: int = Query(ge=1024, le=65535),
    path: str = Query(default="/", min_length=1, max_length=201),
    width: int = Query(default=1024, ge=320, le=1440),
    height: int = Query(default=640, ge=240, le=1000),
    settings: Settings = Depends(get_settings),
    service: PreviewService = Depends(get_preview_service),
) -> dict[str, Any]:
    """Screenshot of an app served on the board's loopback (allow-listed ports only)."""
    url = check_target(port, path, allowed_ports(settings.kirodesk_preview_ports))
    return _ok(request, await service.capture(url, width=width, height=height))


@router.put("/fs/file")
def edge_write_file(request: Request, body: WriteFileBody, settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    """Create or replace a text file (atomic; refuses a file that changed since it was opened)."""
    return _ok(
        request,
        write_text_file(settings.kiro_workspace_root, body.path, body.content, base_mtime_ns=body.base_mtime_ns, create_only=body.create),
    )


@router.post("/fs/mkdir", status_code=201)
def edge_mkdir(request: Request, body: PathBody, settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    return _ok(request, make_dir(settings.kiro_workspace_root, body.path))


@router.post("/fs/move")
def edge_move(request: Request, body: MoveBody, settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    return _ok(request, move_path(settings.kiro_workspace_root, body.path, body.to))


@router.post("/fs/delete")
def edge_delete(request: Request, body: PathBody, settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    """Delete a file, or a small folder; large and protected folders are refused (ACTION_BLOCKED)."""
    return _ok(request, delete_path(settings.kiro_workspace_root, body.path))


@router.get("/fs/download")
def edge_download(
    request: Request,
    path: str = Query(min_length=1, max_length=512),
    offset: int = Query(default=0, ge=0),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """One base64 chunk of a file; the browser asks for the next offset until `eof`."""
    return _ok(request, read_chunk(settings.kiro_workspace_root, path, offset))


@router.post("/fs/upload/start", status_code=201)
def edge_upload_start(
    request: Request,
    body: UploadStartBody,
    settings: Settings = Depends(get_settings),
    store: UploadStore = Depends(get_upload_store),
) -> dict[str, Any]:
    return _ok(request, store.start(settings.kiro_workspace_root, body.path, body.size, overwrite=body.overwrite))


@router.post("/fs/upload/{upload_id}")
def edge_upload_chunk(
    request: Request,
    body: UploadChunkBody,
    upload_id: str = _UPLOAD_ID,
    store: UploadStore = Depends(get_upload_store),
) -> dict[str, Any]:
    return _ok(request, store.append(upload_id, body.offset, body.data))


@router.post("/fs/upload/{upload_id}/complete")
def edge_upload_complete(
    request: Request,
    body: UploadCompleteBody,
    upload_id: str = _UPLOAD_ID,
    store: UploadStore = Depends(get_upload_store),
) -> dict[str, Any]:
    return _ok(request, store.complete(upload_id, body.sha256))


@router.delete("/fs/upload/{upload_id}")
def edge_upload_abort(
    request: Request,
    upload_id: str = _UPLOAD_ID,
    store: UploadStore = Depends(get_upload_store),
) -> dict[str, Any]:
    return _ok(request, store.abort(upload_id))

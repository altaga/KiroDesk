"""Workspace file management for the cockpit explorer: edit, create, rename, delete, chunked upload
and download.

Every path goes through `resolve_workspace_path` (no traversal, no sensitive files) and is then
checked for symlinks along the way, so a link can never redirect a write outside the workspace.
The guard hooks and the audit trail are read-only here. Large deletes are refused with the same
`ACTION_BLOCKED` envelope the chat guardrails use, so the explorer and Kiro runs agree.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import os
import secrets
import shutil
import tempfile
import threading
import time
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.edge.files import UPLOAD_PART_PREFIX, resolve_workspace_path
from app.kiro.types import KiroEngineError

MAX_EDIT_BYTES = 131_072
MAX_UPLOAD_BYTES = 100 * 1024 * 1024
# Raw bytes per upload or download chunk; base64 makes it ~175 KB, under the 256 KB body limit.
CHUNK_BYTES = 131_072
BULK_DELETE_MAX_FILES = 50
BULK_DELETE_MAX_BYTES = 20 * 1024 * 1024
UPLOAD_TTL_SECONDS = 3600
MAX_ACTIVE_UPLOADS = 8

# Read-only from the explorer: turning these off would switch the protection off.
_PROTECTED_FILES = frozenset({".kiro/hooks/guard.py", ".kiro/hooks/audit.py", ".kiro/hooks/security-guard.json"})
_PROTECTED_DIRS = (".kiro/audit",)
_UNDELETABLE_DIRS = frozenset({"", ".kiro", ".kiro/hooks"})


def _error(code: str, message: str, status: int, field_name: str | None = "path") -> KiroEngineError:
    return KiroEngineError(code=code, message=message, status_code=status, field=field_name)


def _blocked(rule: str) -> KiroEngineError:
    return _error("ACTION_BLOCKED", f"Action blocked by safety guardrail ({rule}).", 403)


def _rel(root: Path, target: Path) -> str:
    rel = target.relative_to(root).as_posix()
    return "" if rel == "." else rel


def _check_name(name: str) -> None:
    if not name or name in {".", ".."} or len(name) > 255 or any(ord(ch) < 32 for ch in name) or "/" in name:
        raise _error("INVALID_WORKSPACE_PATH", "Invalid file or folder name.", 422)


def safe_target(workspace_root: Path, rel_path: str) -> tuple[Path, Path, str]:
    """Resolve a writable path: inside the workspace, not sensitive, no symlink on the way.

    Returns (root, target, posix relative path). The target need not exist.
    """
    root = workspace_root.resolve()
    resolved = resolve_workspace_path(root, rel_path)
    rel = _rel(root, resolved)
    lexical = root.joinpath(*rel.split("/")) if rel else root
    # resolve() follows links, so compare with the lexical path and check each existing part.
    if lexical != resolved:
        raise _error("SYMLINK_BLOCKED", "Links are not followed by the file explorer.", 403)
    current = root
    for part in rel.split("/") if rel else []:
        current = current / part
        if current.is_symlink():
            raise _error("SYMLINK_BLOCKED", "Links are not followed by the file explorer.", 403)
    for part in rel.split("/") if rel else []:
        _check_name(part)
    return root, lexical, rel


def _check_writable(rel: str) -> None:
    if rel in _PROTECTED_FILES or any(rel == d or rel.startswith(d + "/") for d in _PROTECTED_DIRS):
        raise _error("PROTECTED_PATH", "This file is protected and cannot be changed from the explorer.", 403)


def _entry(root: Path, target: Path) -> dict[str, Any]:
    stat = target.stat()
    return {
        "name": target.name,
        "path": _rel(root, target),
        "type": "dir" if target.is_dir() else "file",
        "size_bytes": None if target.is_dir() else stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
    }


def _require_parent_dir(target: Path) -> None:
    if not target.parent.is_dir():
        raise _error("WORKSPACE_DIR_NOT_FOUND", "The folder does not exist.", 404)


def write_text_file(
    workspace_root: Path,
    rel_path: str,
    content: str,
    *,
    base_mtime_ns: int | None = None,
    create_only: bool = False,
) -> dict[str, Any]:
    """Create or replace a UTF-8 text file atomically; refuses a file that changed since base_mtime_ns."""
    root, target, rel = safe_target(workspace_root, rel_path)
    if not rel:
        raise _error("INVALID_WORKSPACE_PATH", "Choose a file inside the workspace.", 422)
    _check_writable(rel)
    data = content.encode("utf-8")
    if len(data) > MAX_EDIT_BYTES:
        raise _error("WORKSPACE_FILE_TOO_LARGE", f"Files edited in the browser are limited to {MAX_EDIT_BYTES} bytes.", 413, "content")
    _require_parent_dir(target)
    mode = 0o644
    if target.exists():
        if target.is_dir():
            raise _error("PATH_IS_DIRECTORY", "A folder with this name already exists.", 409)
        if create_only:
            raise _error("FILE_EXISTS", "A file with this name already exists.", 409)
        if base_mtime_ns is not None and target.stat().st_mtime_ns != base_mtime_ns:
            raise _error("FILE_CHANGED", "The file changed on the board since you opened it. Reload it first.", 409)
        mode = target.stat().st_mode & 0o777
    fd, tmp_name = tempfile.mkstemp(prefix=UPLOAD_PART_PREFIX + "edit-", suffix=".part", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, target)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
    return _entry(root, target)


def make_dir(workspace_root: Path, rel_path: str) -> dict[str, Any]:
    root, target, rel = safe_target(workspace_root, rel_path)
    if not rel:
        raise _error("INVALID_WORKSPACE_PATH", "Choose a folder name.", 422)
    _check_writable(rel)
    _require_parent_dir(target)
    if target.exists():
        raise _error("FILE_EXISTS", "A file or folder with this name already exists.", 409)
    target.mkdir()
    return _entry(root, target)


def _guard_tree(root: Path, target: Path, rel: str) -> None:
    """Refuse removing or moving a folder that is protected, large, or holds secrets."""
    if rel in _UNDELETABLE_DIRS:
        raise _blocked("protected_folder")
    files = 0
    total = 0
    for dirpath, dirnames, filenames in os.walk(target, followlinks=False):
        here = Path(dirpath)
        rel_here = _rel(root, here)
        for name in dirnames + filenames:
            child_rel = f"{rel_here}/{name}" if rel_here else name
            try:
                resolve_workspace_path(root, child_rel)
            except KiroEngineError:
                raise _blocked("protected_files") from None
            if child_rel in _PROTECTED_FILES or any(child_rel == d or child_rel.startswith(d + "/") for d in _PROTECTED_DIRS):
                raise _blocked("protected_files")
        for name in filenames:
            files += 1
            try:
                total += (here / name).lstat().st_size
            except OSError:
                pass
            if files > BULK_DELETE_MAX_FILES or total > BULK_DELETE_MAX_BYTES:
                raise _blocked("bulk_delete")


def delete_path(workspace_root: Path, rel_path: str) -> dict[str, Any]:
    root, target, rel = safe_target(workspace_root, rel_path)
    if not target.exists():
        raise _error("WORKSPACE_FILE_NOT_FOUND", "Nothing to delete at this path.", 404)
    if target.is_dir():
        _guard_tree(root, target, rel)
        shutil.rmtree(target)
    else:
        _check_writable(rel)
        target.unlink()
    return {"deleted": rel}


def move_path(workspace_root: Path, rel_path: str, new_rel_path: str) -> dict[str, Any]:
    root, source, rel = safe_target(workspace_root, rel_path)
    _, dest, dest_rel = safe_target(workspace_root, new_rel_path)
    if not rel or not dest_rel:
        raise _error("INVALID_WORKSPACE_PATH", "Choose a file or folder inside the workspace.", 422)
    if not source.exists():
        raise _error("WORKSPACE_FILE_NOT_FOUND", "Nothing to rename at this path.", 404)
    _check_writable(rel)
    _check_writable(dest_rel)
    if dest.exists():
        raise _error("FILE_EXISTS", "A file or folder with the new name already exists.", 409, "to")
    _require_parent_dir(dest)
    if source.is_dir():
        if dest_rel == rel or dest_rel.startswith(rel + "/"):
            raise _error("INVALID_WORKSPACE_PATH", "A folder cannot be moved into itself.", 422, "to")
        _guard_tree(root, source, rel)
    os.rename(source, dest)
    return _entry(root, dest)


def read_chunk(workspace_root: Path, rel_path: str, offset: int) -> dict[str, Any]:
    """One download chunk of a file, base64-encoded, so any size travels in small relay messages."""
    root, target, rel = safe_target(workspace_root, rel_path)
    if not target.is_file():
        raise _error("WORKSPACE_FILE_NOT_FOUND", "Requested workspace file was not found.", 404)
    size = target.stat().st_size
    if offset < 0 or offset > size:
        raise _error("INVALID_OFFSET", "Offset is outside the file.", 422, "offset")
    with target.open("rb") as handle:
        handle.seek(offset)
        data = handle.read(CHUNK_BYTES)
    return {
        "path": rel,
        "size_bytes": size,
        "offset": offset,
        "data": base64.b64encode(data).decode("ascii"),
        "eof": offset + len(data) >= size,
    }


@dataclass
class _Upload:
    root: Path
    target: Path
    rel: str
    size: int
    overwrite: bool
    part: Path
    received: int = 0
    touched: float = field(default_factory=time.monotonic)


class UploadStore:
    """In-flight chunked uploads. Each one writes a hidden `.kd-upload-*.part` file next to its target
    and only replaces the target when every byte arrived and the checksum matches."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._uploads: dict[str, _Upload] = {}

    def _expire(self) -> None:
        now = time.monotonic()
        for upload_id, up in list(self._uploads.items()):
            if now - up.touched > UPLOAD_TTL_SECONDS:
                self._drop(upload_id)

    def _drop(self, upload_id: str) -> None:
        up = self._uploads.pop(upload_id, None)
        if up is not None:
            try:
                up.part.unlink()
            except OSError:
                pass

    def _get(self, upload_id: str) -> _Upload:
        up = self._uploads.get(upload_id)
        if up is None:
            raise _error("UPLOAD_NOT_FOUND", "This upload is unknown or expired. Start it again.", 404, "upload_id")
        return up

    def start(self, workspace_root: Path, rel_path: str, size: int, *, overwrite: bool) -> dict[str, Any]:
        root, target, rel = safe_target(workspace_root, rel_path)
        if not rel:
            raise _error("INVALID_WORKSPACE_PATH", "Choose a file name.", 422)
        _check_writable(rel)
        if size < 0 or size > MAX_UPLOAD_BYTES:
            raise _error("UPLOAD_TOO_LARGE", f"Uploads are limited to {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.", 413, "size")
        _require_parent_dir(target)
        if target.is_dir():
            raise _error("PATH_IS_DIRECTORY", "A folder with this name already exists.", 409)
        if target.exists() and not overwrite:
            raise _error("FILE_EXISTS", "A file with this name already exists.", 409)
        with self._lock:
            self._expire()
            if len(self._uploads) >= MAX_ACTIVE_UPLOADS:
                raise _error("TOO_MANY_UPLOADS", "Too many uploads at once. Wait for one to finish.", 429, None)
            upload_id = secrets.token_hex(16)
            part = target.parent / f"{UPLOAD_PART_PREFIX}{upload_id}.part"
            with part.open("xb"):
                pass
            self._uploads[upload_id] = _Upload(root=root, target=target, rel=rel, size=size, overwrite=overwrite, part=part)
        return {"upload_id": upload_id, "chunk_bytes": CHUNK_BYTES, "size": size}

    def append(self, upload_id: str, offset: int, data_b64: str) -> dict[str, Any]:
        try:
            data = base64.b64decode(data_b64, validate=True)
        except (binascii.Error, ValueError):
            raise _error("INVALID_CHUNK", "Chunk data is not valid base64.", 422, "data") from None
        if len(data) > CHUNK_BYTES:
            raise _error("CHUNK_TOO_LARGE", f"Chunks are limited to {CHUNK_BYTES} bytes.", 413, "data")
        with self._lock:
            up = self._get(upload_id)
            if offset != up.received:
                raise _error("UPLOAD_OFFSET_MISMATCH", f"Expected offset {up.received}.", 409, "offset")
            if up.received + len(data) > up.size:
                raise _error("UPLOAD_TOO_LARGE", "More data than the declared size.", 413, "data")
            with up.part.open("ab") as handle:
                handle.write(data)
            up.received += len(data)
            up.touched = time.monotonic()
            return {"received": up.received, "size": up.size}

    def complete(self, upload_id: str, sha256: str | None) -> dict[str, Any]:
        with self._lock:
            up = self._get(upload_id)
            if up.received != up.size:
                raise _error("UPLOAD_INCOMPLETE", f"Received {up.received} of {up.size} bytes.", 409, None)
            digest = hashlib.sha256()
            # "r+b": fsync needs a writable descriptor on some platforms.
            with up.part.open("r+b") as handle:
                for block in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(block)
                os.fsync(handle.fileno())
            if sha256 is not None and digest.hexdigest() != sha256.lower():
                self._drop(upload_id)
                raise _error("UPLOAD_CHECKSUM_MISMATCH", "The file arrived damaged. Upload it again.", 422, "sha256")
            # Re-check: the path may have changed while chunks were arriving.
            if up.target.is_symlink() or up.target.is_dir() or (up.target.exists() and not up.overwrite):
                self._drop(upload_id)
                raise _error("FILE_EXISTS", "A file or folder with this name appeared during the upload.", 409)
            os.replace(up.part, up.target)
            self._uploads.pop(upload_id, None)
            return {**_entry(up.root, up.target), "sha256": digest.hexdigest()}

    def abort(self, upload_id: str) -> dict[str, Any]:
        with self._lock:
            self._get(upload_id)
            self._drop(upload_id)
        return {"aborted": upload_id}


@lru_cache
def get_upload_store() -> UploadStore:
    return UploadStore()

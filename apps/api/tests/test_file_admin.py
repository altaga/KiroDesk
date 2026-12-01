"""Workspace file explorer: edit, create, rename, delete with bulk guard, chunked upload and download."""

from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.chat.guardrails import RiskLevel, evaluate_action
from app.config import EngineMode, Settings, get_settings
from app.edge.file_admin import BULK_DELETE_MAX_FILES, CHUNK_BYTES, UploadStore, get_upload_store
from app.main import create_app

HEADERS = {"Authorization": "Bearer op-secret-token"}


def _client(workspace: Path) -> TestClient:
    app = create_app()
    settings = Settings(
        _env_file=None,
        kiro_engine_mode=EngineMode.LOCAL,
        kiro_workspace_root=workspace,
        kirodesk_operator_token="op-secret-token",
    )
    store = UploadStore()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_upload_store] = lambda: store
    return TestClient(app)


def _workspace(tmp_path: Path) -> Path:
    ws = tmp_path / "ws"
    (ws / "src").mkdir(parents=True)
    (ws / "src" / "app.py").write_text("print('ok')\n", encoding="utf-8")
    (ws / ".kiro" / "hooks").mkdir(parents=True)
    (ws / ".kiro" / "hooks" / "guard.py").write_text("# guard\n", encoding="utf-8")
    (ws / ".kiro" / "steering").mkdir()
    (ws / ".kiro" / "steering" / "tech.md").write_text("# tech\n", encoding="utf-8")
    return ws


def _code(resp) -> str:
    return resp.json()["error"]["code"]


def test_every_write_route_requires_the_operator_token(tmp_path: Path) -> None:
    client = _client(_workspace(tmp_path))
    calls = [
        ("put", "/api/edge/fs/file", {"path": "a.txt", "content": "x"}),
        ("post", "/api/edge/fs/mkdir", {"path": "d"}),
        ("post", "/api/edge/fs/move", {"path": "src/app.py", "to": "b.py"}),
        ("post", "/api/edge/fs/delete", {"path": "src/app.py"}),
        ("post", "/api/edge/fs/upload/start", {"path": "u.bin", "size": 1}),
    ]
    for method, url, body in calls:
        resp = getattr(client, method)(url, json=body)
        assert resp.status_code == 401, url
    assert client.get("/api/edge/fs/download", params={"path": "src/app.py"}).status_code == 401
    assert (tmp_path / "ws" / "src" / "app.py").exists()


def test_edit_roundtrip_with_conflict_check(tmp_path: Path) -> None:
    ws = _workspace(tmp_path)
    client = _client(ws)
    opened = client.get("/api/edge/file", params={"path": "src/app.py"}, headers=HEADERS).json()["data"]
    assert opened["binary"] is False and opened["mtime_ns"] > 0

    saved = client.put(
        "/api/edge/fs/file",
        json={"path": "src/app.py", "content": "print('new')\n", "base_mtime_ns": opened["mtime_ns"]},
        headers=HEADERS,
    )
    assert saved.status_code == 200
    assert (ws / "src" / "app.py").read_text(encoding="utf-8") == "print('new')\n"

    stale = client.put(
        "/api/edge/fs/file",
        json={"path": "src/app.py", "content": "lost", "base_mtime_ns": opened["mtime_ns"] - 1},
        headers=HEADERS,
    )
    assert stale.status_code == 409 and _code(stale) == "FILE_CHANGED"
    assert (ws / "src" / "app.py").read_text(encoding="utf-8") == "print('new')\n"

    created = client.put("/api/edge/fs/file", json={"path": "src/new.md", "content": "# hi", "create": True}, headers=HEADERS)
    assert created.status_code == 200
    again = client.put("/api/edge/fs/file", json={"path": "src/new.md", "content": "x", "create": True}, headers=HEADERS)
    assert again.status_code == 409 and _code(again) == "FILE_EXISTS"

    too_big = client.put("/api/edge/fs/file", json={"path": "big.txt", "content": "é" * 70_000}, headers=HEADERS)
    assert too_big.status_code == 413
    assert not (ws / "big.txt").exists()
    assert not [p for p in (ws / "src").iterdir() if p.name.startswith(".kd-upload-")]


def test_traversal_sensitive_protected_and_symlinks_are_refused(tmp_path: Path) -> None:
    ws = _workspace(tmp_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    client = _client(ws)

    for path in ("../escape.txt", "/etc/passwd"):
        resp = client.put("/api/edge/fs/file", json={"path": path, "content": "x"}, headers=HEADERS)
        assert resp.status_code == 403, path
    for path in (".env", ".git/config", "id.pem", ".kd-upload-abc.part"):
        resp = client.put("/api/edge/fs/file", json={"path": path, "content": "x"}, headers=HEADERS)
        assert resp.status_code == 403 and _code(resp) == "SENSITIVE_PATH_BLOCKED", path

    guard = client.put("/api/edge/fs/file", json={"path": ".kiro/hooks/guard.py", "content": "off"}, headers=HEADERS)
    assert guard.status_code == 403 and _code(guard) == "PROTECTED_PATH"
    assert (ws / ".kiro" / "hooks" / "guard.py").read_text(encoding="utf-8") == "# guard\n"
    assert client.post("/api/edge/fs/delete", json={"path": ".kiro/hooks/guard.py"}, headers=HEADERS).status_code == 403
    assert client.post("/api/edge/fs/move", json={"path": ".kiro/hooks/guard.py", "to": "g.py"}, headers=HEADERS).status_code == 403

    try:
        os.symlink(outside, ws / "link", target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks not available")
    resp = client.put("/api/edge/fs/file", json={"path": "link/x.txt", "content": "x"}, headers=HEADERS)
    assert resp.status_code == 403
    assert not (outside / "x.txt").exists()


def test_extra_body_fields_are_rejected(tmp_path: Path) -> None:
    client = _client(_workspace(tmp_path))
    resp = client.post("/api/edge/fs/mkdir", json={"path": "d", "owner": "root"}, headers=HEADERS)
    assert resp.status_code == 422


def test_mkdir_move_and_delete(tmp_path: Path) -> None:
    ws = _workspace(tmp_path)
    client = _client(ws)
    assert client.post("/api/edge/fs/mkdir", json={"path": "notes"}, headers=HEADERS).status_code == 201
    assert client.post("/api/edge/fs/mkdir", json={"path": "notes"}, headers=HEADERS).status_code == 409
    (ws / "notes" / "a.md").write_text("a", encoding="utf-8")

    moved = client.post("/api/edge/fs/move", json={"path": "notes", "to": "docs"}, headers=HEADERS)
    assert moved.status_code == 200 and (ws / "docs" / "a.md").exists()
    into_self = client.post("/api/edge/fs/move", json={"path": "docs", "to": "docs/inner"}, headers=HEADERS)
    assert into_self.status_code == 422

    assert client.post("/api/edge/fs/delete", json={"path": "docs/a.md"}, headers=HEADERS).status_code == 200
    assert client.post("/api/edge/fs/delete", json={"path": "docs"}, headers=HEADERS).status_code == 200
    assert not (ws / "docs").exists()
    assert client.post("/api/edge/fs/delete", json={"path": "docs"}, headers=HEADERS).status_code == 404


def test_large_protected_or_secret_holding_folders_cannot_be_deleted_or_moved(tmp_path: Path) -> None:
    ws = _workspace(tmp_path)
    big = ws / "apps"
    big.mkdir()
    for i in range(BULK_DELETE_MAX_FILES + 1):
        (big / f"f{i}.txt").write_text("x", encoding="utf-8")
    secret_dir = ws / "service"
    secret_dir.mkdir()
    (secret_dir / ".env").write_text("TOKEN=x", encoding="utf-8")
    client = _client(ws)

    for path in ("apps", ".kiro", ".kiro/hooks", "service", "."):
        resp = client.post("/api/edge/fs/delete", json={"path": path}, headers=HEADERS)
        assert resp.status_code == 403, path
        assert _code(resp) == "ACTION_BLOCKED", path
        assert "safety guardrail" in resp.json()["error"]["message"]
    moved = client.post("/api/edge/fs/move", json={"path": "apps", "to": "old-apps"}, headers=HEADERS)
    assert moved.status_code == 403 and _code(moved) == "ACTION_BLOCKED"
    assert len(list(big.iterdir())) == BULK_DELETE_MAX_FILES + 1
    assert (secret_dir / ".env").exists()


def _upload(client: TestClient, path: str, data: bytes, *, overwrite: bool = False, sha: str | None = None):
    start = client.post("/api/edge/fs/upload/start", json={"path": path, "size": len(data), "overwrite": overwrite}, headers=HEADERS)
    assert start.status_code == 201, start.text
    upload_id = start.json()["data"]["upload_id"]
    for offset in range(0, len(data), CHUNK_BYTES):
        chunk = base64.b64encode(data[offset : offset + CHUNK_BYTES]).decode()
        resp = client.post(f"/api/edge/fs/upload/{upload_id}", json={"offset": offset, "data": chunk}, headers=HEADERS)
        assert resp.status_code == 200, resp.text
    return client.post(
        f"/api/edge/fs/upload/{upload_id}/complete",
        json={"sha256": sha or hashlib.sha256(data).hexdigest()},
        headers=HEADERS,
    )


def test_chunked_upload_and_download_roundtrip(tmp_path: Path) -> None:
    ws = _workspace(tmp_path)
    client = _client(ws)
    data = os.urandom(CHUNK_BYTES * 3 + 1234)
    done = _upload(client, "src/blob.bin", data)
    assert done.status_code == 200
    assert (ws / "src" / "blob.bin").read_bytes() == data
    assert not [p for p in (ws / "src").iterdir() if p.name.startswith(".kd-upload-")]
    listed = client.get("/api/edge/files", params={"path": "src"}, headers=HEADERS).json()["data"]["entries"]
    assert not [e for e in listed if e["name"].startswith(".kd-upload-")]

    got = b""
    offset = 0
    while True:
        chunk = client.get("/api/edge/fs/download", params={"path": "src/blob.bin", "offset": offset}, headers=HEADERS).json()["data"]
        got += base64.b64decode(chunk["data"])
        offset = chunk["offset"] + len(base64.b64decode(chunk["data"]))
        if chunk["eof"]:
            break
    assert got == data

    exists = client.post("/api/edge/fs/upload/start", json={"path": "src/blob.bin", "size": 3}, headers=HEADERS)
    assert exists.status_code == 409 and _code(exists) == "FILE_EXISTS"
    assert _upload(client, "src/blob.bin", b"new", overwrite=True).status_code == 200
    assert (ws / "src" / "blob.bin").read_bytes() == b"new"


def test_upload_rejects_wrong_offset_checksum_and_size(tmp_path: Path) -> None:
    ws = _workspace(tmp_path)
    client = _client(ws)
    start = client.post("/api/edge/fs/upload/start", json={"path": "x.bin", "size": 4}, headers=HEADERS).json()["data"]
    upload_id = start["upload_id"]
    skipped = client.post(f"/api/edge/fs/upload/{upload_id}", json={"offset": 2, "data": base64.b64encode(b"ab").decode()}, headers=HEADERS)
    assert skipped.status_code == 409 and _code(skipped) == "UPLOAD_OFFSET_MISMATCH"
    over = client.post(f"/api/edge/fs/upload/{upload_id}", json={"offset": 0, "data": base64.b64encode(b"abcdef").decode()}, headers=HEADERS)
    assert over.status_code == 413
    early = client.post(f"/api/edge/fs/upload/{upload_id}/complete", json={}, headers=HEADERS)
    assert early.status_code == 409 and _code(early) == "UPLOAD_INCOMPLETE"
    bad_b64 = client.post(f"/api/edge/fs/upload/{upload_id}", json={"offset": 0, "data": "@@@"}, headers=HEADERS)
    assert bad_b64.status_code == 422

    damaged = _upload(client, "y.bin", b"data", sha="0" * 64)
    assert damaged.status_code == 422 and _code(damaged) == "UPLOAD_CHECKSUM_MISMATCH"
    assert not (ws / "y.bin").exists()

    aborted = client.delete(f"/api/edge/fs/upload/{upload_id}", headers=HEADERS)
    assert aborted.status_code == 200
    assert not [p for p in ws.iterdir() if p.name.startswith(".kd-upload-")]
    assert client.post(f"/api/edge/fs/upload/{'0' * 32}/complete", json={}, headers=HEADERS).status_code == 404
    huge = client.post("/api/edge/fs/upload/start", json={"path": "huge.bin", "size": 200 * 1024 * 1024}, headers=HEADERS)
    assert huge.status_code == 422


@pytest.mark.parametrize(
    "command",
    ["rm -r apps", "rm -R apps", "rm --recursive apps", "find . -name '*.py' -delete", "find apps -exec rm {} +", "git clean -fdx", "python -c 'import shutil; shutil.rmtree(\"apps\")'"],
)
def test_chat_guardrails_block_bulk_deletes(command: str) -> None:
    verdict = evaluate_action("shell", command)
    assert verdict.risk == RiskLevel.BLOCKED
    assert verdict.matched_rule in {"bulk_delete", "recursive_force_delete", "root_recursive_delete"}


def test_single_file_delete_still_needs_approval_not_blocked() -> None:
    assert evaluate_action("shell", "rm notes.txt").risk == RiskLevel.REQUIRES_APPROVAL
    assert evaluate_action("shell", "rm -f build.log").risk == RiskLevel.REQUIRES_APPROVAL

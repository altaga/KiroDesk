"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { type ChangeEvent, type DragEvent, useCallback, useEffect, useRef, useState } from "react";

import { boardHeaders } from "@/lib/board";

/**
 * Workspace file explorer on the board: browse, open and (for owners) edit, create, rename, delete,
 * upload and download. Uploads and downloads travel in 128 KB chunks, so a file of any size (up to
 * 100 MB) crosses the relay in small messages. The board refuses large or protected folder deletes.
 */

const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };
const MAX_EDIT_BYTES = 131_072;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

interface Entry {
  name: string;
  path: string;
  type: "dir" | "file";
  size_bytes: number | null;
}

interface OpenedFile {
  path: string;
  size_bytes: number;
  mtime_ns: number;
  binary: boolean;
  content: string;
}

interface UploadRow {
  name: string;
  sent: number;
  total: number;
  state: "sending" | "done" | "failed";
  message?: string;
}

type Notice = { ok: boolean; text: string } | null;

async function getJson<T>(path: string): Promise<ApiEnvelope<T>> {
  const res = await fetch(`/api/desk/${path}`, { cache: "no-store", headers: boardHeaders() }).catch(() => null);
  if (res?.status === 401) window.location.assign("/login");
  return ((await res?.json().catch(() => null)) ?? { ok: false, meta: { request_id: "" } }) as ApiEnvelope<T>;
}

async function sendJson<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<ApiEnvelope<T>> {
  const res = await fetch(`/api/desk/${path}`, {
    method,
    headers: { ...HEADERS, ...boardHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  if (res?.status === 401) window.location.assign("/login");
  return ((await res?.json().catch(() => null)) ?? { ok: false, meta: { request_id: "" } }) as ApiEnvelope<T>;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function parentOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.length ? parts.join("/") : ".";
}

function join(dir: string, name: string): string {
  return dir === "." || dir === "" ? name : `${dir}/${name}`;
}

function fmtSize(bytes: number | null): string {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FileExplorer({ canEdit }: { canEdit: boolean }) {
  const [dir, setDir] = useState(".");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<OpenedFile | null>(null);
  const [draft, setDraft] = useState("");
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const dirty = opened !== null && !opened.binary && draft !== opened.content;
  const editable = canEdit && opened !== null && !opened.binary && opened.size_bytes <= MAX_EDIT_BYTES;

  const load = useCallback(async (path: string) => {
    const res = await getJson<{ path: string; entries: Entry[] }>(`edge/files?path=${encodeURIComponent(path)}`);
    if (!res.ok || !res.data) {
      setNotice({ ok: false, text: res.error?.message ?? "Could not list this folder." });
      return;
    }
    setDir(res.data.path);
    setEntries(res.data.entries);
  }, []);

  useEffect(() => {
    void load(".");
  }, [load]);

  function leaveEditor(): boolean {
    if (dirty && !window.confirm("Discard your unsaved changes?")) return false;
    setOpened(null);
    return true;
  }

  async function openDir(path: string) {
    if (!leaveEditor()) return;
    setNotice(null);
    await load(path);
  }

  async function openFile(entry: Entry) {
    if (!leaveEditor()) return;
    setNotice(null);
    if ((entry.size_bytes ?? 0) > MAX_EDIT_BYTES) {
      setNotice({ ok: true, text: `${entry.name} is ${fmtSize(entry.size_bytes)}: too big to open here${canEdit ? ", but you can download it" : ""}.` });
      return;
    }
    const res = await getJson<OpenedFile>(`edge/file?path=${encodeURIComponent(entry.path)}`);
    if (!res.ok || !res.data) {
      setNotice({ ok: false, text: res.error?.message ?? "Could not open this file." });
      return;
    }
    setOpened(res.data);
    setDraft(res.data.content);
  }

  async function run(action: () => Promise<ApiEnvelope<unknown>>, done: string, reload = true): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    const res = await action();
    setBusy(false);
    if (!res.ok) {
      setNotice({ ok: false, text: res.error?.message ?? "The board refused this action." });
      return false;
    }
    setNotice({ ok: true, text: done });
    if (reload) await load(dir);
    return true;
  }

  async function save() {
    if (!opened) return;
    const ok = await run(
      () => sendJson("PUT", "edge/fs/file", { path: opened.path, content: draft, base_mtime_ns: opened.mtime_ns }),
      `Saved ${opened.path}.`,
    );
    if (ok) {
      const fresh = await getJson<OpenedFile>(`edge/file?path=${encodeURIComponent(opened.path)}`);
      if (fresh.ok && fresh.data) {
        setOpened(fresh.data);
        setDraft(fresh.data.content);
      }
    }
  }

  async function newFile() {
    const name = window.prompt("New file name (for example notes.md)")?.trim();
    if (!name) return;
    const path = join(dir, name);
    if (await run(() => sendJson("PUT", "edge/fs/file", { path, content: "", create: true }), `Created ${path}.`)) {
      const res = await getJson<OpenedFile>(`edge/file?path=${encodeURIComponent(path)}`);
      if (res.ok && res.data) {
        setOpened(res.data);
        setDraft("");
      }
    }
  }

  async function newFolder() {
    const name = window.prompt("New folder name")?.trim();
    if (!name) return;
    await run(() => sendJson("POST", "edge/fs/mkdir", { path: join(dir, name) }), `Created ${join(dir, name)}/.`);
  }

  async function rename(entry: Entry) {
    const name = window.prompt(`Rename ${entry.name} to`, entry.name)?.trim();
    if (!name || name === entry.name) return;
    const to = join(parentOf(entry.path), name);
    if (await run(() => sendJson("POST", "edge/fs/move", { path: entry.path, to }), `Renamed to ${name}.`)) {
      if (opened?.path === entry.path) setOpened(null);
    }
  }

  async function remove(entry: Entry) {
    const what = entry.type === "dir" ? `the folder ${entry.name} and everything in it` : entry.name;
    if (!window.confirm(`Delete ${what}? This cannot be undone.`)) return;
    if (await run(() => sendJson("POST", "edge/fs/delete", { path: entry.path }), `Deleted ${entry.name}.`)) {
      if (opened && (opened.path === entry.path || opened.path.startsWith(`${entry.path}/`))) setOpened(null);
    }
  }

  async function download(entry: Entry) {
    setBusy(true);
    setNotice(null);
    const parts: Uint8Array[] = [];
    let offset = 0;
    for (;;) {
      const res = await getJson<{ data: string; eof: boolean; size_bytes: number }>(
        `edge/fs/download?path=${encodeURIComponent(entry.path)}&offset=${offset}`,
      );
      if (!res.ok || !res.data) {
        setBusy(false);
        setNotice({ ok: false, text: res.error?.message ?? "Download failed." });
        return;
      }
      const bytes = fromBase64(res.data.data);
      parts.push(bytes);
      offset += bytes.length;
      setNotice({ ok: true, text: `Downloading ${entry.name}: ${fmtSize(offset)} of ${fmtSize(res.data.size_bytes)}` });
      if (res.data.eof || bytes.length === 0) break;
    }
    setBusy(false);
    const url = URL.createObjectURL(new Blob(parts as BlobPart[]));
    const a = document.createElement("a");
    a.href = url;
    a.download = entry.name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setNotice({ ok: true, text: `Downloaded ${entry.name}.` });
  }

  function patchUpload(index: number, patch: Partial<UploadRow>) {
    setUploads((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function uploadOne(file: File, index: number) {
    if (file.size > MAX_UPLOAD_BYTES) {
      patchUpload(index, { state: "failed", message: "larger than 100 MB" });
      return;
    }
    const path = join(dir, file.name);
    let start = await sendJson<{ upload_id: string; chunk_bytes: number }>("POST", "edge/fs/upload/start", { path, size: file.size });
    if (!start.ok && start.error?.code === "FILE_EXISTS") {
      if (!window.confirm(`${file.name} already exists. Replace it?`)) {
        patchUpload(index, { state: "failed", message: "skipped" });
        return;
      }
      start = await sendJson("POST", "edge/fs/upload/start", { path, size: file.size, overwrite: true });
    }
    if (!start.ok || !start.data) {
      patchUpload(index, { state: "failed", message: start.error?.message ?? "refused" });
      return;
    }
    const { upload_id: id, chunk_bytes: chunk } = start.data;
    for (let offset = 0; offset < file.size; offset += chunk) {
      const bytes = new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer());
      const res = await sendJson("POST", `edge/fs/upload/${id}`, { offset, data: toBase64(bytes) });
      if (!res.ok) {
        await sendJson("DELETE", `edge/fs/upload/${id}`);
        patchUpload(index, { state: "failed", message: res.error?.message ?? "interrupted" });
        return;
      }
      patchUpload(index, { sent: Math.min(file.size, offset + bytes.length) });
    }
    const done = await sendJson("POST", `edge/fs/upload/${id}/complete`, { sha256: await sha256Hex(file) });
    patchUpload(index, done.ok ? { state: "done", sent: file.size } : { state: "failed", message: done.error?.message ?? "not saved" });
  }

  async function uploadFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setNotice(null);
    const base = uploads.length;
    setUploads((rows) => [...rows, ...list.map((f) => ({ name: f.name, sent: 0, total: f.size, state: "sending" as const }))]);
    setBusy(true);
    for (const [i, file] of list.entries()) await uploadOne(file, base + i);
    setBusy(false);
    await load(dir);
  }

  function onPick(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files) void uploadFiles(e.target.files);
    e.target.value = "";
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (canEdit && e.dataTransfer.files.length) void uploadFiles(e.dataTransfer.files);
  }

  return (
    <>
      <header>
        <h3>Files</h3>
        <span>/{dir === "." ? "" : dir}</span>
      </header>

      {canEdit && (
        <div className="kd-fx-toolbar" role="toolbar" aria-label="File actions">
          <button type="button" className="kd-btn" disabled={busy} onClick={() => void newFile()}>
            New file
          </button>
          <button type="button" className="kd-btn" disabled={busy} onClick={() => void newFolder()}>
            New folder
          </button>
          <button type="button" className="kd-btn" disabled={busy} onClick={() => fileInput.current?.click()}>
            Upload
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={onPick} />
        </div>
      )}

      {notice && (
        <p className={notice.ok ? "kd-empty-note" : "kd-error"} role={notice.ok ? "status" : "alert"}>
          {notice.text}
        </p>
      )}

      <div
        className="kd-tree-group kd-fx-list"
        data-dragging={dragging ? "true" : undefined}
        onDragOver={(e) => {
          if (!canEdit) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <button type="button" className="kd-link-btn" disabled={dir === "." || busy} onClick={() => void openDir(parentOf(dir))}>
          ↑ Up
        </button>
        {entries === null ? (
          <p className="kd-empty-note">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="kd-empty-note">{canEdit ? "Empty folder. Drop files here to upload." : "Empty folder."}</p>
        ) : (
          <ul>
            {entries.map((entry) => (
              <li key={entry.path} className="kd-fx-row" aria-current={opened?.path === entry.path ? "true" : undefined}>
                <button
                  type="button"
                  className="kd-fx-name"
                  disabled={busy}
                  onClick={() => void (entry.type === "dir" ? openDir(entry.path) : openFile(entry))}
                >
                  {entry.type === "dir" ? `${entry.name}/` : entry.name}
                  {entry.type === "file" && <span className="kd-fx-size">{fmtSize(entry.size_bytes)}</span>}
                </button>
                {canEdit && (
                  <span className="kd-fx-actions">
                    {entry.type === "file" && (
                      <button type="button" className="kd-link-btn" disabled={busy} onClick={() => void download(entry)} aria-label={`Download ${entry.name}`}>
                        Download
                      </button>
                    )}
                    <button type="button" className="kd-link-btn" disabled={busy} onClick={() => void rename(entry)} aria-label={`Rename ${entry.name}`}>
                      Rename
                    </button>
                    <button type="button" className="kd-link-btn kd-fx-danger" disabled={busy} onClick={() => void remove(entry)} aria-label={`Delete ${entry.name}`}>
                      Delete
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {canEdit && entries !== null && entries.length > 0 && <p className="kd-fx-hint">Drop files here to upload them to /{dir === "." ? "" : dir}</p>}
      </div>

      {uploads.length > 0 && (
        <ul className="kd-fx-uploads" aria-label="Uploads">
          {uploads.map((u, i) => (
            <li key={`${u.name}-${i}`} data-state={u.state}>
              <span>{u.name}</span>
              <span>
                {u.state === "sending" && `${u.total ? Math.floor((u.sent / u.total) * 100) : 100}%`}
                {u.state === "done" && "uploaded"}
                {u.state === "failed" && `failed: ${u.message ?? ""}`}
              </span>
            </li>
          ))}
          {!busy && (
            <li>
              <button type="button" className="kd-link-btn" onClick={() => setUploads([])}>
                Clear list
              </button>
            </li>
          )}
        </ul>
      )}

      {opened && (
        <div className="kd-viewer">
          <header>
            <code>
              {opened.path}
              {dirty ? " · unsaved" : ""}
            </code>
            <span className="kd-fx-actions">
              {editable && (
                <button type="button" className="kd-btn kd-btn--primary" disabled={busy || !dirty} onClick={() => void save()}>
                  Save
                </button>
              )}
              <button type="button" className="kd-link-btn" onClick={() => leaveEditor()}>
                Close
              </button>
            </span>
          </header>
          {opened.binary ? (
            <p className="kd-empty-note">Binary file ({fmtSize(opened.size_bytes)}). {canEdit ? "Use Download to get it." : ""}</p>
          ) : editable ? (
            <textarea
              className="kd-code kd-fx-editor"
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  if (dirty && !busy) void save();
                }
              }}
              aria-label={`Contents of ${opened.path}`}
            />
          ) : (
            <pre className="kd-code">{opened.content}</pre>
          )}
        </div>
      )}
    </>
  );
}

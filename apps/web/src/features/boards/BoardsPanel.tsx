"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { FormEvent, useRef, useState } from "react";

export interface Board {
  id: string;
  name: string;
  arch: string;
  last_seen_at: string | null;
  online: boolean;
  pairing_open: number;
}

interface Pairing {
  boardName: string;
  code: string;
  expiresInMinutes: number;
}

const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

interface Member {
  id: string;
  email: string;
  role: string;
  status: string;
}

/** Owner-only list of members with a checkbox each: checked members may use this board. */
function BoardAccess({ boardId }: { boardId: string }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [assigned, setAssigned] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  async function load() {
    setError(null);
    const [usersRes, accessRes] = await Promise.all([
      fetch("/api/auth/users", { headers: HEADERS }),
      fetch(`/api/boards/${boardId}/members`, { headers: HEADERS }),
    ]);
    const users = (await usersRes.json().catch(() => null)) as ApiEnvelope<{ users: Member[] }> | null;
    const access = (await accessRes.json().catch(() => null)) as ApiEnvelope<{ user_ids: string[] }> | null;
    if (!users?.ok || !users.data || !access?.ok || !access.data) {
      setError("Could not load board access.");
      return;
    }
    setMembers(users.data.users.filter((u) => u.role !== "owner"));
    setAssigned(new Set(access.data.user_ids));
  }

  async function toggle(userId: string, next: boolean) {
    setSaving(userId);
    setError(null);
    const res = await fetch(`/api/boards/${boardId}/members`, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ user_id: userId, assigned: next }),
    });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    setSaving(null);
    if (!json?.ok) {
      setError(json?.error?.message ?? "Could not change board access.");
      return;
    }
    setAssigned((prev) => {
      const copy = new Set(prev);
      if (next) copy.add(userId);
      else copy.delete(userId);
      return copy;
    });
  }

  if (members === null) {
    return (
      <div className="chat-actions">
        <button type="button" className="btn btn--subtle" onClick={() => void load()}>
          Access
        </button>
        {error && <span className="kv-label" role="status">{error}</span>}
      </div>
    );
  }

  return (
    <fieldset className="field-group" aria-label="Members who can use this board">
      <legend className="kv-label">Members who can use this board (owners can use every board)</legend>
      {members.length === 0 && <p className="kv-label">No members yet. Invite someone first.</p>}
      {members.map((member) => (
        <label key={member.id} className="check-row">
          <input
            type="checkbox"
            checked={assigned.has(member.id)}
            disabled={saving === member.id || member.status !== "active"}
            onChange={(e) => void toggle(member.id, e.target.checked)}
          />
          <span>
            {member.email}
            {member.status !== "active" ? " (disabled)" : ""}
          </span>
        </label>
      ))}
      {error && (
        <p className="kv-label" role="status">
          {error}
        </p>
      )}
    </fieldset>
  );
}

export function BoardsPanel({
  boards,
  selected,
  cloudUrl,
  isOwner,
  disabled,
  onSelect,
  onChanged,
  onAddBoard,
}: {
  boards: Board[];
  selected: string | null;
  cloudUrl: string | null;
  isOwner: boolean;
  disabled: boolean;
  onSelect: (id: string) => void;
  onChanged: () => void;
  /** Opens the full add-a-board onboarding. */
  onAddBoard: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function openDialog() {
    setName("");
    setPairing(null);
    setNotice(null);
    dialogRef.current?.showModal();
  }

  async function createBoard(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    const res = await fetch("/api/boards", { method: "POST", headers: HEADERS, body: JSON.stringify({ name }) });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<{
      board: { id: string; name: string };
      pairing: { code: string; expires_in_minutes: number };
    }> | null;
    setBusy(false);
    if (!json?.ok || !json.data) {
      setNotice(json?.error?.message ?? "Could not add the board.");
      return;
    }
    setPairing({
      boardName: json.data.board.name,
      code: json.data.pairing.code,
      expiresInMinutes: json.data.pairing.expires_in_minutes,
    });
    onChanged();
  }

  async function newCode(board: Board) {
    setBusy(true);
    setNotice(null);
    const res = await fetch(`/api/boards/${board.id}/code`, { method: "POST", headers: HEADERS, body: "{}" });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<{
      pairing: { code: string; expires_in_minutes: number };
    }> | null;
    setBusy(false);
    if (!json?.ok || !json.data) {
      setNotice(json?.error?.message ?? "Could not create a pairing code.");
      return;
    }
    setPairing({
      boardName: board.name,
      code: json.data.pairing.code,
      expiresInMinutes: json.data.pairing.expires_in_minutes,
    });
    dialogRef.current?.showModal();
    onChanged();
  }

  async function removeBoard(board: Board) {
    if (!window.confirm(`Remove board “${board.name}”? Its agent will be disconnected.`)) return;
    const res = await fetch(`/api/boards/${board.id}`, { method: "DELETE", headers: HEADERS });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    if (!json?.ok) window.alert(json?.error?.message ?? "Could not remove the board.");
    onChanged();
  }

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} copied.`);
    } catch {
      setNotice("Copy failed — select the text and copy it manually.");
    }
  }

  const command = pairing
    ? `python desk_agent.py --pair ${pairing.code} --cloud-url ${cloudUrl ?? "<control-plane-url>"} --name "${pairing.boardName}"`
    : "";

  return (
    <section className="panel-section" aria-label="Boards">
      <div className="mode-bar">
        <h2 className="panel-heading" style={{ margin: 0 }}>
          Boards
        </h2>
        {isOwner && (
          <button type="button" className="btn btn--subtle" onClick={onAddBoard}>
            Add board
          </button>
        )}
      </div>

      {boards.length === 0 ? (
        <p className="kv-label">No boards yet. {isOwner ? "Add one to connect an edge node." : "Ask the owner to add one."}</p>
      ) : (
        <ul className="chat-list" role="radiogroup" aria-label="Active board">
          {boards.map((board) => (
            <li key={board.id} className="chat-row" aria-current={board.id === selected ? "true" : undefined}>
              <label className="check-row board-pick">
                <input
                  type="radio"
                  name="active-board"
                  checked={board.id === selected}
                  disabled={disabled}
                  onChange={() => onSelect(board.id)}
                />
                <span className="chat-title" title={board.name}>
                  {board.name}
                </span>
                <span className={`stat-pill ${board.online ? "stat-pill--ok" : "stat-pill--err"}`}>
                  {board.online ? "ONLINE" : board.pairing_open ? "PAIRING" : "OFFLINE"}
                </span>
              </label>
              <details className="kd-board-details">
                <summary>Details</summary>
                <div className="kv-label">
                  {board.arch}
                  {board.last_seen_at ? ` · last seen ${board.last_seen_at.replace("T", " ").slice(0, 16)} UTC` : " · never connected"}
                </div>
                {isOwner && (
                  <div className="chat-actions">
                    <button type="button" className="btn btn--subtle" disabled={busy} onClick={() => void newCode(board)}>
                      New code
                    </button>
                    <button type="button" className="btn btn--subtle" onClick={() => void removeBoard(board)}>
                      Remove
                    </button>
                  </div>
                )}
                {isOwner && <BoardAccess boardId={board.id} />}
              </details>
            </li>
          ))}
        </ul>
      )}

      <dialog ref={dialogRef} className="team-dialog" aria-labelledby="board-title">
        <div className="mode-bar">
          <h2 id="board-title" className="panel-heading" style={{ margin: 0 }}>
            {pairing ? `Pair “${pairing.boardName}”` : "Add a board"}
          </h2>
          <button type="button" className="btn btn--subtle" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>

        {!pairing ? (
          <form className="auth-form" onSubmit={(e) => void createBoard(e)}>
            <div className="field-group">
              <label htmlFor="board-name" className="kv-label">
                Board name
              </label>
              <input
                id="board-name"
                className="input"
                required
                maxLength={64}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <button type="submit" className="btn btn--primary" disabled={busy || !name.trim()}>
              Create board
            </button>
          </form>
        ) : (
          <div className="auth-form">
            <p className="kv-label">
              Single-use code (expires in {pairing.expiresInMinutes} min). Run on the Linux board:
            </p>
            <div className="invite-box">
              <code className="mono">{pairing.code}</code>
              <button type="button" className="btn btn--subtle" onClick={() => void copy(pairing.code, "Code")}>
                Copy code
              </button>
            </div>
            <pre className="code-viewer">{command}</pre>
            <button type="button" className="btn btn--subtle" onClick={() => void copy(command, "Command")}>
              Copy command
            </button>
            <pre className="code-viewer">sudo systemctl restart kirodesk-agent</pre>
          </div>
        )}

        {notice && (
          <div role="status" className="alert-inline">
            {notice}
          </div>
        )}
      </dialog>
    </section>
  );
}

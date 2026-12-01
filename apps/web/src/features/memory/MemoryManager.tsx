"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { FormEvent, useRef, useState, type ReactNode } from "react";

import { boardHeaders, withProject } from "@/lib/board";

interface Memory {
  id: string;
  title?: string;
  summary?: string;
  memoryType?: string;
  scopes?: string[];
}

type Mode = "read_write" | "read_only" | "disabled";

const MODES: Array<{ id: Mode; label: string; hint: string }> = [
  { id: "disabled", label: "Off", hint: "Kiro starts every session without memories." },
  { id: "read_only", label: "Use only", hint: "Kiro reads memories you added but never writes new ones." },
  { id: "read_write", label: "Use and learn", hint: "Kiro reads memories and may add new ones as it works." },
];

const TYPE_LABEL: Record<string, string> = { USER_PREFERENCE: "Preference", SEMANTIC: "Fact" };
const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

export function MemoryManager({
  isOwner,
  triggerClassName = "btn btn--subtle",
  label = "Memory",
}: {
  isOwner: boolean;
  triggerClassName?: string;
  label?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [mode, setMode] = useState<Mode>("disabled");
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(false);
  // Set when the list could not be read, so an outage never looks like an empty memory.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState({ memory_type: "USER_PREFERENCE", scope: "global", title: "", summary: "", content: "" });
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    setLoadError(null);
    const res = await fetch(withProject("/api/desk/kiro/memory"), { cache: "no-store", headers: boardHeaders() }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as ApiEnvelope<{ available: boolean; mode: Mode; memories: Memory[] }> | null;
    setLoading(false);
    if (!json?.ok || !json.data) {
      setMemories([]);
      setLoadError(json?.error?.message ?? "Could not read Kiro’s memory.");
      return;
    }
    setAvailable(json.data.available);
    setMode(json.data.mode);
    setMemories(json.data.memories);
  }

  function open() {
    setNotice(null);
    dialogRef.current?.showModal();
    void load();
  }

  async function send(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    const res = await fetch(withProject(`/api/desk/kiro/${path}`), {
      method,
      headers: { ...HEADERS, ...boardHeaders() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    setBusy(false);
    if (!json?.ok) {
      setNotice({ ok: false, text: json?.error?.message ?? "That did not work. Try again." });
      return false;
    }
    return true;
  }

  async function changeMode(next: Mode) {
    if (await send("PUT", "memory/mode", { mode: next })) {
      setMode(next);
      setNotice({ ok: true, text: "Saved. New chats follow this setting." });
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (await send("POST", "memory", form)) {
      setForm({ ...form, title: "", summary: "", content: "" });
      setNotice({ ok: true, text: "Remembered." });
      await load();
    }
  }

  async function forget(m: Memory) {
    if (!window.confirm(`Forget “${m.title ?? m.id}”? This cannot be undone.`)) return;
    if (await send("DELETE", `memory/${encodeURIComponent(m.id)}`)) await load();
  }

  return (
    <>
      <button type="button" className={triggerClassName} onClick={open}>
        {label}
      </button>

      <dialog ref={dialogRef} className="team-dialog agents-dialog" aria-labelledby="memory-title">
        <div className="mode-bar">
          <h2 id="memory-title" className="panel-heading">
            Memory
          </h2>
          <button type="button" className="btn btn--subtle" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>
        <p className="kv-label">
          Cross-chat project preferences and facts.{isOwner ? "" : " Read-only for members."}
        </p>

        {!available ? (
          <p className="kv-label">Kiro is not installed on this board, so memory is unavailable.</p>
        ) : (
          <>
            <div className="kd-mode-row" role="radiogroup" aria-label="How Kiro uses memory">
              {MODES.map((m) => (
                <label key={m.id} className="kd-mode" data-active={mode === m.id}>
                  <input
                    type="radio"
                    name="memory-mode"
                    checked={mode === m.id}
                    disabled={!isOwner || busy || loading || loadError !== null}
                    onChange={() => void changeMode(m.id)}
                  />
                  <strong>{m.label}</strong>
                  <span>{m.hint}</span>
                </label>
              ))}
            </div>

            <ul className="team-list">
              {loading && <li className="kv-label">Loading…</li>}
              {!loading && loadError && (
                <li className="alert-inline kd-alert-bad" role="alert">
                  {loadError}{" "}
                  <button type="button" className="btn btn--subtle" onClick={() => void load()}>
                    Retry
                  </button>
                </li>
              )}
              {!loading && !loadError && memories.length === 0 && (
                <li className="kv-label">Nothing remembered yet.{isOwner ? " Add one below." : ""}</li>
              )}
              {memories.map((m) => (
                <li key={m.id} className="team-row">
                  <div>
                    <div>{m.title ?? m.id}</div>
                    <div className="kv-label">
                      {TYPE_LABEL[m.memoryType ?? ""] ?? "Memory"} · {(m.scopes ?? []).join(", ") || "Global"}
                      {m.summary ? ` · ${m.summary}` : ""}
                    </div>
                  </div>
                  {isOwner && (
                    <button type="button" className="btn btn--subtle" onClick={() => void forget(m)}>
                      Forget
                    </button>
                  )}
                </li>
              ))}
            </ul>

            {isOwner && (
              <form className="auth-form" onSubmit={(e) => void add(e)}>
                <h3 className="panel-heading">Add a memory</h3>
                <div className="kd-templates" role="group" aria-label="Examples">
                  <span className="kv-label">Examples</span>
                  <button
                    type="button"
                    className="btn btn--subtle"
                    onClick={() =>
                      setForm({
                        memory_type: "USER_PREFERENCE",
                        scope: "global",
                        title: "answer-style",
                        summary: "Short, concrete answers",
                        content: "Prefer short, concrete answers. Lead with the result, then the detail.",
                      })
                    }
                  >
                    Answer style
                  </button>
                  <button
                    type="button"
                    className="btn btn--subtle"
                    onClick={() =>
                      setForm({
                        memory_type: "SEMANTIC",
                        scope: "workspace",
                        title: "board-role",
                        summary: "What this board does",
                        content: "This board is an edge node that runs the KiroDesk API and relay agent.",
                      })
                    }
                  >
                    Fact about this project
                  </button>
                </div>
                <div className="field-group">
                  <label htmlFor="mem-type" className="kv-label">
                    Kind
                  </label>
                  <select id="mem-type" className="select" value={form.memory_type} onChange={(e) => setForm({ ...form, memory_type: e.target.value })}>
                    <option value="USER_PREFERENCE">Preference (how you like things done)</option>
                    <option value="SEMANTIC">Fact (something true about the project)</option>
                  </select>
                </div>
                <div className="field-group">
                  <label htmlFor="mem-scope" className="kv-label">
                    Applies to
                  </label>
                  <select id="mem-scope" className="select" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
                    <option value="global">Everything on this board</option>
                    <option value="workspace">Only the selected project</option>
                  </select>
                </div>
                <div className="field-group">
                  <label htmlFor="mem-title" className="kv-label">
                    Short name (letters, digits and dashes; spaces become dashes)
                  </label>
                  <input
                    id="mem-title"
                    className="input mono"
                    required
                    maxLength={120}
                    pattern="[A-Za-z0-9\-]{1,120}"
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value.replace(/\s+/g, "-").replace(/[^A-Za-z0-9-]/g, "") })}
                  />
                </div>
                <div className="field-group">
                  <label htmlFor="mem-summary" className="kv-label">
                    One-line summary
                  </label>
                  <input id="mem-summary" className="input" required maxLength={300} value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} />
                </div>
                <div className="field-group">
                  <label htmlFor="mem-content" className="kv-label">
                    What to remember
                  </label>
                  <textarea
                    id="mem-content"
                    className="prompt-input"
                    rows={4}
                    required
                    maxLength={4000}
                    value={form.content}
                    onChange={(e) => setForm({ ...form, content: e.target.value })}
                  />
                </div>
                <p className="kv-label">Never store secrets, tokens or keys.</p>
                <button type="submit" className="btn btn--primary" disabled={busy || !form.title || !form.summary || !form.content}>
                  Remember
                </button>
              </form>
            )}
          </>
        )}

        {notice && (
          <div role="status" className={notice.ok ? "alert-inline" : "alert-inline kd-alert-bad"}>
            {notice.text}
          </div>
        )}
      </dialog>
    </>
  );
}

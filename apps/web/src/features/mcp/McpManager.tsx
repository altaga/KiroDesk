"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { FormEvent, useRef, useState, type ReactNode } from "react";

import { boardHeaders, withProject } from "@/lib/board";

interface Server {
  name: string;
  kind: "local" | "remote";
  runs: string;
  disabled: boolean;
}

const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

export function McpManager({
  isOwner,
  onChanged,
  triggerClassName = "btn btn--subtle",
  label = "Tool servers",
}: {
  isOwner: boolean;
  onChanged: () => void;
  triggerClassName?: string;
  label?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [servers, setServers] = useState<Server[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState({ name: "", url: "" });
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    const res = await fetch(withProject("/api/desk/kiro/mcp/servers"), { cache: "no-store", headers: boardHeaders() });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<{ servers: Server[] }> | null;
    setLoading(false);
    if (!json?.ok || !json.data) {
      setNotice({ ok: false, text: json?.error?.message ?? "Could not read the tool servers." });
      return;
    }
    setServers(json.data.servers);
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

  async function toggle(s: Server) {
    if (s.name === "board" && !s.disabled && !window.confirm("Turning off “board” removes Kiro’s live view of this board in new chats. Continue?")) return;
    if (await send("PUT", `mcp/servers/${encodeURIComponent(s.name)}`, { disabled: !s.disabled })) {
      setNotice({ ok: true, text: `${s.name} is now ${s.disabled ? "on" : "off"}. New chats pick this up.` });
      await load();
      onChanged();
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (await send("POST", "mcp/servers", form)) {
      setForm({ name: "", url: "" });
      setNotice({ ok: true, text: "Server added. Turn it on for a chat from the + menu." });
      await load();
      onChanged();
    }
  }

  async function remove(s: Server) {
    if (!window.confirm(`Remove “${s.name}”? This cannot be undone.`)) return;
    if (await send("DELETE", `mcp/servers/${encodeURIComponent(s.name)}`)) {
      await load();
      onChanged();
    }
  }

  return (
    <>
      <button
        type="button"
        className={triggerClassName}
        onClick={() => {
          setNotice(null);
          dialogRef.current?.showModal();
          void load();
        }}
      >
        {label}
      </button>

      <dialog ref={dialogRef} className="team-dialog agents-dialog" aria-labelledby="mcp-title">
        <div className="mode-bar">
          <h2 id="mcp-title" className="panel-heading">
            Tool servers
          </h2>
          <button type="button" className="btn btn--subtle" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>
        <p className="kv-label">
          MCP servers active in this project.{isOwner ? "" : " Read-only for members."}
        </p>

        <ul className="team-list">
          {loading && <li className="kv-label">Loading…</li>}
          {!loading && servers.length === 0 && <li className="kv-label">No tool servers are configured for this project.</li>}
          {servers.map((s) => (
            <li key={s.name} className="team-row">
              <div>
                <div className="mono">{s.name}</div>
                <div className="kv-label">
                  {s.kind === "local" ? `Runs on the board (${s.runs})` : `Remote, connects to ${s.runs}`} · {s.disabled ? "off" : "on"}
                </div>
              </div>
              {isOwner && (
                <div className="chat-actions">
                  <button type="button" className="btn btn--subtle" disabled={busy} onClick={() => void toggle(s)}>
                    {s.disabled ? "Turn on" : "Turn off"}
                  </button>
                  {s.kind === "remote" && (
                    <button type="button" className="btn btn--subtle" disabled={busy} onClick={() => void remove(s)}>
                      Remove
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>

        {isOwner && (
          <form className="auth-form" onSubmit={(e) => void add(e)}>
            <h3 className="panel-heading">Add remote server</h3>
            <p className="kv-label">Public https:// endpoints without embedded keys.</p>
            <div className="field-group">
              <label htmlFor="mcp-name" className="kv-label">
                Name
              </label>
              <input id="mcp-name" className="input mono" required pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,63}" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="field-group">
              <label htmlFor="mcp-url" className="kv-label">
                Address
              </label>
              <input
                id="mcp-url"
                className="input mono"
                type="url"
                required
                placeholder="https://mcp.example.com/sse"
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
              />
            </div>
            <button type="submit" className="btn btn--primary" disabled={busy || !form.name || !form.url}>
              Add server
            </button>
          </form>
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

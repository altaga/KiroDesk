"use client";

import type { ApiEnvelope, KiroCapabilities } from "@kiro-desk/shared";
import { FormEvent, useRef, useState, type ReactNode } from "react";

import { boardHeaders, withProject } from "@/lib/board";

interface AgentForm {
  name: string;
  description: string;
  prompt: string;
  tools: string[];
  mcp_servers: string[];
  write_paths: string[];
}

const EMPTY: AgentForm = {
  name: "",
  description: "",
  prompt: "",
  tools: ["read", "grep", "glob"],
  mcp_servers: [],
  write_paths: [],
};
const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

const TOOL_LABELS: Record<string, string> = {
  read: "Read files",
  grep: "Search text",
  glob: "Find files",
  thinking: "Reasoning",
  knowledge: "Knowledge base",
  todo: "Task list",
  write: "Write files",
  shell: "Run commands",
};

const TEMPLATES: Array<{ label: string; hint: string; form: Partial<AgentForm> }> = [
  {
    label: "Read-only reviewer",
    hint: "Reads and searches files, never changes anything.",
    form: {
      name: "reviewer",
      description: "Reviews code and specs without changing anything.",
      prompt:
        "You review this project read-only. Cite file paths for every point, rank issues by severity and propose fixes without applying them. Never print the value of a secret.",
      tools: ["read", "grep", "glob"],
      mcp_servers: [],
      write_paths: [],
    },
  },
  {
    label: "Spec writer",
    hint: "Drafts specs and may write only inside .kiro/specs.",
    form: {
      name: "spec-writer",
      description: "Writes requirements, designs and task lists.",
      prompt:
        "You write specs. Use EARS requirements (WHEN … THE SYSTEM SHALL …), then a short design, then ordered tasks. Ask what problem the feature solves before drafting.",
      tools: ["read", "grep", "glob", "write"],
      mcp_servers: [],
      write_paths: [".kiro/specs/**"],
    },
  },
  {
    label: "Board operator",
    hint: "Reads live telemetry from the edge node. Read-only.",
    form: {
      name: "board-watch",
      description: "Reports board health from live telemetry.",
      prompt:
        "You watch an edge board through its tools. Report concrete numbers, flag anything unhealthy and propose remediation for the operator to approve; you cannot change the board.",
      tools: ["read", "grep", "glob"],
      mcp_servers: ["board"],
      write_paths: [],
    },
  },
];

export function AgentsManager({
  capabilities,
  onChanged,
  triggerClassName = "btn btn--subtle",
  label = "Manage agents",
}: {
  capabilities: KiroCapabilities | null;
  onChanged: () => void;
  triggerClassName?: string;
  label?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState<AgentForm>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const custom = (capabilities?.agents ?? []).filter((agent) => !agent.builtin);
  const unattended = capabilities?.agent_tools.unattended ?? [];
  const needsApproval = capabilities?.agent_tools.needs_approval ?? [];
  const catalog = capabilities?.mcp_catalog ?? [];

  function open() {
    setForm(EMPTY);
    setEditing(null);
    setNotice(null);
    dialogRef.current?.showModal();
  }

  async function edit(name: string) {
    setNotice(null);
    const res = await fetch(withProject(`/api/desk/kiro/agents/${name}`), { cache: "no-store", headers: boardHeaders() });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<AgentForm> | null;
    if (!json?.ok || !json.data) {
      setNotice(json?.error?.message ?? "Could not load the agent.");
      return;
    }
    setEditing(name);
    setForm({ ...json.data, name });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    const res = await fetch(withProject(`/api/desk/kiro/agents/${form.name}`), {
      method: "PUT",
      headers: { ...HEADERS, ...boardHeaders() },
      body: JSON.stringify({
        description: form.description,
        prompt: form.prompt,
        tools: form.tools,
        mcp_servers: form.mcp_servers,
        write_paths: form.tools.includes("write") ? form.write_paths.map((p) => p.trim()).filter(Boolean) : [],
      }),
    });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    setBusy(false);
    if (!json?.ok) {
      setNotice(json?.error?.message ?? "Could not save the agent.");
      return;
    }
    setNotice(`Saved “${form.name}”.`);
    setEditing(form.name);
    onChanged();
  }

  async function remove(name: string) {
    if (!window.confirm(`Delete agent “${name}”?`)) return;
    const res = await fetch(withProject(`/api/desk/kiro/agents/${name}`), { method: "DELETE", headers: { ...HEADERS, ...boardHeaders() } });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    if (!json?.ok) {
      setNotice(json?.error?.message ?? "Could not delete the agent.");
      return;
    }
    if (editing === name) {
      setForm(EMPTY);
      setEditing(null);
    }
    onChanged();
  }

  function toggle(list: "tools" | "mcp_servers", value: string) {
    setForm((prev) => ({
      ...prev,
      [list]: prev[list].includes(value) ? prev[list].filter((item) => item !== value) : [...prev[list], value],
    }));
  }

  return (
    <>
      <button type="button" className={triggerClassName} onClick={open}>
        {label}
      </button>

      <dialog ref={dialogRef} className="team-dialog agents-dialog" aria-labelledby="agents-title">
        <div className="mode-bar">
          <h2 id="agents-title" className="panel-heading" style={{ margin: 0 }}>
            Agents
          </h2>
          <button type="button" className="btn btn--subtle" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>

        <ul className="team-list">
          {custom.length === 0 && <li className="kv-label">No custom agents yet. Start from a template below.</li>}
          {custom.map((agent) => (
            <li key={agent.name} className="team-row">
              <div>
                <div className="mono">{agent.name}</div>
                <div className="kv-label">{agent.description || "No description"}</div>
              </div>
              <div className="chat-actions">
                <button type="button" className="btn btn--subtle" onClick={() => void edit(agent.name)}>
                  Edit
                </button>
                <button type="button" className="btn btn--subtle" onClick={() => void remove(agent.name)}>
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>

        <form className="auth-form" onSubmit={(e) => void save(e)}>
          <h3 className="panel-heading">{editing ? `Edit ${editing}` : "New agent"}</h3>

          {!editing && (
            <div className="kd-templates" role="group" aria-label="Start from a template">
              <span className="kv-label">Start from</span>
              {TEMPLATES.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  className="btn btn--subtle"
                  title={t.hint}
                  onClick={() => setForm({ ...EMPTY, ...t.form } as AgentForm)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}

          <div className="field-group">
            <label htmlFor="agent-name" className="kv-label">
              Name (lowercase letters, digits, dashes)
            </label>
            <input
              id="agent-name"
              className="input mono"
              required
              pattern="[a-z][a-z0-9\-]{1,39}"
              disabled={Boolean(editing)}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label htmlFor="agent-description" className="kv-label">
              Description
            </label>
            <input
              id="agent-description"
              className="input"
              maxLength={240}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label htmlFor="agent-prompt" className="kv-label">
              Instructions
            </label>
            <textarea
              id="agent-prompt"
              className="prompt-input"
              maxLength={4000}
              value={form.prompt}
              onChange={(e) => setForm({ ...form, prompt: e.target.value })}
            />
          </div>

          <fieldset className="check-group">
            <legend className="kv-label">Tools (no prompt)</legend>
            {unattended.map((tool) => (
              <label key={tool} className="check-row">
                <input type="checkbox" checked={form.tools.includes(tool)} onChange={() => toggle("tools", tool)} />
                {TOOL_LABELS[tool] ?? tool}
              </label>
            ))}
          </fieldset>

          <fieldset className="check-group">
            <legend className="kv-label">Tools (ask first)</legend>
            {needsApproval.map((tool) => (
              <label key={tool} className="check-row">
                <input type="checkbox" checked={form.tools.includes(tool)} onChange={() => toggle("tools", tool)} />
                {TOOL_LABELS[tool] ?? tool}
              </label>
            ))}
          </fieldset>

          {form.tools.includes("write") && (
            <div className="field-group">
              <label htmlFor="agent-write-paths" className="kv-label">
                Auto-write paths (optional, one per line)
              </label>
              <textarea
                id="agent-write-paths"
                className="prompt-input mono"
                rows={3}
                placeholder={".kiro/specs/**\ndocs/**"}
                value={form.write_paths.join("\n")}
                onChange={(e) => setForm({ ...form, write_paths: e.target.value.split("\n").slice(0, 5) })}
                aria-describedby="agent-write-paths-help"
              />
              <p id="agent-write-paths-help" className="kv-label">
                Paths outside require confirmation; .env, .git and keys are blocked.
              </p>
            </div>
          )}

          {catalog.length > 0 && (
            <fieldset className="check-group">
              <legend className="kv-label">MCP servers</legend>
              {catalog.map((server) => (
                <label key={server.name} className="check-row">
                  <input
                    type="checkbox"
                    checked={form.mcp_servers.includes(server.name)}
                    onChange={() => toggle("mcp_servers", server.name)}
                  />
                  <span className="mono">{server.name}</span>
                </label>
              ))}
            </fieldset>
          )}

          {notice && (
            <div role="status" className="alert-inline">
              {notice}
            </div>
          )}

          <div className="approval-actions">
            <button type="submit" className="btn btn--primary" disabled={busy || !form.name}>
              {editing ? "Save changes" : "Create agent"}
            </button>
            {editing && (
              <button
                type="button"
                className="btn btn--subtle"
                onClick={() => {
                  setForm(EMPTY);
                  setEditing(null);
                }}
              >
                New agent
              </button>
            )}
          </div>
        </form>
      </dialog>
    </>
  );
}

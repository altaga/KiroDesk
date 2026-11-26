"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { FormEvent, useState } from "react";

import { boardHeaders } from "@/lib/board";

export interface ProjectInfo {
  id: string;
  name: string;
  is_default: boolean;
  has_kiro: boolean;
}

export function ProjectsPanel({
  projects,
  selected,
  canCreate,
  isOwner,
  disabled,
  onSelect,
  onCreated,
}: {
  projects: ProjectInfo[];
  selected: string;
  canCreate: boolean;
  isOwner: boolean;
  disabled: boolean;
  onSelect: (id: string) => void;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    const res = await fetch("/api/desk/kiro/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit", ...boardHeaders() },
      body: JSON.stringify({ name: name.trim() }),
    });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<{ project: ProjectInfo }> | null;
    setBusy(false);
    if (!json?.ok || !json.data) {
      setNotice(json?.error?.message ?? "Could not create the project.");
      return;
    }
    setName("");
    setAdding(false);
    onCreated(json.data.project.id);
  }

  return (
    <section className="panel-section" aria-label="Projects">
      <div className="mode-bar">
        <h2 className="panel-heading" style={{ margin: 0 }}>
          Project
        </h2>
        {isOwner && canCreate && (
          <button type="button" className="btn btn--subtle" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
            New project
          </button>
        )}
      </div>

      <div className="field-group">
        <label htmlFor="project-select" className="sr-only">
          Workspace on this board
        </label>
        <select
          id="project-select"
          className="select"
          value={selected}
          disabled={disabled}
          onChange={(e) => onSelect(e.target.value)}
        >
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
              {project.has_kiro ? "" : " (no .kiro)"}
            </option>
          ))}
        </select>
      </div>

      {adding && (
        <form className="auth-form" onSubmit={(e) => void create(e)}>
          <p className="kv-label">Isolated .kiro folder, agents and chats on this board.</p>
          <div className="field-group">
            <label htmlFor="project-name" className="kv-label">
              Project name (lowercase letters, digits, dashes)
            </label>
            <input
              id="project-name"
              className="input mono"
              required
              pattern="[a-z0-9][a-z0-9\-]{1,39}"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn--primary" disabled={busy || !name.trim()}>
            Create project
          </button>
        </form>
      )}

      {notice && (
        <div role="status" className="alert-inline">
          {notice}
        </div>
      )}
    </section>
  );
}

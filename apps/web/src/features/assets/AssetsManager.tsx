"use client";

import type { ApiEnvelope, KiroWorkspaceTree } from "@kiro-desk/shared";
import { FormEvent, useMemo, useRef, useState, type ReactNode } from "react";

import { boardHeaders, withProject } from "@/lib/board";

type Kind = "steering" | "skill" | "hook" | "workflow";

interface Template {
  label: string;
  hint: string;
  name: string;
  content: string;
}

const KINDS: Array<{ id: Kind; label: string; what: string; when: string }> = [
  {
    id: "steering",
    label: "Steering",
    what: "Standing instructions Kiro reads before it answers: your conventions, tech choices and rules.",
    when: "Applies to every chat in this project, or only to matching files if you say so.",
  },
  {
    id: "skill",
    label: "Skills",
    what: "A reusable how-to that Kiro loads only when the request matches its description.",
    when: "Use for repeatable procedures such as a code review checklist or incident triage.",
  },
  {
    id: "hook",
    label: "Hooks",
    what: "Automatic reactions: run a guard script or ask Kiro to do something when an event happens.",
    when: "Events include before a tool runs, after a file is saved and when Kiro finishes a turn.",
  },
  {
    id: "workflow",
    label: "Workflows",
    what: "A recipe that runs several agents in order or in parallel and returns one result.",
    when: "Run them from Details → Board → Workflows or from the welcome screen.",
  },
];

const TEMPLATES: Record<Kind, Template[]> = {
  steering: [
    {
      label: "House style",
      hint: "Always applied.",
      name: "house-style",
      content: "# House style\n\n- Keep answers short and concrete.\n- Prefer small, reviewable changes.\n- Explain risky steps before taking them.\n",
    },
    {
      label: "Rules for some files",
      hint: "Only when matching files are involved.",
      name: "api-rules",
      content:
        '---\ninclusion: fileMatch\nfileMatchPattern: ["apps/api/**/*.py"]\n---\n\n# API rules\n\n- Validate every input.\n- Never log secrets or tokens.\n',
    },
    {
      label: "Checklist on request",
      hint: "Only when you mention it with #name in chat.",
      name: "release-checklist",
      content: "---\ninclusion: manual\n---\n\n# Release checklist\n\n- Tests pass\n- No secrets in the diff\n- Docs updated\n",
    },
  ],
  skill: [
    {
      label: "Code review",
      hint: "Loads when you ask for a review.",
      name: "code-review",
      content:
        "---\nname: __NAME__\ndescription: Review code changes for correctness, security and tests. Use when asked to review a change or pull request.\n---\n\n# Code review\n\n1. Read the diff and the files around it.\n2. List problems by severity with file and line.\n3. Suggest fixes without applying them.\n",
    },
    {
      label: "Incident triage",
      hint: "Loads when something is broken.",
      name: "incident-triage",
      content:
        "---\nname: __NAME__\ndescription: Triage a failing service or board. Use when something is down, slow or behaving oddly.\n---\n\n# Incident triage\n\n1. State what is failing and since when.\n2. Check recent changes, logs and resource usage.\n3. Rank likely causes and propose the safest next step.\n",
    },
  ],
  hook: [
    {
      label: "Scan saved files for secrets",
      hint: "After Kiro saves a file, check it for credentials.",
      name: "secret-scan",
      content: JSON.stringify(
        {
          version: "v1",
          hooks: [
            {
              name: "Secret scan on save",
              trigger: "PostFileSave",
              matcher: "^apps/.*\\.(py|ts|tsx|json|md)$",
              action: { type: "command", command: "python3 .kiro/hooks/secret_scan.py" },
              timeout: 20,
              enabled: true,
            },
          ],
        },
        null,
        2,
      ),
    },
    {
      label: "Block dangerous commands",
      hint: "Before a shell command runs, refuse destructive ones.",
      name: "shell-guard",
      content: JSON.stringify(
        {
          version: "v1",
          hooks: [
            {
              name: "Block dangerous shell commands",
              trigger: "PreToolUse",
              matcher: "shell",
              action: { type: "command", command: "python3 .kiro/hooks/guard.py" },
              timeout: 10,
              enabled: true,
            },
          ],
        },
        null,
        2,
      ),
    },
    {
      label: "Summarise when done",
      hint: "When Kiro finishes, ask it for a two-line recap.",
      name: "recap",
      content: JSON.stringify(
        {
          version: "v1",
          hooks: [
            {
              name: "Recap",
              trigger: "AgentStop",
              action: { type: "agent", prompt: "In two lines, say what you changed and what is still open." },
              enabled: true,
            },
          ],
        },
        null,
        2,
      ),
    },
  ],
  workflow: [
    {
      label: "Two reviewers, then a verdict",
      hint: "Parallel reviews merged into one answer.",
      name: "double-review",
      content: JSON.stringify(
        {
          name: "__NAME__",
          description: "Two read-only reviewers work in parallel, then one answer merges them.",
          inputs: { scope: "string" },
          steps: [
            {
              type: "sequence",
              id: "main",
              steps: [
                {
                  type: "parallel",
                  id: "reviews",
                  joinPolicy: "allSettled",
                  branches: [
                    {
                      type: "step",
                      id: "security",
                      agent: "kd-inspector",
                      prompt:
                        "Review {{scope}} for security problems. Cite files. When done, call send_message with severity success and your findings.",
                    },
                    {
                      type: "step",
                      id: "quality",
                      agent: "kd-inspector",
                      prompt:
                        "Review {{scope}} for correctness and missing tests. Cite files. When done, call send_message with severity success and your findings.",
                    },
                  ],
                },
                {
                  type: "step",
                  id: "verdict",
                  agent: "kd-inspector",
                  prompt:
                    "Merge into one ranked list.\nSecurity: {{steps.security.output}}\nQuality: {{steps.quality.output}}\nWhen done, call send_message with severity success and the final list.",
                },
              ],
            },
          ],
        },
        null,
        2,
      ),
    },
    {
      label: "Plan, then check the plan",
      hint: "Two steps in order.",
      name: "plan-and-check",
      content: JSON.stringify(
        {
          name: "__NAME__",
          description: "Draft a plan, then have it reviewed.",
          inputs: { request: "prompt" },
          steps: [
            {
              type: "sequence",
              id: "main",
              steps: [
                {
                  type: "step",
                  id: "plan",
                  agent: "kd-spec-writer",
                  prompt:
                    "Write a short plan for: {{request}}. Do not write files. When done, call send_message with severity success and the plan.",
                },
                {
                  type: "step",
                  id: "check",
                  agent: "kd-inspector",
                  prompt:
                    "Find gaps and risks in this plan: {{steps.plan.output}}. When done, call send_message with severity success and your notes.",
                },
              ],
            },
          ],
        },
        null,
        2,
      ),
    },
  ],
};

const PROTECTED = new Set(["hook:security-guard"]);
const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

function itemsFor(tree: KiroWorkspaceTree | null, kind: Kind): Array<{ name: string; path: string }> {
  if (!tree) return [];
  if (kind === "steering") return tree.steering.map((f) => ({ name: f.name.replace(/\.md$/, ""), path: f.path }));
  if (kind === "skill") return (tree.skills ?? []).map((f) => ({ name: f.name, path: f.path }));
  if (kind === "hook") return tree.hooks.map((f) => ({ name: f.name.replace(/\.json$/, ""), path: f.path }));
  return (tree.workflows ?? []).map((f) => ({ name: f.name.replace(/\.workflow\.(json|ya?ml)$/, ""), path: f.path }));
}

export function AssetsManager({
  tree,
  isOwner,
  onChanged,
  triggerClassName = "btn btn--subtle",
  label = "Project files",
}: {
  tree: KiroWorkspaceTree | null;
  isOwner: boolean;
  onChanged: () => void;
  triggerClassName?: string;
  label?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<Kind>("steering");
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const meta = KINDS.find((k) => k.id === kind)!;
  const items = useMemo(() => itemsFor(tree, kind), [tree, kind]);

  function reset(nextKind: Kind = kind) {
    setKind(nextKind);
    setName("");
    setContent("");
    setEditing(null);
    setNotice(null);
  }

  async function load(itemName: string) {
    setNotice(null);
    const res = await fetch(withProject(`/api/desk/kiro/assets/${kind}/${itemName}`), { cache: "no-store", headers: boardHeaders() });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<{ content: string }> | null;
    if (!json?.ok || !json.data) {
      setNotice({ ok: false, text: json?.error?.message ?? "Could not open the file." });
      return;
    }
    setEditing(itemName);
    setName(itemName);
    setContent(json.data.content);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    const res = await fetch(withProject(`/api/desk/kiro/assets/${kind}/${name}`), {
      method: "PUT",
      headers: { ...HEADERS, ...boardHeaders() },
      body: JSON.stringify({ content: content.split("__NAME__").join(name) }),
    });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    setBusy(false);
    if (!json?.ok) {
      setNotice({ ok: false, text: json?.error?.message ?? "Could not save the file." });
      return;
    }
    setEditing(name);
    setNotice({ ok: true, text: `Saved “${name}”. New chats pick it up.` });
    onChanged();
  }

  async function remove(itemName: string) {
    if (!window.confirm(`Delete ${meta.label.toLowerCase()} “${itemName}”? This cannot be undone.`)) return;
    const res = await fetch(withProject(`/api/desk/kiro/assets/${kind}/${itemName}`), { method: "DELETE", headers: { ...HEADERS, ...boardHeaders() } });
    const json = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    if (!json?.ok) {
      setNotice({ ok: false, text: json?.error?.message ?? "Could not delete the file." });
      return;
    }
    if (editing === itemName) reset();
    onChanged();
  }

  const protectedItem = editing ? PROTECTED.has(`${kind}:${editing}`) : false;
  const readOnly = !isOwner || protectedItem;

  return (
    <>
      <button type="button" className={triggerClassName} onClick={() => dialogRef.current?.showModal()}>
        {label}
      </button>

      <dialog ref={dialogRef} className="team-dialog agents-dialog" aria-labelledby="assets-title">
        <div className="mode-bar">
          <h2 id="assets-title" className="panel-heading">
            Project files
          </h2>
          <button type="button" className="btn btn--subtle" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>
        <p className="kv-label">
          .kiro workspace definitions — applied to new chats.{isOwner ? "" : " Read-only for members."}
        </p>

        <div className="kd-asset-tabs" role="tablist" aria-label="File types">
          {KINDS.map((k) => (
            <button key={k.id} type="button" role="tab" aria-selected={kind === k.id} onClick={() => reset(k.id)}>
              {k.label}
            </button>
          ))}
        </div>

        <p className="kv-label">
          <strong>{meta.label}:</strong> {meta.what}
        </p>

        <ul className="team-list">
          {items.length === 0 && <li className="kv-label">Nothing here yet.{isOwner ? " Start from a template below." : ""}</li>}
          {items.map((item) => (
            <li key={item.path} className="team-row">
              <div className="mono">{item.name}</div>
              <div className="chat-actions">
                <button type="button" className="btn btn--subtle" onClick={() => void load(item.name)}>
                  {isOwner && !PROTECTED.has(`${kind}:${item.name}`) ? "Edit" : "View"}
                </button>
                {isOwner && !PROTECTED.has(`${kind}:${item.name}`) && (
                  <button type="button" className="btn btn--subtle" onClick={() => void remove(item.name)}>
                    Delete
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>

        {(isOwner || editing) && (
          <form className="auth-form" onSubmit={(e) => void save(e)}>
            <h3 className="panel-heading">{editing ? `${readOnly ? "View" : "Edit"} ${editing}` : `New ${meta.label.toLowerCase().replace(/s$/, "")}`}</h3>

            {isOwner && !editing && (
              <div className="kd-templates" role="group" aria-label="Start from a template">
                <span className="kv-label">Start from</span>
                {TEMPLATES[kind].map((t) => (
                  <button
                    key={t.label}
                    type="button"
                    className="btn btn--subtle"
                    title={t.hint}
                    onClick={() => {
                      setName(t.name);
                      setContent(t.content);
                      setNotice(null);
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}

            <div className="field-group">
              <label htmlFor="asset-name" className="kv-label">
                Name (lowercase letters, digits, dashes)
              </label>
              <input
                id="asset-name"
                className="input mono"
                required
                pattern="[a-z0-9][a-z0-9\-]{1,39}"
                disabled={Boolean(editing) || readOnly}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="asset-content" className="kv-label">
                {kind === "hook" || kind === "workflow" ? "Definition (JSON)" : "Content (Markdown)"}
              </label>
              <textarea
                id="asset-content"
                className="prompt-input mono"
                rows={12}
                spellCheck={false}
                readOnly={readOnly}
                required
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
              {kind === "hook" && (
                <p className="kv-label">Command hooks run shipped scripts in .kiro/hooks (guard, audit, secret_scan).</p>
              )}
            </div>

            {notice && (
              <div role="status" className={notice.ok ? "alert-inline" : "alert-inline kd-alert-bad"}>
                {notice.text}
              </div>
            )}

            {!readOnly && (
              <div className="approval-actions">
                <button type="submit" className="btn btn--primary" disabled={busy || !name || !content.trim()}>
                  {editing ? "Save changes" : "Create"}
                </button>
                {editing && (
                  <button type="button" className="btn btn--subtle" onClick={() => reset()}>
                    New
                  </button>
                )}
              </div>
            )}
            {readOnly && editing && (
              <button type="button" className="btn btn--subtle" onClick={() => reset()}>
                Back
              </button>
            )}
          </form>
        )}
      </dialog>
    </>
  );
}

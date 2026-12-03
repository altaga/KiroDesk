"use client";

import type {
  ApprovalRecord,
  KiroFilePayload,
  KiroStatusData,
  KiroWorkspaceTree,
  NodeMetrics,
} from "@kiro-desk/shared";
import { FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { CloseIcon } from "@/components/Icons";

import { type CapabilityId, CapabilityCards, Glossary } from "./Guide";

import { KiroConnect } from "../boards/KiroConnect";
import { AppPreview } from "../files/AppPreview";
import { FileExplorer } from "../files/FileExplorer";
import { removeBoardCompletely } from "../boards/removeBoard";

import { creditTotals, type KiroBalance, type UsageInfo } from "./types";

export type InspectorTab = "chat" | "board" | "approvals" | "guide";

export interface WorkflowRun {
  workflowId: string;
  workflowName?: string;
  name?: string;
  status?: string;
  createdAt?: string;
}

export interface WorkflowDetail {
  workflow_id: string;
  workflow_name: string | null;
  status: string | null;
  inputs: Record<string, unknown>;
  steps: Record<string, string>;
}

export interface ApprovalForm {
  tool: string;
  target: string;
  reason: string;
  notice: string | null;
  onTool: (v: string) => void;
  onTarget: (v: string) => void;
  onReason: (v: string) => void;
  onCreate: (e: FormEvent) => void;
}

interface Props {
  tab: InspectorTab;
  onTab: (tab: InspectorTab) => void;
  /** Scroll the Board tab to a section; a new `n` scrolls again. */
  focusWork?: { section: "work" | "preview" | "files"; n: number } | null;
  onClose: () => void;
  usage: UsageInfo | null;
  /** The board's Kiro plan balance; null while it loads. */
  kiroBalance: KiroBalance | null;
  /** The selected board, for its Kiro account card (owners only). */
  boardId: string | null;
  boardName: string;
  isOwner: boolean;
  /** The board's Kiro account changed from the card. */
  onKiroChanged: () => void;
  /** The board was removed completely. */
  onBoardRemoved: () => void;
  chatCredits: number;
  creditsSaved: number;
  status: KiroStatusData | null;
  context: Array<[string, string]>;
  metrics: NodeMetrics | null;
  workspaceTree: KiroWorkspaceTree | null;
  selectedKiroFile: KiroFilePayload | null;
  onInspectKiroFile: (path: string) => void;
  onCloseKiroFile: () => void;
  /** Remounts the file explorer (back to the workspace root) when the board changes. */
  explorerKey: string;
  approvals: ApprovalRecord[];
  onDecision: (id: string, decision: "approved" | "rejected") => void;
  approvalForm: ApprovalForm;
  manage: ReactNode; // boards & projects management (owners)
  specProgress: Array<{ name: string; done: number; total: number }>;
  workflowRuns: WorkflowRun[];
  workflowRunsAvailable: boolean;
  workflowDetail: WorkflowDetail | null;
  onOpenWorkflowRun: (id: string) => void;
  onCloseWorkflowRun: () => void;
  onRunWorkflow: (name: string, input: string) => void;
  runDisabled: boolean;
  onApplyCapability: (id: CapabilityId) => void;
}

function WorkflowsCard(p: Props) {
  const recipes = (p.workspaceTree?.workflows ?? []).map((w) => ({ ...w, label: w.name.replace(/\.workflow\.(json|ya?ml)$/, "") }));
  const [input, setInput] = useState("");
  return (
    <Card title="Workflows" aside={recipes.length ? `${recipes.length} recipes` : undefined}>
      {recipes.length === 0 ? (
        <p className="kd-empty-note">No workflows in this project. Add one under .kiro/workflows/.</p>
      ) : (
        <>
          <label className="kd-form-inline">
            <span>Input for the next run</span>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Optional, e.g. focus on temperature" maxLength={500} />
          </label>
          <ul className="kd-recipes">
            {recipes.map((r) => (
              <li key={r.path}>
                <code>{r.label}</code>
                <button type="button" className="kd-btn kd-btn--primary" disabled={p.runDisabled} onClick={() => p.onRunWorkflow(r.label, input)}>
                  Run
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {p.workflowRunsAvailable && p.workflowRuns.length > 0 && (
        <div className="kd-tree-group">
          <div className="kd-group-title">Recent runs</div>
          <ul className="kd-runs">
            {p.workflowRuns.slice(0, 8).map((run) => (
              <li key={run.workflowId}>
                <button type="button" onClick={() => p.onOpenWorkflowRun(run.workflowId)}>
                  <span>{run.workflowName ?? run.name ?? run.workflowId}</span>
                  <span data-status={run.status}>{run.status ?? "unknown"}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {p.workflowDetail && (
        <div className="kd-viewer">
          <header>
            <code>
              {p.workflowDetail.workflow_name ?? p.workflowDetail.workflow_id} · {p.workflowDetail.status}
            </code>
            <button type="button" className="kd-link-btn" onClick={p.onCloseWorkflowRun}>
              Close
            </button>
          </header>
          {Object.keys(p.workflowDetail.steps).length === 0 ? (
            <p className="kd-empty-note">This run captured no step output.</p>
          ) : (
            Object.entries(p.workflowDetail.steps).map(([step, text]) => (
              <details key={step}>
                <summary>{step}</summary>
                <pre className="kd-code">{text || "(empty)"}</pre>
              </details>
            ))
          )}
        </div>
      )}
    </Card>
  );
}

function Card({ title, aside, children }: { title: string; aside?: string; children: ReactNode }) {
  return (
    <section className="kd-card">
      <header>
        <h3>{title}</h3>
        {aside ? <span>{aside}</span> : null}
      </header>
      {children}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="kd-row">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

const BALANCE_UNAVAILABLE: Record<NonNullable<KiroBalance["reason"]>, string> = {
  signed_out: "This board is not signed in to Kiro.",
  unavailable: "The board could not read the Kiro balance right now.",
  unreadable: "This kiro-cli version reports usage in a format KiroDesk does not read yet.",
};

function KiroPlanCard({ balance, canChange, onChangeAccount }: { balance: KiroBalance; canChange: boolean; onChangeAccount: () => void }) {
  const manage = (
    <div className="kd-wz-inline">
      {(canChange || balance.reason === "signed_out") && (
        <button type="button" className="kd-link-btn" onClick={onChangeAccount}>
          {balance.reason === "signed_out" ? "Connect Kiro" : "Change Kiro account"}
        </button>
      )}
      <a className="kd-link-btn" href={balance.manage_url} target="_blank" rel="noopener noreferrer">
        Manage plan on kiro.dev
      </a>
    </div>
  );
  if (!balance.available || balance.limit == null || balance.remaining == null) {
    return (
      <Card title="Kiro plan">
        <p className="kd-empty-note">{BALANCE_UNAVAILABLE[balance.reason ?? "unavailable"]}</p>
        {manage}
      </Card>
    );
  }
  const total = creditTotals(balance);
  const leftPct = Math.max(0, Math.min(100, (total.remaining / total.limit) * 100));
  const fmt = (n: number) => (n >= 1 ? n.toFixed(2) : n.toFixed(3));
  return (
    <Card title="Kiro plan" aside={balance.plan ?? undefined}>
      <div className="kd-meter" role="img" aria-label={`${leftPct.toFixed(0)}% of the plan's credits left`}>
        <span style={{ inlineSize: `${leftPct}%` }} />
      </div>
      <dl>
        <Row label="Credits left" value={`${fmt(total.remaining)} of ${total.limit}`} />
        <Row label="Plan credits" value={`${fmt(balance.remaining)} of ${balance.limit}`} />
        {(balance.bonus ?? []).map((grant) => (
          <Row
            key={grant.name}
            label={`Bonus ${grant.name}`}
            value={`${fmt(grant.remaining)} of ${grant.limit}${grant.expires_in_days == null ? "" : `, ${grant.expires_in_days} days left`}`}
          />
        ))}
        <Row label="Used this period" value={fmt(balance.used ?? 0)} />
        {balance.resets_on && <Row label="Resets on" value={balance.resets_on} />}
      </dl>
      <p className="kd-empty-note">Estimated by kiro-cli for the board&apos;s Kiro account, across every client that uses it.</p>
      {manage}
    </Card>
  );
}

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function formatMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

function FileList({ title, items, selected, onPick }: { title: string; items: Array<{ name: string; path: string }>; selected?: string; onPick: (p: string) => void }) {
  return (
    <div className="kd-tree-group">
      <div className="kd-group-title">
        {title} ({items.length})
      </div>
      {items.length === 0 ? (
        <p className="kd-empty-note">None yet.</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item.path}>
              <button type="button" aria-current={selected === item.path ? "true" : undefined} onClick={() => onPick(item.path)}>
                {item.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Inspector(p: Props) {
  const pendingCount = p.approvals.filter((a) => a.status === "pending").length;
  const used = p.usage?.used ?? 0;
  const limit = p.usage?.limit ?? null;
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  const money = (n: number) => (n >= 1 ? n.toFixed(2) : n.toFixed(3));
  const bodyRef = useRef<HTMLDivElement>(null);
  const workRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const filesRef = useRef<HTMLDivElement>(null);

  // Sidebar shortcuts open the Board tab, whose first screen is the account and node cards.
  // Scroll only the panel body: scrollIntoView would also scroll the page and shift the layout.
  useEffect(() => {
    if (p.focusWork == null || p.tab !== "board") return;
    const box = bodyRef.current;
    const target = { work: workRef, preview: previewRef, files: filesRef }[p.focusWork.section].current;
    if (!box || !target) return;
    box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
  }, [p.focusWork, p.tab]);

  return (
    <aside className="kd-inspector" aria-label="Details">
      <div className="kd-inspector-head" role="tablist" aria-label="Details views">
        {(
          [
            ["chat", "Chat"],
            ["board", "Board"],
            ["approvals", pendingCount ? `Approvals · ${pendingCount}` : "Approvals"],
            ["guide", "Guide"],
          ] as Array<[InspectorTab, string]>
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={p.tab === id} onClick={() => p.onTab(id)}>
            {label}
          </button>
        ))}
        <button type="button" className="kd-icon-btn kd-inspector-close" onClick={p.onClose} aria-label="Close details">
          <CloseIcon />
        </button>
      </div>

      <div className="kd-inspector-body" role="tabpanel" ref={bodyRef}>
        {p.tab === "chat" && (
          <>
            {p.kiroBalance && <KiroPlanCard balance={p.kiroBalance} canChange={p.isOwner} onChangeAccount={() => p.onTab("board")} />}
            <Card title="Usage" aside={limit ? `${money(used)} of ${limit} cr` : `${money(used)} cr this month`}>
              {limit ? (
                <div className="kd-meter" role="img" aria-label={`${pct.toFixed(0)}% of the monthly allowance used`}>
                  <span style={{ inlineSize: `${pct}%` }} />
                </div>
              ) : (
                <p className="kd-empty-note">No KiroDesk credit limit: runs use the board&apos;s own Kiro plan.</p>
              )}
              <dl>
                <Row label="This chat" value={`${money(p.chatCredits)} cr`} />
                <Row label="Saved by routing" value={`${p.creditsSaved} cr`} />
                <Row label="Engine" value={p.status?.mode ?? "unknown"} />
                <Row
                  label="Runs in this chat"
                  value={
                    p.status?.max_runs_per_session
                      ? `${p.status.session?.remaining ?? p.status.max_runs_per_session} of ${p.status.max_runs_per_session} left`
                      : `${p.status?.session?.used ?? 0} (no limit)`
                  }
                />
              </dl>
            </Card>
            <Card title="Context">
              <dl>
                {p.context.map(([k, v]) => (
                  <Row key={k} label={k} value={v} />
                ))}
              </dl>
            </Card>
          </>
        )}

        {p.tab === "board" && (
          <>
            {p.isOwner && p.boardId && (
              <Card title="Kiro account">
                <KiroConnect key={p.boardId} boardId={p.boardId} boardName={p.boardName} variant="panel" onChanged={p.onKiroChanged} />
              </Card>
            )}
            <Card title="Node" aside={p.boardId ? p.boardName : p.metrics?.hostname}>
              {!p.metrics ? (
                <div className="kd-skeletons" aria-hidden="true">
                  <span className="kd-skeleton" />
                  <span className="kd-skeleton" />
                </div>
              ) : (
                <>
                  <div className="kd-kpi-grid">
                    <div className="kd-kpi">
                      <span className="kd-kpi-label">CPU</span>
                      <strong className="kd-kpi-val">{p.metrics.cpu_count} cores</strong>
                      <span className="kd-kpi-sub">
                        {p.metrics.load_avg ? `load ${p.metrics.load_avg.map((v) => v.toFixed(2)).join(" / ")}` : p.metrics.architecture}
                      </span>
                    </div>

                    <div className="kd-kpi" data-warn={p.metrics.memory && p.metrics.memory.used_pct >= 85 ? "true" : undefined}>
                      <span className="kd-kpi-label">Memory</span>
                      <strong className="kd-kpi-val">
                        {p.metrics.memory ? `${p.metrics.memory.used_gb}/${p.metrics.memory.total_gb} GB` : "–"}
                      </strong>
                      <span className="kd-kpi-sub">
                        {p.metrics.memory ? `${p.metrics.memory.used_pct}% used` : "unavailable"}
                      </span>
                      {p.metrics.memory && (
                        <div className="kd-meter" aria-hidden="true">
                          <span style={{ inlineSize: `${Math.min(100, p.metrics.memory.used_pct)}%` }} />
                        </div>
                      )}
                    </div>

                    {(() => {
                      const diskPct =
                        p.metrics.disk.used_pct ??
                        (p.metrics.disk.total_gb ? Math.round((p.metrics.disk.used_gb / p.metrics.disk.total_gb) * 100) : 0);
                      return (
                        <div className="kd-kpi" data-warn={diskPct >= 90 ? "true" : undefined}>
                          <span className="kd-kpi-label">Disk</span>
                          <strong className="kd-kpi-val">{p.metrics.disk.free_gb} GB free</strong>
                          <span className="kd-kpi-sub">
                            {p.metrics.disk.used_gb}/{p.metrics.disk.total_gb} GB · {diskPct}%
                          </span>
                          <div className="kd-meter" aria-hidden="true">
                            <span style={{ inlineSize: `${Math.min(100, diskPct)}%` }} />
                          </div>
                        </div>
                      );
                    })()}

                    <div className="kd-kpi" data-warn={p.metrics.temp_c != null && p.metrics.temp_c >= 75 ? "true" : undefined}>
                      <span className="kd-kpi-label">
                        {p.metrics.temp_c != null ? "Thermals" : p.metrics.uptime_seconds != null ? "Uptime" : "System"}
                      </span>
                      <strong className="kd-kpi-val">
                        {p.metrics.temp_c != null
                          ? `${p.metrics.temp_c}°C`
                          : p.metrics.uptime_seconds != null
                            ? formatUptime(p.metrics.uptime_seconds)
                            : p.metrics.os}
                      </strong>
                      <span className="kd-kpi-sub">
                        {p.metrics.uptime_seconds != null
                          ? `up ${formatUptime(p.metrics.uptime_seconds)}`
                          : `Python ${p.metrics.python_version}`}
                      </span>
                    </div>
                  </div>
                  <p className="kd-node-meta">
                    {p.metrics.os} ({p.metrics.architecture}) · Python {p.metrics.python_version}
                  </p>
                  {p.metrics.services && p.metrics.services.length > 0 && (
                    <ul className="kd-service-list" aria-label="Services">
                      {p.metrics.services.map((svc) => {
                        const healthy = svc.active_state === "active";
                        return (
                          <li key={svc.name} className="kd-service-row">
                            <span className="kd-service-name">
                              <span className={`kd-status-dot${healthy ? " is-on" : " is-warn"}`} aria-hidden="true" />
                              <span>{svc.name}</span>
                            </span>
                            <span className="kd-service-meta">
                              <span>{svc.active_state}</span>
                              {svc.memory_mb != null ? <span>{formatMb(svc.memory_mb)}</span> : null}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )}
            </Card>

            <div ref={workRef} aria-hidden="true" />
            {p.specProgress.length > 0 && (
              <Card title="Spec progress" aside={`${p.specProgress.reduce((n, s) => n + s.done, 0)} of ${p.specProgress.reduce((n, s) => n + s.total, 0)} tasks`}>
                <ul className="kd-progress-list">
                  {p.specProgress.map((s) => (
                    <li key={s.name}>
                      <div className="kd-row">
                        <dt>{s.name}</dt>
                        <dd>
                          {s.done}/{s.total}
                        </dd>
                      </div>
                      <div className="kd-meter" role="img" aria-label={`${s.name}: ${s.done} of ${s.total} tasks done`}>
                        <span style={{ inlineSize: `${s.total ? (s.done / s.total) * 100 : 0}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            <WorkflowsCard {...p} />

            <Card title=".kiro workspace">
              {!p.workspaceTree ? (
                <div className="kd-skeletons" aria-hidden="true">
                  <span className="kd-skeleton" />
                  <span className="kd-skeleton" />
                  <span className="kd-skeleton" />
                </div>
              ) : (
                <>
                  <FileList title="Steering" items={p.workspaceTree.steering} selected={p.selectedKiroFile?.path} onPick={p.onInspectKiroFile} />
                  {p.workspaceTree.specs.map((spec) => (
                    <FileList key={spec.name} title={`Spec · ${spec.name}`} items={spec.files} selected={p.selectedKiroFile?.path} onPick={p.onInspectKiroFile} />
                  ))}
                  <FileList title="Hooks" items={p.workspaceTree.hooks} selected={p.selectedKiroFile?.path} onPick={p.onInspectKiroFile} />
                  <FileList title="Skills" items={p.workspaceTree.skills ?? []} selected={p.selectedKiroFile?.path} onPick={p.onInspectKiroFile} />
                  <div className="kd-tree-group">
                    <div className="kd-group-title">Agents ({p.workspaceTree.agents?.length ?? 0})</div>
                    <p className="kd-chips">{(p.workspaceTree.agents ?? []).map((a) => <code key={a.name}>{a.name}</code>)}</p>
                  </div>
                  <div className="kd-tree-group">
                    <div className="kd-group-title">MCP servers ({p.workspaceTree.mcp_servers.length})</div>
                    <p className="kd-chips">{p.workspaceTree.mcp_servers.map((s) => <code key={s.name}>{s.name}</code>)}</p>
                  </div>
                  {p.selectedKiroFile && (
                    <div className="kd-viewer">
                      <header>
                        <code>.kiro/{p.selectedKiroFile.path}</code>
                        <button type="button" className="kd-link-btn" onClick={p.onCloseKiroFile}>
                          Close
                        </button>
                      </header>
                      <pre className="kd-code">{p.selectedKiroFile.content}</pre>
                    </div>
                  )}
                </>
              )}
            </Card>

            {p.isOwner && (
              <>
                <div ref={previewRef} aria-hidden="true" />
                <section className="kd-card">
                  <AppPreview key={p.explorerKey} />
                </section>
              </>
            )}

            <div ref={filesRef} aria-hidden="true" />
            <section className="kd-card">
              <FileExplorer key={p.explorerKey} canEdit={p.isOwner} />
            </section>

            {p.manage}

            {/* Irreversible, so it sits last rather than next to the account card. */}
            {p.isOwner && p.boardId && (
              <Card title="Remove board">
                <p className="kd-empty-note">
                  Signs {p.boardName} out of every Kiro account, deletes its Kiro data and its pairing, and puts it back in setup mode
                  so you can add it again.
                </p>
                <div className="kd-wz-inline">
                  <button
                    type="button"
                    className="kd-btn kd-btn--danger"
                    onClick={async () => {
                      if (p.boardId && (await removeBoardCompletely({ id: p.boardId, name: p.boardName }))) p.onBoardRemoved();
                    }}
                  >
                    Remove {p.boardName} completely
                  </button>
                </div>
              </Card>
            )}
          </>
        )}

        {p.tab === "guide" && (
          <>
            <Card title="Quick actions">
              <CapabilityCards compact disabled={p.runDisabled} onApply={p.onApplyCapability} />
            </Card>
            <Card title="Glossary">
              <Glossary localInference={p.status?.local_inference !== false} />
            </Card>
            <Card title="Shortcuts">
              <dl>
                <Row label="New chat" value="Ctrl Shift O" />
                <Row label="Search chats" value="Ctrl K" />
                <Row label="Send / new line" value="Enter / Shift Enter" />
                <Row label="Stop a run" value="Esc" />
              </dl>
            </Card>
          </>
        )}

        {p.tab === "approvals" && (
          <>
            <Card title="Queue" aside={pendingCount ? `${pendingCount} pending` : "clear"}>
              {p.approvals.length === 0 ? (
                <p className="kd-empty-note">No pending approvals.</p>
              ) : (
                <ul className="kd-approvals">
                  {p.approvals.map((item) => (
                    <li key={item.id}>
                      <div className="kd-approval-head">
                        <code>{item.tool}</code>
                        <span data-status={item.status}>{item.status}</span>
                      </div>
                      <code className="kd-approval-target">{item.target}</code>
                      <p>{item.reason}</p>
                      {item.status === "pending" && (
                        <div className="kd-decision-actions">
                          <button type="button" className="kd-btn kd-btn--primary" onClick={() => p.onDecision(item.id, "approved")}>
                            Approve
                          </button>
                          <button type="button" className="kd-btn" onClick={() => p.onDecision(item.id, "rejected")}>
                            Reject
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Guardrail check">
              <details className="kd-advanced">
                <summary>Manual check</summary>
              <form className="kd-form" onSubmit={p.approvalForm.onCreate}>
                <label>
                  Tool
                  <select value={p.approvalForm.tool} onChange={(e) => p.approvalForm.onTool(e.target.value)}>
                    {["patch", "run", "install", "read"].map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Target or command
                  <input value={p.approvalForm.target} onChange={(e) => p.approvalForm.onTarget(e.target.value)} />
                </label>
                <label>
                  Reason
                  <input value={p.approvalForm.reason} onChange={(e) => p.approvalForm.onReason(e.target.value)} />
                </label>
                {p.approvalForm.notice && <p className="kd-error" role="alert">{p.approvalForm.notice}</p>}
                <button type="submit" className="kd-btn">
                  Request check
                </button>
              </form>
              </details>
            </Card>
          </>
        )}
      </div>
    </aside>
  );
}

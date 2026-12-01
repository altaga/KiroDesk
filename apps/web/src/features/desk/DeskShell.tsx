"use client";

import { BrandMark } from "@/components/BrandMark";
import { BoardWizard } from "@/features/boards/BoardWizard";
import type {
  ApiEnvelope,
  ApprovalRecord,
  EngineMode,
  KiroCapabilities,
  KiroEffort,
  KiroFilePayload,
  KiroInteractionPayload,
  KiroProgressEvent,
  KiroResultPayload,
  KiroStatusData,
  KiroWorkspaceTree,
  NodeMetrics,
  RouterDecideResponseData,
  WorkspaceDirListing,
  WorkspaceFileContent,
} from "@kiro-desk/shared";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AgentIcon, FileIcon, InspectorIcon, MemoryIcon, PlugIcon, SidebarIcon } from "@/components/Icons";
import { AgentsManager } from "@/features/agents/AgentsManager";
import { AssetsManager } from "@/features/assets/AssetsManager";
import { McpManager } from "@/features/mcp/McpManager";
import { MemoryManager } from "@/features/memory/MemoryManager";
import { AccountMenu } from "@/features/auth/AccountMenu";
import { type Board, BoardsPanel } from "@/features/boards/BoardsPanel";
import { type ProjectInfo, ProjectsPanel } from "@/features/projects/ProjectsPanel";
import type { SessionUser } from "@/lib/auth-constants";
import { boardHeaders, getActiveProject, setActiveBoard, setActiveProject, withProject } from "@/lib/board";

import { Composer } from "./Composer";
import type { CapabilityId } from "./Guide";
import { type CrewMember, type CrewState, streamAgent, synthesisPrompt } from "./crew";
import { type BoardFact, Conversation } from "./Conversation";
import { Inspector, type InspectorTab, type WorkflowDetail, type WorkflowRun } from "./Inspector";
import { Sidebar } from "./Sidebar";
import type { ActivityStep, ChatSummary, KiroBalance, ModeSelection, SavedTurn, UsageInfo } from "./types";

const DEFAULT_SESSION_ID = "desk-draft";
const COCKPIT_HEADER = { "X-Requested-With": "KiroDesk-Cockpit" };

function getActiveBoardKey(): string {
  return boardHeaders()["X-KD-Board"] ?? "default";
}

function redirectIfSignedOut(status: number): void {
  if (status === 401) window.location.assign("/login");
}

async function apiGet<T>(path: string): Promise<ApiEnvelope<T>> {
  const res = await fetch(path, { method: "GET", cache: "no-store" });
  if (res.status === 401) window.location.assign("/login");
  return (await res.json().catch(() => ({ ok: false, meta: { request_id: "" } }))) as ApiEnvelope<T>;
}

async function apiSend<T>(path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<ApiEnvelope<T>> {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json", ...COCKPIT_HEADER },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) window.location.assign("/login");
  return (await res.json().catch(() => ({ ok: false, meta: { request_id: "" } }))) as ApiEnvelope<T>;
}

function fmtCredits(n: number): string {
  return n >= 1 ? n.toFixed(2) : n.toFixed(3);
}

async function bffGet<T>(path: string): Promise<ApiEnvelope<T>> {
  const scoped = /^kiro\/(workspace|capabilities|agents|workflows)/.test(path) ? withProject(path) : path;
  const res = await fetch(`/api/desk/${scoped}`, { method: "GET", cache: "no-store", headers: boardHeaders() });
  redirectIfSignedOut(res.status);
  return (await res.json()) as ApiEnvelope<T>;
}

async function bffPost<T>(path: string, body: unknown): Promise<ApiEnvelope<T>> {
  const res = await fetch(`/api/desk/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...COCKPIT_HEADER, ...boardHeaders() },
    body: JSON.stringify(body),
  });
  redirectIfSignedOut(res.status);
  return (await res.json()) as ApiEnvelope<T>;
}

function parentPath(current: string): string {
  if (!current || current === ".") return ".";
  const parts = current.split("/").filter(Boolean);
  parts.pop();
  return parts.length ? parts.join("/") : ".";
}

function toSteps(events: KiroProgressEvent[]): ActivityStep[] {
  return events
    .filter((ev) => ev.type !== "delta" && ev.type !== "result")
    .slice(0, 120)
    .map((ev) => ({ type: ev.type, tool: ev.tool, summary: ev.summary.slice(0, 160) }));
}

function parseSteps(raw: unknown): ActivityStep[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return parsed
      .filter((s): s is ActivityStep => typeof s === "object" && s !== null && typeof (s as ActivityStep).summary === "string")
      .map((s) => ({ type: String(s.type), tool: s.tool ?? null, summary: s.summary }));
  } catch {
    return undefined;
  }
}

export function DeskShell({ user }: { user: SessionUser }) {
  const [status, setStatus] = useState<KiroStatusData | null>(null);
  const [metrics, setMetrics] = useState<NodeMetrics | null>(null);
  const [workspaceTree, setWorkspaceTree] = useState<KiroWorkspaceTree | null>(null);
  const [selectedKiroFile, setSelectedKiroFile] = useState<KiroFilePayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [chatId, setChatId] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  const [turns, setTurns] = useState<SavedTurn[]>([]);
  const [usage, setUsage] = useState<UsageInfo | null>(null);
  const [kiroBalance, setKiroBalance] = useState<KiroBalance | null>(null);
  const [boards, setBoards] = useState<Board[]>([]);
  const [boardsLoaded, setBoardsLoaded] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [cloudUrl, setCloudUrl] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectId, setProjectId] = useState("default");
  const [canCreateProject, setCanCreateProject] = useState(false);
  const sessionId = chatId ?? DEFAULT_SESSION_ID;
  const abortRef = useRef<AbortController | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  // `board|project` that refreshCockpit chose on its own, so the reload effect can skip it once.
  const selfPicked = useRef<string | null>(null);

  const [capabilities, setCapabilities] = useState<KiroCapabilities | null>(null);
  const [agentName, setAgentName] = useState("");
  const [consultAgents, setConsultAgents] = useState<string[]>([]);
  const [crew, setCrew] = useState<CrewState | null>(null);
  const [failedRun, setFailedRun] = useState<{ text: string; opts: Parameters<typeof executeRun>[1] } | null>(null);
  const [liveWorkflow, setLiveWorkflow] = useState<string | null>(null);
  const [chatOpening, setChatOpening] = useState(false);  const [kiroMode, setKiroMode] = useState<"default" | "spec">("default");
  const [mcpServers, setMcpServers] = useState<string[]>([]);
  const [modelId, setModelId] = useState("");
  const [effort, setEffort] = useState<"" | KiroEffort>("");
  const [kiroSessionId, setKiroSessionId] = useState<string | null>(null);
  const [pending, setPending] = useState<KiroInteractionPayload | null>(null);
  const [creditsUsedTotal, setCreditsUsedTotal] = useState(0);

  const [modeSelection, setModeSelection] = useState<ModeSelection>("auto");
  const [prompt, setPrompt] = useState("");
  const [creditsSavedTotal, setCreditsSavedTotal] = useState(0);
  const [events, setEvents] = useState<KiroProgressEvent[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("chat");
  // Bumped by "Workflows & specs" so the Board tab scrolls past the account and node cards.
  const [focusWork, setFocusWork] = useState<number | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [approvalTool, setApprovalTool] = useState("patch");
  const [approvalTarget, setApprovalTarget] = useState("apps/api/app/main.py");
  const [approvalReason, setApprovalReason] = useState("Apply spec update");
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);

  const [dirListing, setDirListing] = useState<WorkspaceDirListing | null>(null);
  const [openedFile, setOpenedFile] = useState<WorkspaceFileContent | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const loadWorkspaceDir = useCallback(async (relPath: string) => {
    setFileError(null);
    const res = await bffGet<WorkspaceDirListing>(`edge/files?path=${encodeURIComponent(relPath)}`);
    if (!res.ok || !res.data) {
      setFileError(res.error?.message || "Unable to list workspace directory.");
      return;
    }
    setDirListing(res.data);
  }, []);

  const refreshCockpit = useCallback(async () => {
    setLoadError(null);
    try {
      const boardsRes = await apiGet<{ boards: Board[]; cloud_url: string | null }>("/api/boards");
      if (!boardsRes.ok || !boardsRes.data) {
        setLoadError(boardsRes.error?.message || "Could not load your boards.");
        setChatsLoaded(true);
        return;
      }
      const list = boardsRes.data.boards;
      setBoards(list);
      setBoardsLoaded(true);
      setCloudUrl(boardsRes.data.cloud_url);
      let remembered: string | null = null;
      try {
        remembered = window.localStorage.getItem("kd.board");
      } catch {
        remembered = null;
      }
      const pick =
        list.find((b) => b.id === boardId) ?? list.find((b) => b.id === remembered) ?? list.find((b) => b.online) ?? list[0] ?? null;
      setActiveBoard(pick?.id ?? null);

      if (!pick) {
        setBoardId(null);
        // No board: nothing below can be answered, and chats belong to boards. Show onboarding only.
        setStatus(null);
        setMetrics(null);
        setWorkspaceTree(null);
        setApprovals([]);
        setCapabilities(null);
        setProjects([]);
        setDirListing(null);
        setChats([]);
        setChatId(null);
        setTurns([]);
        setKiroSessionId(null);
        setPending(null);
        setInspectorOpen(false);
        const usageRes = await apiGet<UsageInfo>("/api/usage");
        if (usageRes.ok && usageRes.data) setUsage(usageRes.data);
        setChatsLoaded(true);
        return;
      }

      let nextProject = projectId;
      const projectsRes = await bffGet<{ projects: ProjectInfo[]; can_create: boolean }>("kiro/projects");
      if (projectsRes.ok && projectsRes.data) {
        const list = projectsRes.data.projects;
        setProjects(list);
        setCanCreateProject(projectsRes.data.can_create);
        let remembered: string | null = null;
        try {
          remembered = window.localStorage.getItem(`kd.project.${getActiveBoardKey()}`);
        } catch {
          remembered = null;
        }
        const pickProject = list.find((p) => p.id === projectId) ?? list.find((p) => p.id === remembered) ?? list[0];
        nextProject = pickProject?.id ?? "default";
        setActiveProject(nextProject);
      }
      // Board and project are set together, once both are known. This load already covers them,
      // so the effect below must not start a second, identical load when they change.
      if (pick.id !== boardId || nextProject !== projectId) selfPicked.current = `${pick.id}|${nextProject}`;
      setBoardId(pick.id);
      setProjectId(nextProject);

      const [statusRes, treeRes, metricsRes, approvalsRes, capsRes, chatsRes, usageRes] = await Promise.all([
        bffGet<KiroStatusData>(`kiro/status?session_id=${encodeURIComponent(sessionId)}`),
        bffGet<KiroWorkspaceTree>("kiro/workspace"),
        bffGet<NodeMetrics>("edge/metrics"),
        bffGet<{ approvals: ApprovalRecord[] }>(`approvals?session_id=${encodeURIComponent(sessionId)}`),
        bffGet<KiroCapabilities>("kiro/capabilities"),
        apiGet<{ chats: ChatSummary[] }>("/api/chats"),
        apiGet<UsageInfo>("/api/usage"),
      ]);

      if (statusRes.ok && statusRes.data) setStatus(statusRes.data);
      else setLoadError(statusRes.error?.message || "The board is unavailable.");
      if (treeRes.ok && treeRes.data) setWorkspaceTree(treeRes.data);
      if (metricsRes.ok && metricsRes.data) setMetrics(metricsRes.data);
      if (approvalsRes.ok && approvalsRes.data) setApprovals(approvalsRes.data.approvals);
      if (capsRes.ok && capsRes.data) setCapabilities(capsRes.data);
      if (chatsRes.ok && chatsRes.data) setChats(chatsRes.data.chats);
      if (usageRes.ok && usageRes.data) setUsage(usageRes.data);
      setChatsLoaded(true);

      await loadWorkspaceDir(".");
    } catch {
      setLoadError("Unable to reach KiroDesk. Check your connection and try again.");
      setChatsLoaded(true);
    }
  }, [loadWorkspaceDir, sessionId, boardId, projectId]);

  // Reload when the board or project changes, except when refreshCockpit picked them itself.
  useEffect(() => {
    const picked = selfPicked.current;
    selfPicked.current = null;
    if (picked === `${boardId}|${projectId}`) return;
    void refreshCockpit();
  }, [refreshCockpit, boardId, projectId]);

  // On narrow screens the sidebar starts closed.
  useEffect(() => {
    if (window.matchMedia("(max-width: 900px)").matches) setSidebarOpen(false);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSidebarOpen(true);
        window.setTimeout(() => searchRef.current?.focus(), 0);
      } else if (e.key === "Escape" && isStreaming && !document.querySelector("dialog[open]")) {
        abortRef.current?.abort();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        handleNewChat();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStreaming]);

  // Workflow history comes from Kiro itself (ACP) and refreshes while the Board tab is open.
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [workflowRunsAvailable, setWorkflowRunsAvailable] = useState(true);
  const [workflowDetail, setWorkflowDetail] = useState<WorkflowDetail | null>(null);

  const loadWorkflowRuns = useCallback(async () => {
    const res = await bffGet<{ runs: WorkflowRun[]; available: boolean }>("kiro/workflows/runs");
    if (res.ok && res.data) {
      setWorkflowRuns(res.data.runs);
      setWorkflowRunsAvailable(res.data.available);
    }
  }, []);

  useEffect(() => {
    if (!inspectorOpen || inspectorTab !== "board") return;
    void loadWorkflowRuns();
  }, [inspectorOpen, inspectorTab, loadWorkflowRuns, boardId, projectId]);

  async function openWorkflowRun(id: string) {
    const res = await bffGet<WorkflowDetail>(`kiro/workflows/runs/${id}`);
    if (res.ok && res.data) setWorkflowDetail(res.data);
  }

  async function runWorkflow(name: string, input: string) {
    if (isStreaming) return;
    if (window.matchMedia("(max-width: 900px)").matches) setInspectorOpen(false);
    await executeRun(`Run workflow ${name}${input.trim() ? `: ${input.trim()}` : ""}`, { workflow: name, workflowInput: input });
    void loadWorkflowRuns();
  }

  // Task progress for every spec: count checked boxes in each tasks.md.
  const [specProgress, setSpecProgress] = useState<Array<{ name: string; done: number; total: number }>>([]);
  useEffect(() => {
    const specs = workspaceTree?.specs ?? [];
    let cancelled = false;
    void (async () => {
      const rows: Array<{ name: string; done: number; total: number }> = [];
      for (const spec of specs) {
        const tasks = spec.files.find((f) => f.name === "tasks.md");
        if (!tasks) continue;
        const res = await bffGet<KiroFilePayload>(`kiro/workspace/file?path=${encodeURIComponent(tasks.path)}`);
        if (!res.ok || !res.data) continue;
        const lines = res.data.content.split("\n");
        const done = lines.filter((l) => /^\s*-\s\[[xX]\]/.test(l)).length;
        const open = lines.filter((l) => /^\s*-\s\[\s\]/.test(l)).length;
        if (done + open > 0) rows.push({ name: spec.name, done, total: done + open });
      }
      if (!cancelled) setSpecProgress(rows);
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceTree]);

  async function inspectKiroFile(relPath: string) {
    const res = await bffGet<KiroFilePayload>(`kiro/workspace/file?path=${encodeURIComponent(relPath)}`);
    if (res.ok && res.data) setSelectedKiroFile(res.data);
  }

  async function inspectWorkspaceFile(relPath: string) {
    setFileError(null);
    const res = await bffGet<WorkspaceFileContent>(`edge/file?path=${encodeURIComponent(relPath)}`);
    if (!res.ok || !res.data) {
      setFileError(res.error?.message || "File read blocked.");
      return;
    }
    setOpenedFile(res.data);
  }

  // The board's Kiro plan balance. Reading it takes the board several seconds, so it loads on its
  // own and never holds up the cockpit. Only owners may see the board's Kiro account.
  const isOwner = user.role === "owner";
  const loadKiroBalance = useCallback(
    async (refresh = false) => {
      if (!isOwner) return;
      const res = await bffGet<{ usage: KiroBalance }>(`kiro/auth/usage${refresh ? "?refresh=true" : ""}`).catch(() => null);
      setKiroBalance(res?.ok && res.data ? res.data.usage : null);
    },
    [isOwner],
  );

  useEffect(() => {
    setKiroBalance(null);
    if (boardId) void loadKiroBalance();
  }, [boardId, loadKiroBalance]);

  const reloadChatList = useCallback(async () => {
    const [chatsRes, usageRes] = await Promise.all([apiGet<{ chats: ChatSummary[] }>("/api/chats"), apiGet<UsageInfo>("/api/usage")]);
    if (chatsRes.ok && chatsRes.data) setChats(chatsRes.data.chats);
    if (usageRes.ok && usageRes.data) setUsage(usageRes.data);
  }, []);



  async function ensureChat(firstPrompt: string): Promise<string | null> {
    if (chatId) return chatId;
    const res = await apiSend<{ chat: ChatSummary }>("/api/chats", "POST", {
      title: firstPrompt.slice(0, 60),
      agent: agentName || null,
      mode: kiroMode,
      model: modelId || null,
      mcp_servers: mcpServers,
      board_id: boardId,
      project: projectId,
    });
    if (!res.ok || !res.data) {
      setLoadError(res.error?.message || "Could not create the chat.");
      return null;
    }
    setChatId(res.data.chat.id);
    return res.data.chat.id;
  }

  async function saveTurns(
    activeChat: string,
    userText: string,
    collected: KiroProgressEvent[],
    result: KiroResultPayload,
    durationMs: number,
    o: { agent?: string; skipUser?: boolean; label?: string } = {},
  ) {
    const body = result.output || (result.pending ? `Waiting for your decision: ${result.pending.question}` : "");
    const answer = o.label ? `**${o.label}**

${body}` : body;
    const credits = typeof result.credits_used === "number" ? result.credits_used : 0;
    const steps = toSteps(collected);

    setTurns((prev) => [...prev, { role: "assistant", content: answer, credits, model: modelId || null, durationMs, steps }]);
    await apiSend(`/api/chats/${activeChat}/turns`, "POST", {
      turns: [
        ...(o.skipUser ? [] : [{ role: "user", content: userText.slice(0, 19000) }]),
        { role: "assistant", content: answer.slice(0, 19000), events: steps, credits },
      ],
      ...(result.kiro_session_id && !o.label ? { kiro_session_id: result.kiro_session_id } : {}),
      agent: (o.agent ?? agentName) || null,
      mode: kiroMode,
      model: modelId || null,
      mcp_servers: mcpServers,
    });
    await reloadChatList();
    if (credits > 0) void loadKiroBalance(true);
  }

  async function executeRun(promptText: string, opts: { resumeId?: string | null; approveTools?: string[]; agent?: string; skipUser?: boolean; label?: string; workflow?: string; workflowInput?: string; retry?: boolean } = {}) {
    const runAgent = opts.agent ?? agentName;
    const trimmed = promptText.trim();
    if (!trimmed || isStreaming) return;

    setIsStreaming(true);
    setEvents([]);
    setPending(null);
    setLoadError(null);
    setFailedRun({ text: trimmed, opts });
    setLiveWorkflow(opts.workflow ?? null);
    if (!opts.skipUser && !opts.retry) setTurns((prev) => [...prev, { role: "user", content: trimmed }]);

    const kiroOptions = Boolean(opts.workflow) || Boolean(runAgent) || kiroMode === "spec" || mcpServers.length > 0 || Boolean(opts.resumeId);
    const modeOverride: EngineMode | null = kiroOptions ? "kiro_cli" : modeSelection === "auto" ? null : (modeSelection as EngineMode);

    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = performance.now();

    try {
      const activeChat = await ensureChat(opts.workflow ? `Workflow · ${opts.workflow}` : trimmed);
      if (!activeChat) return;

      if (!opts.resumeId) {
        const routeRes = await bffPost<RouterDecideResponseData>("router/decide", { prompt: trimmed, mode_override: modeOverride, history: [] });
        if (routeRes.ok && routeRes.data && routeRes.data.decision.estimated_credits_saved > 0) {
          setCreditsSavedTotal((prev) => prev + routeRes.data!.decision.estimated_credits_saved);
        }
      }

      const streamRes = await fetch("/api/desk/kiro/runs/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...COCKPIT_HEADER, ...boardHeaders() },
        body: JSON.stringify({
          session_id: activeChat,
          prompt: trimmed,
          mode_override: modeOverride,
          agent: runAgent || null,
          mode: kiroMode === "spec" ? "spec" : null,
          model: modelId || null,
          effort: effort || null,
          resume_id: opts.resumeId ?? null,
          approve_tools: opts.approveTools ?? [],
          mcp_servers: mcpServers,
          project: projectId === "default" ? null : projectId,
          workflow: opts.workflow ?? null,
          workflow_input: opts.workflowInput ?? null,
        }),
        signal: controller.signal,
      });

      redirectIfSignedOut(streamRes.status);
      if (!streamRes.ok || !streamRes.body) {
        const errBody = (await streamRes.json().catch(() => null)) as ApiEnvelope<unknown> | null;
        setLoadError(errBody?.error?.message || `The run could not start (HTTP ${streamRes.status}).`);
        return;
      }

      const reader = streamRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const collected: KiroProgressEvent[] = [];
      let finalResult: KiroResultPayload | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let idx: number;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx).replace(/\r$/, "");
          buffer = buffer.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          const rawJson = line.slice(5).trim();
          if (!rawJson) continue;
          try {
            const ev = JSON.parse(rawJson) as KiroProgressEvent;
            collected.push(ev);
            setEvents((prev) => [...prev, ev]);
            if (ev.type === "result") {
              const result = ev.payload as unknown as KiroResultPayload;
              finalResult = result;
              if (typeof result.credits_used === "number") setCreditsUsedTotal((prev) => prev + result.credits_used);
              if (result.kiro_session_id && !opts.label) setKiroSessionId(result.kiro_session_id);
              setPending(result.status === "awaiting_input" ? (result.pending ?? null) : null);
            }
          } catch {
            // Ignore partial or non-JSON keep-alive lines.
          }
        }
      }

      if (finalResult) {
        await saveTurns(activeChat, trimmed, collected, finalResult, Math.round(performance.now() - startedAt), {
          agent: runAgent,
          skipUser: opts.skipUser,
          label: opts.label,
        });
        setEvents([]);
        setFailedRun(null);
      } else {
        const failure = [...collected].reverse().find((ev) => ev.type === "error");
        setLoadError(failure?.summary || "The run ended without a result. Check the board and try again.");
        setEvents([]);
      }

      const statusRes = await bffGet<KiroStatusData>(`kiro/status?session_id=${encodeURIComponent(activeChat)}`);
      if (statusRes.ok && statusRes.data) setStatus(statusRes.data);
    } catch (err) {
      setLoadError(
        err instanceof DOMException && err.name === "AbortError"
          ? "Run stopped. Anything already started on the board may still finish."
          : "The connection to the board was interrupted.",
      );
    } finally {
      abortRef.current = null;
      setLiveWorkflow(null);
      setIsStreaming(false);
    }
  }

  /** Crew run: every selected agent works on the request at the same time, then a lead merges the answers. */
  async function runCrew(question: string, agents: string[]) {
    if (!question || isStreaming) return;
    setIsStreaming(true);
    setLoadError(null);
    setTurns((prev) => [...prev, { role: "user", content: question }]);
    const controller = new AbortController();
    abortRef.current = controller;
    const started = performance.now();
    const members: CrewMember[] = agents.map((agent) => ({ agent, status: "running", text: "", steps: 0, credits: 0, ms: 0 }));
    const push = (phase: CrewState["phase"], synthesis = "") => setCrew({ phase, members: members.map((m) => ({ ...m })), synthesis });
    push("members");

    try {
      const activeChat = await ensureChat(question);
      if (!activeChat) return;
      const base = activeChat.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
      const project = projectId === "default" ? null : projectId;

      await Promise.all(
        members.map(async (m, i) => {
          const t0 = performance.now();
          try {
            const r = await streamAgent({
              agent: m.agent,
              sessionId: `${base}-c${i}`,
              prompt: question,
              mcpServers,
              model: modelId,
              project,
              signal: controller.signal,
              onDelta: (t) => {
                m.text += t;
                push("members");
              },
              onStep: () => {
                m.steps += 1;
                push("members");
              },
            });
            m.text = r.output || m.text;
            m.credits = r.credits;
            m.status = r.pendingQuestion ? "error" : "done";
            if (r.pendingQuestion) m.note = `Needs a decision: ${r.pendingQuestion}. Run this agent on its own to answer it.`;
          } catch (err) {
            m.status = "error";
            m.note = err instanceof DOMException && err.name === "AbortError" ? "Stopped." : err instanceof Error ? err.message : "Failed.";
          } finally {
            m.ms = Math.round(performance.now() - t0);
            push("members");
          }
        }),
      );

      const usable = members.filter((m) => m.status === "done" && m.text.trim());
      let final = "";
      let leadCredits = 0;
      if (usable.length > 1 && !controller.signal.aborted) {
        push("synthesis");
        try {
          const r = await streamAgent({
            agent: "",
            sessionId: `${base}-c${agents.length}`,
            prompt: synthesisPrompt(question, usable),
            mcpServers: [],
            model: modelId,
            project,
            signal: controller.signal,
            onDelta: (t) => {
              final += t;
              push("synthesis", final);
            },
            onStep: () => undefined,
          });
          final = r.output || final;
          leadCredits = r.credits;
        } catch {
          final = "";
        }
      }
      push("done", final);

      const turnsOut = [
        ...members
          .filter((m) => m.text.trim())
          .map((m) => ({ role: "assistant" as const, content: `**${m.agent}**\n\n${m.text}`.slice(0, 19000), credits: m.credits })),
        ...(final ? [{ role: "assistant" as const, content: `**Crew summary**\n\n${final}`.slice(0, 19000), credits: leadCredits }] : []),
      ];
      const total = members.reduce((n, m) => n + m.credits, 0) + leadCredits;
      setCreditsUsedTotal((prev) => prev + total);
      setTurns((prev) => [
        ...prev,
        ...turnsOut.map((t) => ({
          role: t.role,
          content: t.content,
          credits: t.credits,
          model: modelId || null,
          durationMs: Math.round(performance.now() - started),
        })),
      ]);
      setCrew(null);
      await apiSend(`/api/chats/${activeChat}/turns`, "POST", {
        turns: [{ role: "user", content: question.slice(0, 19000) }, ...turnsOut],
        agent: null,
        mode: kiroMode,
        model: modelId || null,
        mcp_servers: mcpServers,
      });
      await reloadChatList();
      if (total > 0) void loadKiroBalance(true);
    } catch {
      setLoadError("The crew run was interrupted.");
      setCrew(null);
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
    }
  }

  function stopRun() {
    abortRef.current?.abort();
  }

  async function handleSubmit() {
    const text = prompt;
    const resumeId = kiroSessionId && !pending ? kiroSessionId : null;
    setPrompt("");
    if (consultAgents.length > 1 && !kiroSessionId) {
      await runCrew(text.trim(), consultAgents);
      return;
    }
    await executeRun(text, { resumeId });
  }

  async function handleInteractionAnswer(text: string, approveTools: string[] = []) {
    if (!kiroSessionId) return;
    await executeRun(text, { resumeId: kiroSessionId, approveTools });
  }

  function resetConversation() {
    setFailedRun(null);
    setChatId(null);
    setKiroSessionId(null);
    setPending(null);
    setEvents([]);
    setTurns([]);
    setCreditsUsedTotal(0);
    setMcpServers([]);
    setLoadError(null);
  }

  function selectBoard(id: string) {
    if (isStreaming || id === boardId) return;
    setActiveBoard(id);
    setBoardId(id);
    try {
      window.localStorage.setItem("kd.board", id);
    } catch {
      /* storage unavailable */
    }
    resetConversation();
    setStatus(null);
    setMetrics(null);
    setWorkspaceTree(null);
    setCapabilities(null);
  }

  function selectProject(id: string) {
    if (isStreaming || id === projectId) return;
    setActiveProject(id);
    setProjectId(id);
    try {
      window.localStorage.setItem(`kd.project.${getActiveBoardKey()}`, id);
    } catch {
      /* storage unavailable */
    }
    resetConversation();
    setWorkspaceTree(null);
    setCapabilities(null);
  }

  function handleNewChat() {
    if (isStreaming) return;
    resetConversation();
    if (window.matchMedia("(max-width: 900px)").matches) setSidebarOpen(false);
  }

  async function selectChat(id: string) {
    if (isStreaming || id === chatId) return;
    setChatOpening(true);
    const res = await apiGet<{
      chat: ChatSummary;
      turns: Array<{ role: "user" | "assistant"; content: string; credits: number; events?: string | null }>;
    }>(`/api/chats/${id}`).finally(() => setChatOpening(false));
    if (!res.ok || !res.data) {
      setLoadError(res.error?.message || "Could not open that chat.");
      return;
    }
    const { chat } = res.data;
    resetConversation();
    if (chat.project && chat.project !== projectId && projects.some((p) => p.id === chat.project)) {
      setActiveProject(chat.project);
      setProjectId(chat.project);
    }
    if (chat.board_id && chat.board_id !== boardId && boards.some((b) => b.id === chat.board_id)) {
      setActiveBoard(chat.board_id);
      setBoardId(chat.board_id);
    }
    setChatId(chat.id);
    setTurns(
      res.data.turns.map((t) => ({
        role: t.role,
        content: t.content,
        credits: t.credits,
        model: t.role === "assistant" ? chat.model : null,
        steps: t.role === "assistant" ? parseSteps(t.events) : undefined,
      })),
    );
    setKiroSessionId(chat.kiro_session_id);
    setAgentName(chat.agent ?? "");
    setKiroMode(chat.mode === "spec" ? "spec" : "default");
    setModelId(chat.model ?? "");
    try {
      const parsed: unknown = chat.mcp_servers ? JSON.parse(chat.mcp_servers) : [];
      setMcpServers(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
    } catch {
      setMcpServers([]);
    }
    if (window.matchMedia("(max-width: 900px)").matches) setSidebarOpen(false);
  }

  async function togglePin(chat: ChatSummary) {
    const res = await apiSend(`/api/chats/${chat.id}`, "PATCH", { pinned: !chat.pinned });
    if (!res.ok) setLoadError(res.error?.message || "Could not update the chat.");
    await reloadChatList();
  }

  async function renameChat(chat: ChatSummary, title: string) {
    const res = await apiSend(`/api/chats/${chat.id}`, "PATCH", { title });
    if (!res.ok) setLoadError(res.error?.message || "Could not rename the chat.");
    await reloadChatList();
  }

  async function deleteChat(chat: ChatSummary) {
    if (!window.confirm(`Delete “${chat.title}”? This cannot be undone.`)) return;
    const res = await apiSend(`/api/chats/${chat.id}`, "DELETE");
    if (!res.ok) {
      setLoadError(res.error?.message || "Could not delete the chat.");
      return;
    }
    if (chat.id === chatId) resetConversation();
    await reloadChatList();
  }

  async function handleCreateApproval(e: FormEvent) {
    e.preventDefault();
    setApprovalNotice(null);
    const res = await bffPost<{ approval: ApprovalRecord }>("approvals", {
      session_id: sessionId,
      tool: approvalTool,
      target: approvalTarget,
      reason: approvalReason,
    });
    if (!res.ok || !res.data) {
      setApprovalNotice(res.error?.message || "Action rejected by guardrails.");
      return;
    }
    setApprovals((prev) => [res.data!.approval, ...prev]);
  }

  async function handleApprovalDecision(id: string, decision: "approved" | "rejected") {
    setApprovalNotice(null);
    const res = await bffPost<{ approval: ApprovalRecord }>(`approvals/${id}/decision`, { decision });
    if (!res.ok || !res.data) {
      setApprovalNotice(res.error?.message || "Failed to record decision.");
      return;
    }
    setApprovals((prev) => prev.map((item) => (item.id === id ? res.data!.approval : item)));
  }

  /** Each guide card sets the chat up (agent, mode, tools, crew) and drafts a first message the user can edit. */
  function applyCapability(id: CapabilityId) {
    if (isStreaming) return;
    if (turns.length > 0 || kiroSessionId) handleNewChat(); // a started session keeps its agent and tools
    const known = new Set((capabilities?.agents ?? []).map((a) => a.name));
    const pick = (...names: string[]) => names.filter((n) => known.has(n));
    const hasBoardTools = (capabilities?.mcp_catalog ?? []).some((s) => s.name === "board");

    setAgentName("");
    setKiroMode("default");
    setConsultAgents([]);
    setMcpServers([]);

    if (id === "board") {
      setPrompt("Summarise this board's temperature, CPU, memory, disk, and running services in a clean table.");
    } else if (id === "spec") {
      setKiroMode("spec");
      setPrompt("Help me write a spec for a new feature. Start by asking what problem it solves.");
    } else if (id === "specialist") {
      const [agent] = pick("kd-inspector", "kd-board-ops");
      if (agent) setAgentName(agent);
      setPrompt("Inspect this workspace read-only and tell me what looks risky and which spec tasks are still open.");
    } else if (id === "crew") {
      const crew = pick("kd-inspector", "kd-spec-writer", "kd-board-ops");
      if (crew.length >= 2) setConsultAgents(crew.slice(0, 2));
      setPrompt("Review this project: what is missing, what is risky, and what should we do next?");
    } else if (id === "workflow") {
      setInspectorTab("board");
      setInspectorOpen(true);
      return;
    } else if (id === "review") {
      void runWorkflow("release-gate", "the current changes");
      return;
    }
    window.setTimeout(() => document.getElementById("kd-prompt")?.focus(), 0);
  }

  const pendingApprovals = approvals.filter((a) => a.status === "pending").length;

  const [greeting, setGreeting] = useState("Welcome back");
  useEffect(() => {
    const hour = new Date().getHours();
    const part = hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    setGreeting(`${part}, ${user.email.split("@")[0] || "there"}`);
  }, [user.email]);

  const boardFacts = useMemo<BoardFact[]>(() => {
    if (!metrics) return [];
    const facts: BoardFact[] = [
      {
        key: "cpu",
        icon: "cpu",
        label: metrics.load_avg ? `${metrics.cpu_count} CPUs · ${metrics.load_avg[0].toFixed(2)}` : `${metrics.cpu_count} CPUs`,
      },
    ];
    if (metrics.memory) {
      facts.push({
        key: "mem",
        label: `RAM ${metrics.memory.used_gb}/${metrics.memory.total_gb} GB`,
        tone: metrics.memory.used_pct >= 85 ? "warn" : undefined,
      });
    }
    if (metrics.temp_c != null) {
      facts.push({
        key: "temp",
        icon: "thermo",
        label: `${metrics.temp_c}°C`,
        tone: metrics.temp_c >= 75 ? "warn" : undefined,
      });
    }
    const diskPct = metrics.disk.used_pct ?? (metrics.disk.total_gb ? Math.round((metrics.disk.used_gb / metrics.disk.total_gb) * 100) : 0);
    facts.push({
      key: "disk",
      icon: "disk",
      label: `${metrics.disk.free_gb} GB free`,
      tone: diskPct >= 90 ? "warn" : undefined,
    });
    const specs = workspaceTree?.specs.length ?? 0;
    if (specs) {
      const doneTasks = specProgress.reduce((n, s) => n + s.done, 0);
      const totalTasks = specProgress.reduce((n, s) => n + s.total, 0);
      facts.push({
        key: "specs",
        icon: "spec",
        label: totalTasks > 0 ? `${specs} specs · ${doneTasks}/${totalTasks}` : `${specs} spec${specs === 1 ? "" : "s"}`,
      });
    }
    return facts;
  }, [metrics, workspaceTree, specProgress]);
  const board = boards.find((b) => b.id === boardId) ?? null;
  const noBoard = boardsLoaded && boards.length === 0;
  const boardName = board?.name ?? "your board";
  const project = projects.find((p) => p.id === projectId);
  // Chats run on a board and resume there: list only the selected board's chats.
  const boardChats = useMemo(() => (boardId ? chats.filter((c) => c.board_id === boardId) : []), [chats, boardId]);
  const currentChat = boardChats.find((c) => c.id === chatId);
  const online = Boolean(board?.online) || (board === null && Boolean(status));

  const context = useMemo<Array<[string, string]>>(
    () => [
      ["Board", boardName],
      ["Project", project?.name ?? "Main workspace"],
      ["Agent", agentName || "Default"],
      ["Workflow", kiroMode === "spec" ? "Spec" : "Chat"],
      ["MCP servers", mcpServers.length ? mcpServers.join(", ") : "none"],
      ["Model", modelId || "Account default"],
    ],
    [boardName, project, agentName, kiroMode, mcpServers, modelId],
  );

  // Until the board list arrives we do not know whether to show the desk or onboarding: show neither.
  if (!boardsLoaded) {
    return (
      <div className="kd-boot" role="status" aria-live="polite">
        <BrandMark size={44} title={null} />
        {loadError ? (
          <>
            <p className="kd-boot-text">{loadError}</p>
            <button type="button" className="kd-btn kd-btn--primary" onClick={() => void refreshCockpit()}>
              Retry
            </button>
          </>
        ) : (
          <p className="kd-boot-text">Loading your boards…</p>
        )}
      </div>
    );
  }

  return (
    <div className="kd-app" data-sidebar={sidebarOpen ? "open" : "closed"} data-inspector={inspectorOpen ? "open" : "closed"}>
      <a className="kd-skip" href="#kd-main">
        Skip to conversation
      </a>

      {wizardOpen && (
        <BoardWizard
          cloudUrl={cloudUrl}
          onClose={(changed) => {
            setWizardOpen(false);
            if (changed) void refreshCockpit();
          }}
          onFinish={(id) => {
            setWizardOpen(false);
            try {
              window.localStorage.setItem("kd.board", id);
            } catch {
              /* storage unavailable */
            }
            resetConversation();
            // Selecting the board re-runs refreshCockpit, which loads the list including it.
            setActiveBoard(id);
            if (id === boardId) void refreshCockpit();
            else setBoardId(id);
          }}
        />
      )}

      {sidebarOpen && <button type="button" className="kd-backdrop" aria-label="Close sidebar" onClick={() => setSidebarOpen(false)} />}

      <Sidebar
        chats={boardChats}
        noBoard={noBoard}
        loaded={chatsLoaded}
        chatId={chatId}
        disabled={isStreaming}
        searchRef={searchRef}
        boardLabel={boardName}
        projectLabel={project?.name ?? "Main workspace"}
        online={online}
        boardsSlot={
          <BoardsPanel
            boards={boards}
            selected={boardId}
            cloudUrl={cloudUrl}
            isOwner={user.role === "owner"}
            disabled={isStreaming}
            onSelect={selectBoard}
            onChanged={() => void refreshCockpit()}
            onAddBoard={() => setWizardOpen(true)}
          />
        }
        projectSlot={
          <ProjectsPanel
            projects={projects}
            selected={projectId}
            canCreate={canCreateProject}
            isOwner={user.role === "owner"}
            disabled={isStreaming}
            onSelect={selectProject}
            onCreated={(id) => {
              setActiveProject(id);
              setProjectId(id);
            }}
          />
        }
        userSlot={<AccountMenu user={user} />}
        agentsSlot={
          <AgentsManager
            capabilities={capabilities}
            onChanged={() => void refreshCockpit()}
            triggerClassName="kd-nav-btn"
            label={
              <>
                <AgentIcon />
                <span>Agents</span>
              </>
            }
          />
        }
        assetsSlot={
          <AssetsManager
            tree={workspaceTree}
            isOwner={user.role === "owner"}
            onChanged={() => void refreshCockpit()}
            triggerClassName="kd-nav-btn"
            label={
              <>
                <FileIcon />
                <span>Project files</span>
              </>
            }
          />
        }
        mcpSlot={
          <McpManager
            isOwner={user.role === "owner"}
            onChanged={() => void refreshCockpit()}
            triggerClassName="kd-nav-btn"
            label={
              <>
                <PlugIcon />
                <span>Tool servers</span>
              </>
            }
          />
        }
        memorySlot={
          <MemoryManager
            isOwner={user.role === "owner"}
            triggerClassName="kd-nav-btn"
            label={
              <>
                <MemoryIcon />
                <span>Memory</span>
              </>
            }
          />
        }
        pendingApprovals={pendingApprovals}
        onOpenPanel={(tab, section) => {
          setInspectorTab(tab);
          setInspectorOpen(true);
          setFocusWork(section === "work" ? Date.now() : null);
          if (window.matchMedia("(max-width: 900px)").matches) setSidebarOpen(false);
        }}
        onNewChat={handleNewChat}
        onSelect={(id) => void selectChat(id)}
        onTogglePin={(chat) => void togglePin(chat)}
        onRename={(chat, title) => void renameChat(chat, title)}
        onDelete={(chat) => void deleteChat(chat)}
        onCollapse={() => setSidebarOpen(false)}
      />

      <div className="kd-center">
        <header className="kd-topbar">
          {!sidebarOpen && (
            <button type="button" className="kd-icon-btn" onClick={() => setSidebarOpen(true)} aria-label="Show sidebar">
              <SidebarIcon />
            </button>
          )}
          <h1 className="kd-chat-name" title={currentChat?.title}>
            {noBoard ? "Welcome" : (currentChat?.title ?? "New chat")}
          </h1>
          {/* Board, project, credits and details all describe a board: nothing to show without one. */}
          {!noBoard && (
            <div className="kd-crumbs" role="group" aria-label="Workspace">
              <button
                type="button"
                className="kd-crumb kd-crumb--btn"
                title="Open board telemetry and files"
                onClick={() => {
                  setInspectorTab("board");
                  setInspectorOpen(true);
                }}
              >
                <span className={`kd-status-dot${online ? " is-on" : ""}`} aria-hidden="true" />
                <span>{boardName}</span>
              </button>
              <span className="kd-crumb kd-crumb--project" title={project?.name ?? "Main workspace"}>
                {project?.name ?? "Main workspace"}
              </span>
            </div>
          )}
          {!noBoard && (
            <div className="kd-top-actions">
              {kiroBalance?.available && kiroBalance.limit != null && kiroBalance.remaining != null ? (
                <button
                  type="button"
                  className="kd-top-meter kd-top-meter--btn"
                  title={`${kiroBalance.plan ?? "Kiro"} plan on ${boardName}: ${fmtCredits(kiroBalance.used ?? 0)} of ${kiroBalance.limit} credits used${kiroBalance.resets_on ? `, resets on ${kiroBalance.resets_on}` : ""}. Open usage details.`}
                  aria-label={`Kiro credits left: ${fmtCredits(kiroBalance.remaining)} of ${kiroBalance.limit}`}
                  onClick={() => {
                    setInspectorTab("chat");
                    setInspectorOpen(true);
                  }}
                >
                  <span className="kd-top-meter-value">
                    {fmtCredits(kiroBalance.remaining)} / {kiroBalance.limit}
                  </span>
                  <span className="kd-top-meter-unit">credits left</span>
                  <span className="kd-top-meter-bar" aria-hidden="true">
                    <span style={{ inlineSize: `${Math.min(100, (kiroBalance.remaining / kiroBalance.limit) * 100)}%` }} />
                  </span>
                </button>
              ) : (
              <button
                type="button"
                className="kd-top-meter kd-top-meter--btn"
                title={
                  usage?.limit
                    ? `You have used ${usage.used.toFixed(2)} of your ${usage.limit} Kiro credits this month. Open usage details.`
                    : `Kiro credits you have used this month${usage ? `: ${usage.used.toFixed(2)}` : ""}. Open usage details.`
                }
                aria-label={
                  usage?.limit
                    ? `Kiro credits this month: ${usage.used.toFixed(2)} of ${usage.limit} used`
                    : `Kiro credits used this month: ${usage ? usage.used.toFixed(2) : "unknown"}`
                }
                onClick={() => {
                  setInspectorTab("chat");
                  setInspectorOpen(true);
                }}
              >
                <span className="kd-top-meter-value">
                  {usage ? `${usage.used >= 1 ? usage.used.toFixed(2) : usage.used.toFixed(3)}` : "–"}
                  {usage?.limit ? ` / ${usage.limit}` : ""}
                </span>
                <span className="kd-top-meter-unit">credits used this month</span>
                {usage?.limit ? (
                  <span className="kd-top-meter-bar" aria-hidden="true">
                    <span style={{ inlineSize: `${Math.min(100, (usage.used / usage.limit) * 100)}%` }} />
                  </span>
                ) : null}
              </button>
              )}
              <button
                type="button"
                className="kd-icon-btn"
                aria-label={pendingApprovals ? `Details, ${pendingApprovals} approval${pendingApprovals === 1 ? "" : "s"} waiting` : "Details"}
                aria-pressed={inspectorOpen}
                onClick={() => {
                  if (pendingApprovals && !inspectorOpen) setInspectorTab("approvals");
                  setInspectorOpen((v) => !v);
                }}
              >
                <InspectorIcon />
                {pendingApprovals > 0 && <span className="kd-badge-dot" aria-hidden="true" />}
              </button>
            </div>
          )}
        </header>

        <main id="kd-main" className="kd-main">
          {loadError && (
            <div className="kd-banner" role="alert">
              <span>{loadError}</span>
              <span className="kd-banner-actions">
                {failedRun && !isStreaming && (
                  <button
                    type="button"
                    className="kd-link-btn"
                    onClick={() => void executeRun(failedRun.text, { ...failedRun.opts, retry: true })}
                  >
                    Retry run
                  </button>
                )}
                <button type="button" className="kd-link-btn" onClick={() => void refreshCockpit()}>
                  Reload board
                </button>
                <button type="button" className="kd-link-btn" onClick={() => setLoadError(null)}>
                  Dismiss
                </button>
              </span>
            </div>
          )}

          <Conversation
            turns={turns}
            events={events}
            crew={crew}
            isStreaming={isStreaming}
            boardName={boardName}
            pending={pending}
            decisionBusy={isStreaming}
            onApplyCapability={applyCapability}
            onAnswer={(text, tools) => void handleInteractionAnswer(text, tools)}
            workflows={(workspaceTree?.workflows ?? []).map((w) => w.name.replace(/\.workflow\.(json|ya?ml)$/, ""))}
            onRunWorkflow={(name) => void runWorkflow(name, "")}
            liveWorkflow={liveWorkflow}
            loading={chatOpening}
            noBoard={noBoard}
            isOwner={user.role === "owner"}
            greeting={greeting}
            boardFacts={boardFacts}
            online={online}
            onInspectBoard={() => {
              setInspectorTab("board");
              setInspectorOpen(true);
            }}
            onAddBoard={() => setWizardOpen(true)}
          />

          {!noBoard && <Composer
            prompt={prompt}
            onPrompt={setPrompt}
            onSubmit={() => void handleSubmit()}
            onStop={stopRun}
            isStreaming={isStreaming}
            blocked={Boolean(pending)}
            resumable={Boolean(kiroSessionId)}
            locked={Boolean(kiroSessionId)}
            capabilities={capabilities}
            engine={modeSelection}
            onEngine={setModeSelection}
            agent={agentName}
            consult={consultAgents}
            onConsult={setConsultAgents}
            onAgent={setAgentName}
            workflow={kiroMode}
            onWorkflow={setKiroMode}
            mcpServers={mcpServers}
            onMcp={setMcpServers}
            model={modelId}
            onModel={setModelId}
            effort={effort}
            onEffort={setEffort}
            boardName={boardName}
          />}
        </main>
      </div>

      {inspectorOpen && !noBoard && (
        <Inspector
          tab={inspectorTab}
          onTab={(tab) => {
            setFocusWork(null);
            setInspectorTab(tab);
          }}
          focusWork={focusWork}
          onClose={() => setInspectorOpen(false)}
          usage={usage}
          kiroBalance={kiroBalance}
          boardId={boardId}
          boardName={boardName}
          isOwner={isOwner}
          onKiroChanged={() => void loadKiroBalance(true)}
          onBoardRemoved={() => {
            setInspectorOpen(false);
            setBoardId(null);
            void refreshCockpit();
          }}
          chatCredits={creditsUsedTotal}
          creditsSaved={creditsSavedTotal}
          status={status}
          context={context}
          metrics={metrics}
          workspaceTree={workspaceTree}
          selectedKiroFile={selectedKiroFile}
          onInspectKiroFile={(path) => void inspectKiroFile(path)}
          onCloseKiroFile={() => setSelectedKiroFile(null)}
          dirListing={dirListing}
          onLoadDir={(path) => void loadWorkspaceDir(path)}
          parentDir={parentPath(dirListing?.path ?? ".")}
          openedFile={openedFile}
          onOpenFile={(path) => void inspectWorkspaceFile(path)}
          onCloseFile={() => setOpenedFile(null)}
          fileError={fileError}
          approvals={approvals}
          onDecision={(id, decision) => void handleApprovalDecision(id, decision)}
          approvalForm={{
            tool: approvalTool,
            target: approvalTarget,
            reason: approvalReason,
            notice: approvalNotice,
            onTool: setApprovalTool,
            onTarget: setApprovalTarget,
            onReason: setApprovalReason,
            onCreate: (e) => void handleCreateApproval(e),
          }}
          manage={null}
          specProgress={specProgress}
          workflowRuns={workflowRuns}
          workflowRunsAvailable={workflowRunsAvailable}
          workflowDetail={workflowDetail}
          onOpenWorkflowRun={(id) => void openWorkflowRun(id)}
          onCloseWorkflowRun={() => setWorkflowDetail(null)}
          onRunWorkflow={(name, input) => void runWorkflow(name, input)}
          runDisabled={isStreaming}
          onApplyCapability={applyCapability}
        />
      )}
    </div>
  );
}

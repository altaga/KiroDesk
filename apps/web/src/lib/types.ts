export type EngineMode = "local" | "kiro_cli";

export type KiroEventType =
  | "progress"
  | "tool_call"
  | "approval_required"
  | "interaction"
  | "delta"
  | "result"
  | "error";

export type KiroStage =
  | "reading_spec"
  | "planning"
  | "tool_use"
  | "synthesizing"
  | "done";

export interface KiroProgressEvent {
  type: KiroEventType;
  mode: EngineMode;
  stage: KiroStage;
  tool: string | null;
  summary: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface KiroRunRequest {
  session_id: string;
  prompt: string;
  agent?: string | null;
  mode_override?: EngineMode | null;
  mode?: "default" | "spec" | null;
  model?: string | null;
  effort?: KiroEffort | null;
  resume_id?: string | null;
  approve_tools?: string[];
  mcp_servers?: string[];
}

export type KiroEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface KiroInteractionOption {
  id: string;
  name: string;
  kind: string;
}

/** A question or tool-approval prompt that stopped the run and awaits the operator. */
export interface KiroInteractionPayload {
  interaction_type: string;
  question: string;
  options: KiroInteractionOption[];
  tool_call_id: string;
  ask_kind: string | null;
  tool_title: string | null;
  tool_input: string | null;
  approve_token: string | null;
  /** Set by the board when this approval is tied to a server-side grant. */
  approval_id?: string;
  /** Set when the board's guardrails forbid the action outright. */
  blocked_reason?: string;
}

export interface KiroResultPayload {
  session_id: string;
  mode: EngineMode;
  output: string;
  credits_used: number;
  credits_partial?: boolean;
  exit_code: number;
  status?: "completed" | "awaiting_input";
  kiro_session_id?: string | null;
  engine?: string | null;
  kiro_mode?: string | null;
  agent?: string | null;
  model?: string | null;
  context_usage_pct?: number | null;
  pending?: KiroInteractionPayload | null;
}

export interface KiroAgentInfo {
  name: string;
  description: string;
  builtin: boolean;
  tools?: string[];
  allowed_tools?: string[];
  mcp_servers?: string[];
}

export interface KiroModelInfo {
  id: string;
  name: string;
  rate_multiplier: number;
  context_window_tokens?: number | null;
}

export interface KiroMcpServer {
  name: string;
  command: string;
  args: string[];
}

export interface KiroCapabilities {
  engine: string;
  mcp_catalog: KiroMcpServer[];
  agent_tools: { unattended: string[]; needs_approval: string[] };
  default_model: string | null;
  agents: KiroAgentInfo[];
  models: KiroModelInfo[];
  modes: Array<"default" | "spec">;
  efforts: KiroEffort[];
  shell_approval_enabled: boolean;
}

export interface KiroStatusData {
  mode: EngineMode;
  /** False on a board with no on-board model: the Local engine is not offered. */
  local_inference?: boolean;
  max_runs_per_session: number;
  trust_tools: string[];
  binary_available: boolean;
  engine?: string;
  session?: {
    session_id: string;
    used: number;
    /** null when no run cap is configured (the default, like Kiro). */
    remaining: number | null;
  };
}

export interface RouteDecision {
  target_mode: EngineMode;
  recommended_live_mode: EngineMode;
  reason: string;
  estimated_credits_saved: number;
  was_manual_override: boolean;
}

export interface RouterDecideResponseData {
  decision: RouteDecision;
  compressed_history: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  chars_saved: number;
}

export type RiskLevel = "safe" | "requires_approval" | "blocked";
export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface ApprovalRecord {
  id: string;
  session_id: string;
  tool: string;
  target: string;
  reason: string;
  risk: RiskLevel;
  status: ApprovalStatus;
  created_at: string;
  decided_at: string | null;
  decision_note: string | null;
}

export interface NodeServiceStatus {
  name: string;
  active_state: string;
  sub_state: string;
  memory_mb?: number | null;
}

export interface NodeMetrics {
  hostname: string;
  os: string;
  os_release: string;
  architecture: string;
  cpu_count: number;
  python_version: string;
  disk: {
    total_gb: number;
    used_gb: number;
    free_gb: number;
    used_pct?: number;
  };
  memory?: {
    total_gb: number;
    used_gb: number;
    free_gb: number;
    used_pct: number;
  } | null;
  load_avg?: [number, number, number] | null;
  uptime_seconds?: number | null;
  temp_c?: number | null;
  services?: NodeServiceStatus[] | null;
}

export interface KiroFileEntry {
  name: string;
  path: string;
}

export interface KiroSpecEntry {
  name: string;
  files: KiroFileEntry[];
}

export interface KiroWorkspaceTree {
  exists: boolean;
  steering: KiroFileEntry[];
  specs: KiroSpecEntry[];
  hooks: KiroFileEntry[];
  workflows?: KiroFileEntry[];
  skills?: KiroFileEntry[];
  mcp_servers: Array<{ name: string; disabled: boolean; agent?: string }>;
  agents?: Array<{ name: string; description: string }>;
}

export interface KiroFilePayload {
  path: string;
  size_bytes: number;
  content: string;
}

export interface WorkspaceDirEntry {
  name: string;
  path: string;
  type: "dir" | "file";
  size_bytes: number | null;
}

export interface WorkspaceDirListing {
  path: string;
  entries: WorkspaceDirEntry[];
}

export interface WorkspaceFileContent {
  path: string;
  size_bytes: number;
  content: string;
}

export interface ApiErrorDetail {
  code: string;
  message: string;
  field: string | null;
  retryable: boolean;
}

export interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: ApiErrorDetail;
  meta: {
    request_id: string;
  };
}

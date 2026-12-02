export interface ChatSummary {
  id: string;
  title: string;
  pinned: number;
  agent: string | null;
  mode: string | null;
  model: string | null;
  mcp_servers: string | null;
  board_id: string | null;
  project: string | null;
  kiro_session_id: string | null;
  updated_at: string;
}

/** One compact step of what Kiro did during a turn (tool call, steering, approval…). */
export interface ActivityStep {
  type: string;
  tool?: string | null;
  summary: string;
}

export interface SavedTurn {
  role: "user" | "assistant";
  content: string;
  credits?: number;
  model?: string | null;
  durationMs?: number;
  steps?: ActivityStep[];
}

export interface UsageInfo {
  used: number;
  limit: number | null;
}

/** The plan balance of the board's Kiro account, as `kiro-cli /usage` reports it. Owners only. */
export interface KiroBalance {
  available: boolean;
  reason?: "signed_out" | "unavailable" | "unreadable";
  plan?: string | null;
  resets_on?: string | null;
  used?: number;
  limit?: number;
  remaining?: number;
  /** Extra grants on top of the plan (promotions), each with its own expiry. */
  bonus?: Array<{ name: string; used: number; limit: number; remaining: number; expires_in_days: number | null }>;
  manage_url: string;
  checked_at: number;
}

export type ModeSelection = "auto" | "local" | "kiro_cli";

export const ENGINE_CHOICES: Array<{ value: ModeSelection; label: string; tag: string; hint: string }> = [
  { value: "auto", label: "Auto", tag: "SMART", hint: "Local for quick checks, Kiro for code & tools." },
  { value: "local", label: "Local", tag: "0 CR", hint: "On-board model, zero credits." },
  { value: "kiro_cli", label: "Kiro", tag: "CLI", hint: "Full agent, specs & MCP tools." },
];

/** Plan plus bonus credits: what the board's account can still spend. */
export function creditTotals(balance: KiroBalance): { limit: number; remaining: number } {
  return (balance.bonus ?? []).reduce(
    (sum, grant) => ({ limit: sum.limit + grant.limit, remaining: sum.remaining + grant.remaining }),
    { limit: balance.limit ?? 0, remaining: balance.remaining ?? 0 },
  );
}

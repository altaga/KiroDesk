import type { KiroProgressEvent, KiroResultPayload } from "@kiro-desk/shared";

import { boardHeaders } from "@/lib/board";

export interface CrewMember {
  agent: string;
  status: "running" | "done" | "error";
  text: string;
  steps: number;
  credits: number;
  ms: number;
  note?: string;
}

export interface CrewState {
  phase: "members" | "synthesis" | "done";
  members: CrewMember[];
  synthesis: string;
}

interface StreamArgs {
  agent: string; // "" = default agent
  sessionId: string;
  prompt: string;
  mcpServers: string[];
  model: string;
  project: string | null;
  signal: AbortSignal;
  onDelta: (text: string) => void;
  onStep: () => void;
}

export interface StreamResult {
  output: string;
  credits: number;
  pendingQuestion: string | null;
}

/** One non-interactive Kiro run, streamed over the same BFF route the chat uses. */
export async function streamAgent(a: StreamArgs): Promise<StreamResult> {
  const res = await fetch("/api/desk/kiro/runs/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "X-Requested-With": "KiroDesk-Cockpit",
      ...boardHeaders(),
    },
    body: JSON.stringify({
      session_id: a.sessionId,
      prompt: a.prompt,
      mode_override: "kiro_cli",
      agent: a.agent || null,
      mode: null,
      model: a.model || null,
      effort: null,
      resume_id: null,
      approve_tools: [],
      mcp_servers: a.mcpServers,
      project: a.project,
    }),
    signal: a.signal,
  });
  if (res.status === 401) window.location.assign("/login");
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? `The run could not start (HTTP ${res.status}).`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let streamed = "";
  let result: KiroResultPayload | null = null;
  let failure: string | null = null;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).replace(/\r$/, "");
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      try {
        const ev = JSON.parse(line.slice(5).trim()) as KiroProgressEvent;
        if (ev.type === "delta") {
          const t = String(ev.payload.text ?? "");
          streamed += t;
          a.onDelta(t);
        } else if (ev.type === "result") {
          result = ev.payload as unknown as KiroResultPayload;
        } else if (ev.type === "error") {
          failure = ev.summary;
        } else {
          a.onStep();
        }
      } catch {
        /* keep-alive or partial line */
      }
    }
  }

  if (!result && failure) throw new Error(failure);

  return {
    output: result?.output || streamed,
    credits: typeof result?.credits_used === "number" ? result.credits_used : 0,
    pendingQuestion: result?.status === "awaiting_input" ? (result.pending?.question ?? "Waiting for a decision") : null,
  };
}

export function synthesisPrompt(question: string, members: CrewMember[]): string {
  const parts = members.map((m) => `### ${m.agent}\n${m.text.trim() || "(no answer)"}`).join("\n\n");
  return [
    "You are the lead of a small crew of specialist agents. Each one answered the same request independently.",
    "Write the crew's final answer: merge what agrees, call out disagreements and what is missing, and end with a short list of next steps.",
    "Do not use tools. Reply in English. Keep it concise.",
    "",
    `Request:\n${question}`,
    "",
    `Specialist answers:\n${parts}`,
  ].join("\n");
}

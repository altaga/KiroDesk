"use client";

import type { ReactElement } from "react";

import { AgentIcon, ArrowRightIcon, FlowIcon, ShieldIcon, SpecIcon, ThermoIcon, UsersIcon } from "@/components/Icons";

export type CapabilityId = "board" | "spec" | "specialist" | "crew" | "workflow" | "review";

export interface Capability {
  id: CapabilityId;
  title: string;
  what: string;
  action: string;
}

/** Focused one-tap starter actions; each configures the chat and focuses the composer. */
export const CAPABILITIES: Capability[] = [
  {
    id: "board",
    title: "Board health",
    what: "Live thermals, RAM, disk & services",
    action: "Check board",
  },
  {
    id: "spec",
    title: "New spec",
    what: "Requirements, design & task plan",
    action: "Start spec",
  },
  {
    id: "specialist",
    title: "Audit workspace",
    what: "Read-only risks & open tasks",
    action: "Run audit",
  },
  {
    id: "review",
    title: "Release gate",
    what: "Security, tests & ship verdict",
    action: "Run gate",
  },
];

export const GLOSSARY: Array<{ term: string; meaning: string }> = [
  { term: "Agent", meaning: "A persona with scoped instructions and tool permissions." },
  { term: "Spec", meaning: "Requirements, design and task checklist tracked in Details → Board." },
  { term: "Tool servers", meaning: "MCP servers granting extra board or remote capabilities." },
  { term: "Memory", meaning: "Preferences and project facts persisted across chats." },
  { term: "Workflow", meaning: "Multi-step agent pipeline defined in .kiro/workflows." },
  { term: "Approval", meaning: "Interactive confirmation before modifying files or running shell commands." },
];

/** Local routing exists only on boards that offer on-board inference. */
const engineEntry = (localInference: boolean) => ({
  term: "Engine",
  meaning: localInference
    ? "Auto routes light queries locally (0 cr) and heavy tasks to Kiro CLI."
    : "Every turn on this board runs on Kiro CLI.",
});

interface CardsProps {
  onApply: (id: CapabilityId) => void;
  disabled?: boolean;
  compact?: boolean;
}

const CAP_ICON: Record<CapabilityId, () => ReactElement> = {
  board: ThermoIcon,
  spec: SpecIcon,
  specialist: AgentIcon,
  crew: UsersIcon,
  workflow: FlowIcon,
  review: ShieldIcon,
};

export function CapabilityCards({ onApply, disabled, compact }: CardsProps) {
  return (
    <div className={`kd-cap-grid${compact ? " kd-cap-grid--compact" : ""}`}>
      {CAPABILITIES.map((c) => {
        const Icon = CAP_ICON[c.id];
        return (
          <button key={c.id} type="button" className="kd-cap" disabled={disabled} onClick={() => onApply(c.id)}>
            <span className="kd-cap-icon" aria-hidden="true">
              <Icon />
            </span>
            <span className="kd-cap-body">
              <strong>{c.title}</strong>
              <span>{c.what}</span>
            </span>
            <span className="kd-cap-action">
              {c.action}
              <ArrowRightIcon />
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Glossary({ localInference }: { localInference: boolean }) {
  return (
    <dl className="kd-glossary">
      {[...GLOSSARY, engineEntry(localInference)].map((g) => (
        <div key={g.term}>
          <dt>{g.term}</dt>
          <dd>{g.meaning}</dd>
        </div>
      ))}
    </dl>
  );
}

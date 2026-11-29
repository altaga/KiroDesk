"use client";

import type { KiroInteractionPayload, KiroProgressEvent } from "@kiro-desk/shared";
import { useEffect, useMemo, useRef, useState } from "react";

import { BrandMark } from "@/components/BrandMark";
import { CheckIcon, ChevronIcon, CopyIcon, CpuIcon, DiskIcon, SpecIcon, ThermoIcon } from "@/components/Icons";
import { formatDuration } from "@/lib/time";
import { Markdown } from "@/lib/markdown";

import type { CrewState } from "./crew";
import { type CapabilityId, CapabilityCards } from "./Guide";
import type { ActivityStep, SavedTurn } from "./types";

export interface BoardFact {
  key: string;
  label: string;
  icon?: "cpu" | "disk" | "thermo" | "spec";
  tone?: "ok" | "warn" | "off";
}

function FactIcon({ icon }: { icon?: BoardFact["icon"] }) {
  if (icon === "cpu") return <CpuIcon />;
  if (icon === "disk") return <DiskIcon />;
  if (icon === "thermo") return <ThermoIcon />;
  if (icon === "spec") return <SpecIcon />;
  return null;
}


function stepsFromEvents(events: KiroProgressEvent[]): ActivityStep[] {
  return events
    .filter((ev) => ev.type !== "delta" && ev.type !== "result")
    .map((ev) => ({ type: ev.type, tool: ev.tool, summary: ev.summary }));
}

function Steps({ steps, live }: { steps: ActivityStep[]; live?: boolean }) {
  if (steps.length === 0) return live ? <p className="kd-steps-empty">Starting…</p> : null;
  return (
    <ol className="kd-steps">
      {steps.map((step, i) => (
        <li key={i} className={`kd-step kd-step--${step.type}`}>
          <span className="kd-step-dot" aria-hidden="true" />
          {step.tool ? <code>{step.tool}</code> : null}
          <span>{step.summary}</span>
        </li>
      ))}
    </ol>
  );
}

function AssistantTurn({ turn, label }: { turn: SavedTurn; label: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const hasSteps = (turn.steps?.length ?? 0) > 0;
  const meta = [
    turn.model ? turn.model.replace(/^claude-/, "") : null,
    turn.credits ? `${turn.credits >= 1 ? turn.credits.toFixed(2) : turn.credits.toFixed(3)} cr` : null,
    turn.durationMs ? formatDuration(turn.durationMs) : null,
  ].filter(Boolean);

  async function copy() {
    try {
      await navigator.clipboard.writeText(turn.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <article className="kd-turn kd-turn--assistant">
      <header className="kd-turn-head">
        <span className="kd-turn-avatar" aria-hidden="true">
          <BrandMark size={22} title={null} />
        </span>
        <span className="kd-turn-who">{label}</span>
        {meta.length > 0 && <span className="kd-turn-meta">{meta.join(" · ")}</span>}
        {hasSteps && (
          <button type="button" className="kd-steps-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span data-open={open}>
              <ChevronIcon />
            </span>
            {turn.steps!.length} {turn.steps!.length === 1 ? "step" : "steps"}
          </button>
        )}
      </header>
      {open && hasSteps && <Steps steps={turn.steps!} />}
      <Markdown text={turn.content} />
      <footer className="kd-turn-foot">
        <button type="button" className="kd-ghost-btn" onClick={() => void copy()} aria-live="polite">
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? "Copied" : "Copy"}
        </button>
      </footer>
    </article>
  );
}

function CrewBoard({ crew }: { crew: CrewState }) {
  const running = crew.members.filter((m) => m.status === "running").length;
  return (
    <section className="kd-crew" aria-label="Crew at work" aria-busy={crew.phase !== "done"}>
      <header className="kd-crew-head">
        <span className="kd-turn-who">CREW</span>
        <span className="kd-turn-meta">
          {crew.phase === "members" ? `${running} of ${crew.members.length} working` : crew.phase === "synthesis" ? "lead is merging answers" : "done"}
        </span>
      </header>
      <div className="kd-crew-grid">
        {crew.members.map((m) => (
          <article key={m.agent} className="kd-crew-card" data-status={m.status}>
            <header>
              <strong>{m.agent}</strong>
              <span>
                {m.status === "running" ? `${m.steps} steps` : m.status === "done" ? `${m.credits.toFixed(3)} cr · ${formatDuration(m.ms)}` : "stopped"}
              </span>
            </header>
            {m.note ? <p className="kd-empty-note">{m.note}</p> : null}
            {m.text ? <Markdown text={m.text} /> : <p className="kd-steps-empty">Working…</p>}
          </article>
        ))}
      </div>
      {crew.phase !== "members" && (
        <article className="kd-crew-lead">
          <header>
            <strong>Crew summary</strong>
          </header>
          {crew.synthesis ? <Markdown text={crew.synthesis} /> : <p className="kd-steps-empty">Merging…</p>}
        </article>
      )}
    </section>
  );
}

interface Props {
  turns: SavedTurn[];
  events: KiroProgressEvent[];
  crew: CrewState | null;
  isStreaming: boolean;
  boardName: string;
  pending: KiroInteractionPayload | null;
  decisionBusy: boolean;
  onApplyCapability: (id: CapabilityId) => void;
  onAnswer: (text: string, approveTools?: string[]) => void;
  workflows: string[];
  onRunWorkflow: (name: string) => void;
  /** Name of the workflow being run: its sub-agents interleave text, so only the steps are shown live. */
  liveWorkflow: string | null;
  loading: boolean;
  noBoard: boolean;
  isOwner: boolean;
  greeting: string;
  boardFacts: BoardFact[];
  online: boolean;
  onInspectBoard: () => void;
  /** Opens the add-a-board onboarding (owners only). */
  onAddBoard?: () => void;
}

export function Conversation({
  turns,
  events,
  crew,
  isStreaming,
  boardName,
  pending,
  decisionBusy,
  onApplyCapability,
  onAnswer,
  workflows,
  onRunWorkflow,
  liveWorkflow,
  loading,
  noBoard,
  isOwner,
  greeting,
  boardFacts,
  online,
  onInspectBoard,
  onAddBoard,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [answer, setAnswer] = useState("");
  const [away, setAway] = useState(false);

  const liveText = useMemo(
    () => events.filter((ev) => ev.type === "delta").map((ev) => String(ev.payload.text ?? "")).join(""),
    [events],
  );
  const liveSteps = useMemo(() => stepsFromEvents(events), [events]);
  const showLive = isStreaming || (events.length > 0 && turns.length === 0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // The welcome screen starts at the top; a conversation follows its latest message.
    if (turns.length === 0 && events.length === 0 && !crew) el.scrollTop = 0;
    else if (stick.current) el.scrollTop = el.scrollHeight;
  }, [turns.length, events.length, liveText.length, liveSteps.length, pending, crew]);

  const empty = turns.length === 0 && events.length === 0 && !isStreaming && !crew;
  const label = boardName.toUpperCase();

  return (
    <div
      ref={scrollRef}
      className="kd-scroll"
      onScroll={(e) => {
        const el = e.currentTarget;
        const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
        stick.current = gap < 140;
        setAway(gap > 320);
      }}
    >
      <div className="kd-thread" aria-live="polite" aria-busy={loading}>
        {loading ? (
          <div className="kd-skeletons" aria-label="Opening chat">
            {[70, 100, 85, 40].map((w) => (
              <span key={w} className="kd-skeleton kd-skeleton--block" style={{ inlineSize: `${w}%` }} />
            ))}
          </div>
        ) : empty && noBoard ? (
          <section className="kd-hero" aria-label="Connect a board">
            <p className="kd-eyebrow kd-eyebrow--accent">KiroDesk</p>
            <h1>Connect your first board</h1>
            <p>
              {isOwner
                ? "Name it, pair it with one command, and connect its Kiro account. Kiro then runs on your own hardware."
                : "You have no board yet. Ask the workspace owner to give you access to one."}
            </p>
            {isOwner && onAddBoard && (
              <div>
                <button type="button" className="kd-btn kd-btn--primary" onClick={onAddBoard}>
                  Set up a board
                </button>
              </div>
            )}
          </section>
        ) : empty ? (
          <section className="kd-hero" aria-label="Start a conversation">
            <div className="kd-hero-mark" aria-hidden="true">
              <BrandMark size={44} title={null} />
            </div>
            <p className="kd-hero-greeting">{greeting}</p>
            <h1>
              What should Kiro do on <span className="kd-hero-board">{boardName}</span>?
            </h1>
            <button
              type="button"
              className="kd-telemetry-strip"
              onClick={onInspectBoard}
              aria-label={`Open telemetry and workspace files for ${boardName}`}
              title="Open board telemetry and workspace files"
            >
              <span className={`kd-fact ${online ? "is-on" : "is-off"}`}>
                <span className="kd-status-dot" aria-hidden="true" />
                {online ? "Online" : "Offline"}
              </span>
              {boardFacts.map((fact) => (
                <span key={fact.key} className={`kd-fact${fact.tone ? ` is-${fact.tone}` : ""}`}>
                  <FactIcon icon={fact.icon} />
                  {fact.label}
                </span>
              ))}
            </button>
            <CapabilityCards onApply={onApplyCapability} disabled={isStreaming} />
            {workflows.length > 0 && (
              <div className="kd-hero-flows">
                <span>Workflows</span>
                {workflows.map((name) => (
                  <button key={name} type="button" className="kd-chip" disabled={isStreaming} onClick={() => onRunWorkflow(name)}>
                    {name}
                  </button>
                ))}
              </div>
            )}
          </section>
        ) : (
          <>
            {turns.map((turn, i) =>
              turn.role === "user" ? (
                <article key={i} className="kd-turn kd-turn--user">
                  <p>{turn.content}</p>
                </article>
              ) : (
                <AssistantTurn key={i} turn={turn} label={label} />
              ),
            )}

            {crew && <CrewBoard crew={crew} />}

            {showLive && !crew && (
              <article className="kd-turn kd-turn--assistant kd-turn--live" aria-busy={isStreaming}>
                <header className="kd-turn-head">
                  <span className="kd-turn-avatar kd-turn-avatar--live" aria-hidden="true">
                    <BrandMark size={22} title={null} />
                  </span>
                  <span className="kd-turn-who">{label}</span>
                  <span className="kd-turn-meta">
                    {isStreaming ? (liveWorkflow ? `running workflow ${liveWorkflow}…` : "working…") : "stopped"}
                  </span>
                </header>
                <Steps steps={liveSteps} live={isStreaming && (!liveText || Boolean(liveWorkflow))} />
                {liveText && !liveWorkflow ? <Markdown text={liveText} /> : null}
              </article>
            )}
          </>
        )}

        {pending && (
          <section className="kd-decision" role="alert" aria-label="Your decision is needed">
            <p className="kd-eyebrow kd-eyebrow--warn">
              {pending.interaction_type === "tool_approval" ? "Approval needed" : "Kiro has a question"}
            </p>
            <p className="kd-decision-q">{pending.question}</p>
            {pending.tool_input && <pre className="kd-code" aria-label="Requested action">{pending.tool_input}</pre>}

            {pending.interaction_type === "tool_approval" ? (
              <div className="kd-decision-actions">
                <button
                  type="button"
                  className="kd-btn kd-btn--primary"
                  disabled={decisionBusy || !pending.approve_token}
                  onClick={() => onAnswer("Approved by the operator. Continue with that action.", pending.approve_token ? [pending.approve_token] : [])}
                >
                  Allow once
                </button>
                <button
                  type="button"
                  className="kd-btn"
                  disabled={decisionBusy}
                  onClick={() => onAnswer("Denied by the operator. Do not perform that action; propose an alternative.")}
                >
                  Deny
                </button>
                {!pending.approve_token && (
                  <span className="kd-empty-note">
                    {pending.blocked_reason
                      ? `The board refuses this action: ${pending.blocked_reason}`
                      : "This action cannot be approved remotely."}
                  </span>
                )}
              </div>
            ) : (
              <>
                <div className="kd-decision-actions">
                  {pending.options.map((option) => (
                    <button key={option.id} type="button" className="kd-btn" disabled={decisionBusy} onClick={() => onAnswer(`Operator answer: ${option.name}`)}>
                      {option.name}
                    </button>
                  ))}
                </div>
                <form
                  className="kd-decision-reply"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (answer.trim()) {
                      onAnswer(answer.trim());
                      setAnswer("");
                    }
                  }}
                >
                  <label htmlFor="kd-answer" className="sr-only">
                    Reply in your own words
                  </label>
                  <input id="kd-answer" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Or reply in your own words…" disabled={decisionBusy} />
                </form>
              </>
            )}
          </section>
        )}
      </div>
      {away && (
        <button
          type="button"
          className="kd-jump"
          onClick={() => {
            const el = scrollRef.current;
            if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
          }}
        >
          {isStreaming ? "Jump to live" : "Jump to latest"}
        </button>
      )}
    </div>
  );
}

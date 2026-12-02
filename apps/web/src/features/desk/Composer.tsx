"use client";

import type { KiroCapabilities, KiroEffort } from "@kiro-desk/shared";
import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";

import { ChevronIcon, PlusIcon, SendIcon, StopIcon } from "@/components/Icons";

import { ENGINE_CHOICES, type ModeSelection } from "./types";

interface Props {
  prompt: string;
  onPrompt: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  isStreaming: boolean;
  blocked: boolean; // an approval/question is waiting
  resumable: boolean;
  locked: boolean; // session already started: agent, workflow and MCP are fixed
  capabilities: KiroCapabilities | null;
  engine: ModeSelection;
  localInference: boolean;
  onEngine: (value: ModeSelection) => void;
  agent: string;
  onAgent: (value: string) => void;
  consult: string[];
  onConsult: (value: string[]) => void;
  workflow: "default" | "spec";
  onWorkflow: (value: "default" | "spec") => void;
  mcpServers: string[];
  onMcp: (value: string[]) => void;
  model: string;
  onModel: (value: string) => void;
  effort: "" | KiroEffort;
  onEffort: (value: "" | KiroEffort) => void;
  boardName: string;
}

type Menu = "options" | "engine" | null;

export function Composer(props: Props) {
  const { prompt, isStreaming, blocked, locked, capabilities } = props;
  const [menu, setMenu] = useState<Menu>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLFormElement>(null);

  // Grow with content up to a ceiling, then scroll.
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    if (typeof CSS !== "undefined" && CSS.supports("field-sizing", "content")) return; // CSS handles it
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [prompt]);

  // Close menus on outside click / Escape.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setMenu(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const kiroForced = Boolean(props.agent) || props.workflow === "spec" || props.mcpServers.length > 0 || props.resumable;
  const engineChoices = props.localInference ? ENGINE_CHOICES : ENGINE_CHOICES.filter((c) => c.value === "kiro_cli");
  const engineLabel = kiroForced || !props.localInference ? "Kiro" : (ENGINE_CHOICES.find((c) => c.value === props.engine)?.label ?? "Auto");
  const modelName = props.model || "default model";
  const toolsCount = (props.consult.length > 1 ? 1 : 0) + (props.agent ? 1 : 0) + (props.workflow === "spec" ? 1 : 0) + props.mcpServers.length;

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (isStreaming || blocked || !prompt.trim()) return;
    setMenu(null);
    props.onSubmit();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  const setup: string[] = [];
  if (props.consult.length > 1) setup.push(`Crew of ${props.consult.length}: ${props.consult.join(", ")}`);
  else if (props.agent) setup.push(`Agent ${props.agent}`);
  if (props.workflow === "spec") setup.push("Spec mode");
  if (props.mcpServers.length > 0) setup.push(`Tools: ${props.mcpServers.join(", ")}`);
  const canReset = setup.length > 0 && !locked && !isStreaming;

  return (
    <div className="kd-composer-wrap">
      {setup.length > 0 && (
        <p className="kd-setup" role="status">
          <span>Kiro will use</span>
          <strong>{setup.join(" · ")}</strong>
          {canReset && (
            <button
              type="button"
              className="kd-link-btn"
              onClick={() => {
                props.onAgent("");
                props.onWorkflow("default");
                props.onMcp([]);
                props.onConsult([]);
              }}
            >
              Reset
            </button>
          )}
        </p>
      )}
      <form ref={rootRef} className="kd-composer" onSubmit={submit}>
        <label htmlFor="kd-prompt" className="sr-only">
          Message Kiro
        </label>
        <textarea
          id="kd-prompt"
          ref={areaRef}
          rows={1}
          value={prompt}
          placeholder={
            blocked
              ? "Answer the decision above to continue…"
              : props.resumable
                ? "Reply to continue this session…"
                : `Message Kiro on ${props.boardName}…`
          }
          onChange={(e) => props.onPrompt(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={blocked}
        />

        <div className="kd-composer-row">
          <div className="kd-menu-anchor">
            <button
              type="button"
              className="kd-chip kd-chip--square"
              aria-label="Agent, workflow and tools"
              aria-expanded={menu === "options"}
              aria-haspopup="dialog"
              onClick={() => setMenu(menu === "options" ? null : "options")}
            >
              <PlusIcon />
              {toolsCount > 0 ? <span className="kd-chip-count">{toolsCount}</span> : null}
            </button>
            {menu === "options" && (
              <div className="kd-popover kd-options" role="dialog" aria-label="Agent, mode and tools">
                <div className="kd-field">
                  <label htmlFor="kd-agent">Agent</label>
                  <select id="kd-agent" value={props.agent} disabled={locked || isStreaming} onChange={(e) => props.onAgent(e.target.value)}>
                    <option value="">Default</option>
                    {(capabilities?.agents ?? []).map((a) => (
                      <option key={a.name} value={a.name}>
                        {a.name}
                        {a.builtin ? "" : " ●"}
                      </option>
                    ))}
                  </select>
                </div>

                {(capabilities?.agents ?? []).length > 1 && (
                  <fieldset className="kd-field" disabled={locked || isStreaming}>
                    <legend>Parallel crew</legend>
                    {(capabilities?.agents ?? []).map((a) => (
                      <label key={a.name} className="kd-check">
                        <input
                          type="checkbox"
                          checked={props.consult.includes(a.name)}
                          onChange={() =>
                            props.onConsult(
                              props.consult.includes(a.name) ? props.consult.filter((n) => n !== a.name) : [...props.consult, a.name],
                            )
                          }
                        />
                        <span>{a.name}</span>
                      </label>
                    ))}
                  </fieldset>
                )}

                <div className="kd-field">
                  <span id="kd-workflow-label">Mode</span>
                  <div className="kd-seg" role="group" aria-labelledby="kd-workflow-label">
                    {(["default", "spec"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={props.workflow === value}
                        disabled={locked || isStreaming}
                        onClick={() => props.onWorkflow(value)}
                      >
                        {value === "default" ? "Chat" : "Spec"}
                      </button>
                    ))}
                  </div>
                </div>

                {(capabilities?.mcp_catalog ?? []).length > 0 && (
                  <fieldset className="kd-field" disabled={locked || isStreaming}>
                    <legend>Tool servers</legend>
                    {(capabilities?.mcp_catalog ?? []).map((server) => (
                      <label key={server.name} className="kd-check">
                        <input
                          type="checkbox"
                          checked={props.mcpServers.includes(server.name)}
                          onChange={() =>
                            props.onMcp(
                              props.mcpServers.includes(server.name)
                                ? props.mcpServers.filter((s) => s !== server.name)
                                : [...props.mcpServers, server.name],
                            )
                          }
                        />
                        <span>{server.name}</span>
                      </label>
                    ))}
                  </fieldset>
                )}

                <div className="kd-field">
                  <label htmlFor="kd-effort">Effort</label>
                  <select id="kd-effort" value={props.effort} disabled={isStreaming} onChange={(e) => props.onEffort(e.target.value as "" | KiroEffort)}>
                    <option value="">Default</option>
                    {(capabilities?.efforts ?? []).map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>

          <div className="kd-menu-anchor">
            <button
              type="button"
              className="kd-chip"
              aria-expanded={menu === "engine"}
              aria-haspopup="menu"
              title="Execution engine: Auto picks Local for quick checks and Kiro for code & tools."
              onClick={() => setMenu(menu === "engine" ? null : "engine")}
            >
              <span className="kd-chip-label">{engineLabel}</span>
              <ChevronIcon />
            </button>
            {menu === "engine" && (
              <div className="kd-popover kd-engines" role="menu" aria-label="Engine">
                {engineChoices.map((choice) => (
                  <button
                    key={choice.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={props.engine === choice.value}
                    className="kd-engine"
                    onClick={() => {
                      props.onEngine(choice.value);
                      setMenu(null);
                    }}
                  >
                    <span className="kd-engine-name">
                      {choice.label}
                      <em>{choice.tag}</em>
                    </span>
                    <span className="kd-engine-hint">{choice.hint}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <span className="kd-spacer" />

          <label className="kd-model-pick">
            <span className="sr-only">Model</span>
            <span className="kd-dot" aria-hidden="true" />
            <select value={props.model} disabled={isStreaming} onChange={(e) => props.onModel(e.target.value)} aria-label={`Model: ${modelName}`}>
              <option value="">Default model</option>
              {(capabilities?.models ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · ×{m.rate_multiplier}
                </option>
              ))}
            </select>
          </label>

          {isStreaming ? (
            <button type="button" className="kd-send kd-send--stop" onClick={props.onStop} aria-label="Stop the run">
              <StopIcon />
            </button>
          ) : (
            <button type="submit" className="kd-send" disabled={blocked || !prompt.trim()} aria-label="Send message">
              <SendIcon />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

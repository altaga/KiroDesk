"use client";

import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";

import { BrandMark } from "@/components/BrandMark";
import {
  BoardIcon,
  BookIcon,
  ChevronIcon,
  FlowIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  SidebarIcon,
  TrashIcon,
} from "@/components/Icons";
import { dateGroup, GROUP_ORDER, type DateGroup, timeAgo } from "@/lib/time";

import type { ChatSummary } from "./types";

interface Props {
  chats: ChatSummary[];
  loaded: boolean;
  chatId: string | null;
  disabled: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  boardLabel: string;
  projectLabel: string;
  online: boolean;
  boardsSlot: ReactNode;
  projectSlot: ReactNode;
  userSlot: ReactNode;
  agentsSlot: ReactNode;
  assetsSlot: ReactNode;
  memorySlot: ReactNode;
  mcpSlot: ReactNode;
  pendingApprovals: number;
  /** App preview is owner-only; members do not see its shortcut. */
  isOwner: boolean;
  /** `section` scrolls the Board tab to spec progress and workflows, the app preview or the files. */
  onOpenPanel: (tab: "board" | "approvals" | "guide", section?: "work" | "preview" | "files") => void;
  onNewChat: () => void;
  onSelect: (id: string) => void;
  onTogglePin: (chat: ChatSummary) => void;
  onRename: (chat: ChatSummary, title: string) => void;
  onDelete: (chat: ChatSummary) => void;
  onCollapse: () => void;
  /** The account can use no board yet: show only boards and the account, nothing that needs a board. */
  noBoard?: boolean;
}

function readOpen(key: string, fallback: boolean): boolean {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : value === "1";
  } catch {
    return fallback;
  }
}

function writeOpen(key: string, open: boolean) {
  try {
    window.localStorage.setItem(key, open ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}

export function Sidebar(props: Props) {
  const { chats, loaded, chatId, disabled, searchRef } = props;
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [contextOpen, setContextOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(true);
  const contextRef = useRef<HTMLDivElement>(null);

  useEffect(() => setToolsOpen(readOpen("kd.nav.tools", true)), []);

  useEffect(() => {
    if (!contextOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) setContextOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [contextOpen]);

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle ? chats.filter((c) => c.title.toLowerCase().includes(needle)) : chats;
    const map = new Map<DateGroup, ChatSummary[]>();
    for (const chat of filtered) {
      const key = dateGroup(chat.updated_at, Boolean(chat.pinned));
      map.set(key, [...(map.get(key) ?? []), chat]);
    }
    return GROUP_ORDER.filter((g) => map.has(g)).map((g) => ({ name: g, items: map.get(g) ?? [] }));
  }, [chats, query]);

  function commit(chat: ChatSummary) {
    const title = draft.trim();
    setRenaming(null);
    if (title && title !== chat.title) props.onRename(chat, title);
  }

  if (props.noBoard) {
    // Chats, tools and the composer all live on a board, so none of them is offered without one.
    return (
      <aside className="kd-sidebar" aria-label="Navigation">
        <div className="kd-side-head">
          <span className="kd-brand">
            <BrandMark size={28} />
            <span className="kd-brand-name">
              Kiro<strong>Desk</strong>
            </span>
          </span>
          <button type="button" className="kd-icon-btn kd-collapse" onClick={props.onCollapse} aria-label="Hide sidebar">
            <SidebarIcon />
          </button>
        </div>
        <div className="kd-side-scroll">
          <section className="kd-nav-section" aria-label="Boards">
            {props.boardsSlot}
          </section>
        </div>
        <div className="kd-side-foot">{props.userSlot}</div>
      </aside>
    );
  }

  return (
    <aside className="kd-sidebar" aria-label="Navigation">
      <div className="kd-side-head">
        <span className="kd-brand">
          <BrandMark size={28} />
          <span className="kd-brand-name">
            Kiro<strong>Desk</strong>
          </span>
        </span>
        <button type="button" className="kd-icon-btn kd-collapse" onClick={props.onCollapse} aria-label="Hide sidebar">
          <SidebarIcon />
        </button>
      </div>

      <div className="kd-context" ref={contextRef}>
        <button
          type="button"
          className="kd-context-btn"
          aria-expanded={contextOpen}
          aria-controls="kd-context-panel"
          onClick={() => setContextOpen((v) => !v)}
        >
          <span className="kd-context-icon" aria-hidden="true">
            <BoardIcon />
            <span className={`kd-status-dot${props.online ? " is-on" : ""}`} />
          </span>
          <span className="kd-context-text">
            <strong>{props.boardLabel}</strong>
            <span>
              {props.online ? "Online" : "Offline"} · {props.projectLabel}
            </span>
          </span>
          <span className="kd-context-chevron" data-open={contextOpen} aria-hidden="true">
            <ChevronIcon />
          </span>
        </button>
        <div id="kd-context-panel" className="kd-context-panel" hidden={!contextOpen}>
          {props.boardsSlot}
          {props.projectSlot}
        </div>
      </div>

      <div className="kd-side-actions">
        <button type="button" className="kd-new-chat" onClick={props.onNewChat} disabled={disabled}>
          <PlusIcon />
          <span>New chat</span>
          <kbd>Ctrl ⇧ O</kbd>
        </button>
      </div>

      <div className="kd-side-scroll">
        <nav className="kd-nav-section" aria-label="Workspace tools">
          <button
            type="button"
            className="kd-section-toggle"
            aria-expanded={toolsOpen}
            onClick={() => {
              setToolsOpen((v) => {
                writeOpen("kd.nav.tools", !v);
                return !v;
              });
            }}
          >
            <span>Workspace</span>
            <span className="kd-section-chevron" data-open={toolsOpen} aria-hidden="true">
              <ChevronIcon />
            </span>
          </button>
          {toolsOpen && (
            <div className="kd-nav-list">
              <button type="button" className="kd-nav-btn" onClick={() => props.onOpenPanel("board", "work")} title="Run workflows, follow spec progress, browse .kiro files">
                <FlowIcon />
                <span>Workflows &amp; specs</span>
              </button>
              {props.isOwner && (
                <button type="button" className="kd-nav-btn" onClick={() => props.onOpenPanel("board", "preview")} title="See an app running on the board">
                  <BoardIcon />
                  <span>App preview</span>
                </button>
              )}
              <button type="button" className="kd-nav-btn" onClick={() => props.onOpenPanel("board", "files")} title="Browse, edit and upload the board's files">
                <BookIcon />
                <span>Files</span>
              </button>
              <button type="button" className="kd-nav-btn" onClick={() => props.onOpenPanel("approvals")} title="Actions waiting for your decision">
                <ShieldIcon />
                <span>Approvals</span>
                {props.pendingApprovals > 0 ? <span className="kd-count">{props.pendingApprovals}</span> : null}
              </button>
              <div className="kd-nav-item" title="Create and edit agents: personas with their own instructions and permissions">
                {props.agentsSlot}
              </div>
              <div className="kd-nav-item" title="Steering, skills, hooks and workflows: teach Kiro how this project works">
                {props.assetsSlot}
              </div>
              <div className="kd-nav-item" title="Switch the tool servers Kiro can use, such as the board">
                {props.mcpSlot}
              </div>
              <div className="kd-nav-item" title="What Kiro remembers between chats">
                {props.memorySlot}
              </div>
            </div>
          )}
        </nav>

        <section className="kd-nav-section kd-chats" aria-label="Chats">
          <div className="kd-eyebrow">Chats</div>
          <label className="kd-search">
            <span className="sr-only">Search chats</span>
            <SearchIcon />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search chats"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
            />
            <kbd>Ctrl K</kbd>
          </label>

          {!loaded ? (
            <ul className="kd-skeletons" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => (
                <li key={i} className="kd-skeleton" />
              ))}
            </ul>
          ) : chats.length === 0 ? (
            <p className="kd-empty-note">No chats yet. Ask Kiro something and it will be saved here.</p>
          ) : groups.length === 0 ? (
            <p className="kd-empty-note">No chats match “{query}”.</p>
          ) : (
            groups.map((group) => (
              <div key={group.name} className="kd-group">
                <div className="kd-group-title">{group.name}</div>
                <ul className="kd-chat-list">
                  {group.items.map((chat) => (
                    <li key={chat.id} className="kd-chat" aria-current={chat.id === chatId ? "true" : undefined}>
                      {renaming === chat.id ? (
                        <form
                          className="kd-rename"
                          onSubmit={(e) => {
                            e.preventDefault();
                            commit(chat);
                          }}
                        >
                          <label htmlFor={`rename-${chat.id}`} className="sr-only">
                            Rename chat
                          </label>
                          <input
                            id={`rename-${chat.id}`}
                            autoFocus
                            maxLength={80}
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={() => commit(chat)}
                            onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                          />
                        </form>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="kd-chat-main"
                            onClick={() => props.onSelect(chat.id)}
                            disabled={disabled && chat.id !== chatId}
                            title={`${chat.title} · ${timeAgo(chat.updated_at)}`}
                          >
                            {chat.pinned ? <PinIcon /> : null}
                            <span className="kd-chat-title">{chat.title}</span>
                          </button>
                          <span className="kd-chat-actions">
                            <button
                              type="button"
                              className="kd-icon-btn"
                              aria-label={chat.pinned ? `Unpin ${chat.title}` : `Pin ${chat.title}`}
                              aria-pressed={Boolean(chat.pinned)}
                              onClick={() => props.onTogglePin(chat)}
                            >
                              <PinIcon />
                            </button>
                            <button
                              type="button"
                              className="kd-icon-btn"
                              aria-label={`Rename ${chat.title}`}
                              onClick={() => {
                                setRenaming(chat.id);
                                setDraft(chat.title);
                              }}
                            >
                              <PencilIcon />
                            </button>
                            <button type="button" className="kd-icon-btn" aria-label={`Delete ${chat.title}`} onClick={() => props.onDelete(chat)}>
                              <TrashIcon />
                            </button>
                          </span>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>
      </div>

      <div className="kd-side-foot">
        {props.userSlot}
        <button type="button" className="kd-icon-btn kd-guide-btn" onClick={() => props.onOpenPanel("guide")} aria-label="Guide: ways to use Kiro, glossary and shortcuts" title="Guide">
          <BookIcon />
        </button>
      </div>
    </aside>
  );
}

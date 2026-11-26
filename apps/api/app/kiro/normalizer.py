"""Stateful normalizer for kiro-cli stream-json output (v2 and v3 engines).

Collapses the verbose ACP stream into operator-facing events, surfaces questions and
tool-approval prompts as INTERACTION events, and tracks the Kiro session id, real
metered credits, and the final answer for the runner.
"""

from __future__ import annotations

import json
from typing import Any

from app.kiro.agents import trust_token_for_tool
from app.kiro.ndjson import (
    _extract_text_from_update,
    _parse_session_update_dict,
    parse_ndjson_line,
)
from app.kiro.types import EngineMode, KiroEventType, KiroProgressEvent, KiroStage

_DROPPED_SESSION_UPDATES = frozenset(
    {
        "config_option_update",
        "available_commands_update",
        "current_mode_update",
        "agent_thought_chunk",
        "user_message_chunk",
    }
)


def _truncate(value: Any, limit: int = 600) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    return text if len(text) <= limit else text[:limit] + "..."


class StreamNormalizer:
    """Consumes stdout lines from `kiro-cli chat --output-format stream-json`."""

    def __init__(self, mode: EngineMode = EngineMode.KIRO_CLI) -> None:
        self.mode = mode
        self.session_id: str | None = None
        self.final_text: str | None = None
        self.final_status: str | None = None
        self.credits: float = 0.0
        self.context_pct: float | None = None
        self.interaction: dict[str, Any] | None = None
        self.plain_lines: list[str] = []
        self._titles: dict[str, str] = {}
        self._inputs: dict[str, Any] = {}
        self._hidden: set[str] = set()
        self._pending: dict[str, KiroProgressEvent] = {}

    def flush(self) -> list[KiroProgressEvent]:
        """Return interactions that were never resolved before the stream ended."""
        events = list(self._pending.values())
        self._pending.clear()
        return events

    def feed(self, line: str) -> list[KiroProgressEvent]:
        """Consume one stdout line and return zero or more normalized events."""
        stripped = line.strip()
        if not stripped:
            return []
        try:
            raw: Any = json.loads(stripped)
        except json.JSONDecodeError:
            self.plain_lines.append(stripped)
            return []
        if not isinstance(raw, dict):
            self.plain_lines.append(stripped)
            return []

        raw_type = str(raw.get("type") or raw.get("event") or "").strip().lower()
        data = raw.get("data") if isinstance(raw.get("data"), dict) else {}
        session_id = data.get("sessionId")
        if isinstance(session_id, str) and session_id:
            self.session_id = session_id

        if raw_type == "runfinished":
            final = raw.get("finalText") or data.get("finalText") or raw.get("output") or data.get("output")
            if isinstance(final, str) and final.strip():
                self.final_text = final.strip()
            status = data.get("status") or raw.get("status")
            self.final_status = str(status) if status else None
            return []

        if raw_type == "metadata":
            pct = data.get("contextUsagePercentage")
            if isinstance(pct, (int, float)):
                self.context_pct = float(pct)
            for item in data.get("meteringUsage") or []:
                if isinstance(item, dict) and isinstance(item.get("value"), (int, float)):
                    self.credits += float(item["value"])
            return []

        update: Any = None
        if raw_type == "sessionupdate":
            update = data.get("update") if isinstance(data.get("update"), dict) else None
        elif isinstance(raw.get("params"), dict) and isinstance(raw["params"].get("update"), dict):
            update = raw["params"]["update"]
        if isinstance(update, dict):
            return self._session_update(update)

        event = parse_ndjson_line(stripped, mode=self.mode)
        return [event] if event is not None else []

    def _session_update(self, update: dict[str, Any]) -> list[KiroProgressEvent]:
        kind = str(update.get("sessionUpdate") or "").strip().lower()
        meta_root = update.get("_meta") if isinstance(update.get("_meta"), dict) else {}
        meta = meta_root.get("kiro") if isinstance(meta_root.get("kiro"), dict) else {}
        sub_kind = str(meta.get("kind") or "")

        if kind in _DROPPED_SESSION_UPDATES:
            return []

        if kind == "agent_message_chunk":
            text = _extract_text_from_update(update)
            if not text:
                return []
            return [
                KiroProgressEvent(
                    type=KiroEventType.DELTA,
                    mode=self.mode,
                    stage=KiroStage.SYNTHESIZING,
                    summary=text.strip()[:120] or "Streaming response chunk",
                    payload={"text": text},
                )
            ]

        if kind == "tool_call":
            tool_id = str(update.get("toolCallId") or "")
            title = str(update.get("title") or "").strip() or "tool"
            self._titles[tool_id] = title
            self._inputs[tool_id] = update.get("rawInput")
            if title.lower() == "tool load" or meta.get("toolId") == "user_input":
                self._hidden.add(tool_id)
                return []
            raw_input = update.get("rawInput")
            return [
                KiroProgressEvent(
                    type=KiroEventType.TOOL_CALL,
                    mode=self.mode,
                    stage=KiroStage.TOOL_USE,
                    tool=title,
                    summary=title if sub_kind == "agent-subtask" else f"Calling {title}",
                    payload={
                        "tool_call_id": tool_id,
                        "sub_agent": sub_kind == "agent-subtask",
                        "input": _truncate(raw_input) if raw_input else None,
                    },
                )
            ]

        if kind == "tool_call_update":
            tool_id = str(update.get("toolCallId") or "")
            status = str(update.get("status") or "")
            # Updates for calls we never announced (internal tool loads) carry no useful label.
            if tool_id in self._hidden or tool_id not in self._titles or status not in {"completed", "failed"}:
                return []
            title = self._titles[tool_id]
            output = update.get("rawOutput") or update.get("content")
            return [
                KiroProgressEvent(
                    type=KiroEventType.TOOL_CALL,
                    mode=self.mode,
                    stage=KiroStage.TOOL_USE,
                    tool=title,
                    summary=f"{title} {status}",
                    payload={
                        "tool_call_id": tool_id,
                        "status": status,
                        "output": _truncate(output) if output else None,
                    },
                )
            ]

        if kind == "session_info_update":
            return self._info_update(sub_kind, meta)

        return [_parse_session_update_dict(update, self.mode)]

    def _info_update(self, sub_kind: str, meta: dict[str, Any]) -> list[KiroProgressEvent]:
        if sub_kind == "pending_interaction" and isinstance(meta.get("pendingInteraction"), dict):
            # Hold the prompt: trusted tools resolve themselves as "selected"; only a
            # cancelled prompt (headless cannot answer) must be surfaced to the operator.
            event = self._interaction_event(meta["pendingInteraction"])
            self._pending[str(event.payload.get("tool_call_id") or "")] = event
            return []

        if sub_kind == "interaction_resolved":
            resolved = meta.get("interactionResolved") if isinstance(meta.get("interactionResolved"), dict) else {}
            tool_id = str(meta.get("toolCallId") or resolved.get("toolCallId") or "")
            outcome = str(meta.get("outcome") or resolved.get("outcome") or "")
            held = self._pending.pop(tool_id, None)
            if held is None and len(self._pending) == 1 and not tool_id:
                held = self._pending.popitem()[1]
            if held is None or outcome == "selected":
                return []
            self.interaction = held.payload
            return [held]

        if sub_kind == "turn_completion":
            summaries = meta.get("promptTurnSummaries")
            usage = 0.0
            tools: list[str] = []
            for item in summaries if isinstance(summaries, list) else []:
                if isinstance(item, dict):
                    if isinstance(item.get("usage"), (int, float)):
                        usage += float(item["usage"])
                    tools.extend(t for t in item.get("usedTools", []) if isinstance(t, str))
            self.credits += usage
            return [
                KiroProgressEvent(
                    type=KiroEventType.PROGRESS,
                    mode=self.mode,
                    stage=KiroStage.DONE,
                    summary=f"Turn metered at {usage:.3f} credits.",
                    payload={"credits": round(usage, 4), "used_tools": list(dict.fromkeys(tools))[:20]},
                )
            ]

        if sub_kind == "steering_inclusion":
            docs = meta.get("steeringDocuments")
            names = [str(d).rsplit("/", 1)[-1] for d in docs if isinstance(d, str)] if isinstance(docs, list) else []
            if names:
                return [
                    KiroProgressEvent(
                        type=KiroEventType.PROGRESS,
                        mode=self.mode,
                        stage=KiroStage.READING_SPEC,
                        summary=f"Applied steering: {', '.join(names)}",
                        payload={"steering": names},
                    )
                ]
            return []

        if sub_kind == "context_usage":
            usage_obj = meta.get("contextUsage")
            if isinstance(usage_obj, dict) and isinstance(usage_obj.get("usagePercentage"), (int, float)):
                self.context_pct = float(usage_obj["usagePercentage"])
        return []

    def _interaction_event(self, pending: dict[str, Any]) -> KiroProgressEvent:
        tool_id = str(pending.get("toolCallId") or "")
        interaction_type = str(pending.get("interactionType") or "user_input")
        question = str(pending.get("question") or self._titles.get(tool_id) or "Input required")
        options = [
            {
                "id": str(o.get("optionId") or ""),
                "name": str(o.get("name") or ""),
                "kind": str(o.get("kind") or ""),
            }
            for o in pending.get("options") or []
            if isinstance(o, dict)
        ]
        ask_root = pending.get("_meta") if isinstance(pending.get("_meta"), dict) else {}
        ask_meta = ask_root.get("kiro") if isinstance(ask_root.get("kiro"), dict) else {}
        tool_title = (
            (self._titles.get(tool_id) or question) if interaction_type == "tool_approval" else None
        )
        tool_input = self._inputs.get(tool_id)
        payload = {
            "interaction_type": interaction_type,
            "question": question,
            "options": options,
            "tool_call_id": tool_id,
            "ask_kind": ask_meta.get("askKind"),
            "tool_title": tool_title,
            "tool_input": _truncate(tool_input) if tool_input else None,
            "approve_token": trust_token_for_tool(tool_title) if interaction_type == "tool_approval" else None,
        }
        return KiroProgressEvent(
            type=KiroEventType.INTERACTION,
            mode=self.mode,
            stage=KiroStage.TOOL_USE,
            tool=tool_title,
            summary=question,
            payload=payload,
        )

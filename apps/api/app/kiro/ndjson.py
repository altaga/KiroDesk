"""Resilient NDJSON/ACP stream-json parser and async file tailer for kiro-cli."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from app.kiro.types import EngineMode, KiroEventType, KiroProgressEvent, KiroStage

_MUTATING_TOOLS = frozenset(
    {
        "fs_write",
        "execute_bash",
        "patch",
        "write",
        "edit",
        "run",
        "bash",
        "shell",
        "exec",
        "delete",
    }
)

_EVENT_TYPE_MAP: dict[str, KiroEventType] = {
    "progress": KiroEventType.PROGRESS,
    "status": KiroEventType.PROGRESS,
    "plan": KiroEventType.PROGRESS,
    "tool_call": KiroEventType.TOOL_CALL,
    "tool_use": KiroEventType.TOOL_CALL,
    "tool_call_update": KiroEventType.TOOL_CALL,
    "approval_required": KiroEventType.APPROVAL_REQUIRED,
    "delta": KiroEventType.DELTA,
    "text": KiroEventType.DELTA,
    "agent_message_chunk": KiroEventType.DELTA,
    "agent_thought_chunk": KiroEventType.PROGRESS,
    "result": KiroEventType.RESULT,
    "done": KiroEventType.RESULT,
    "error": KiroEventType.ERROR,
}

_STAGE_MAP: dict[str, KiroStage] = {
    "reading_spec": KiroStage.READING_SPEC,
    "planning": KiroStage.PLANNING,
    "tool_use": KiroStage.TOOL_USE,
    "synthesizing": KiroStage.SYNTHESIZING,
    "done": KiroStage.DONE,
}


def _extract_text_from_update(update: dict[str, Any]) -> str:
    content = update.get("content")
    if isinstance(content, dict):
        for key in ("text", "data"):
            val = content.get(key)
            if isinstance(val, str):
                return val
    if isinstance(content, str):
        return content
    for key in ("text", "delta", "message"):
        val = update.get(key)
        if isinstance(val, str):
            return val
    return ""


def _parse_session_update_dict(update: dict[str, Any], mode: EngineMode) -> KiroProgressEvent:
    kind = str(
        update.get("sessionUpdate")
        or update.get("kind")
        or update.get("type")
        or "session_update"
    ).strip().lower()

    tool_obj = update.get("toolCall") if isinstance(update.get("toolCall"), dict) else {}
    raw_tool = (
        update.get("title")
        or update.get("toolName")
        or update.get("name")
        or update.get("tool")
        or tool_obj.get("title")
        or tool_obj.get("name")
    )
    tool_name = str(raw_tool).strip() if isinstance(raw_tool, str) and raw_tool.strip() else None

    if kind == "agent_message_chunk":
        text = _extract_text_from_update(update)
        return KiroProgressEvent(
            type=KiroEventType.DELTA,
            mode=mode,
            stage=KiroStage.SYNTHESIZING,
            summary=text.strip()[:120] or "Streaming response chunk",
            payload={"text": text},
        )

    if kind in {"tool_call", "tool_call_update"}:
        ev_type = (
            KiroEventType.APPROVAL_REQUIRED
            if tool_name and tool_name.lower() in _MUTATING_TOOLS
            else KiroEventType.TOOL_CALL
        )
        return KiroProgressEvent(
            type=ev_type,
            mode=mode,
            stage=KiroStage.TOOL_USE,
            tool=tool_name,
            summary=str(update.get("status") or f"Tool {tool_name or 'call'}"),
            payload=update,
        )

    return KiroProgressEvent(
        type=_EVENT_TYPE_MAP.get(kind, KiroEventType.PROGRESS),
        mode=mode,
        stage=KiroStage.PLANNING,
        summary=f"Session update: {kind}",
        payload=update,
    )


def _parse_kiro_v3_stream_event(raw: dict[str, Any], raw_type: str, mode: EngineMode) -> KiroProgressEvent | None:
    """Parse kiro-cli 3.5+ stream-json RunStarted/Metadata/SessionUpdate/RunFinished lines."""
    data_dict = raw.get("data") if isinstance(raw.get("data"), dict) else {}

    if raw_type == "runstarted":
        engine = data_dict.get("engine") or raw.get("engine")
        summary = f"Started kiro-cli engine ({engine})." if engine else "Started kiro-cli run."
        return KiroProgressEvent(
            type=KiroEventType.PROGRESS,
            mode=mode,
            stage=KiroStage.PLANNING,
            summary=summary,
            payload=data_dict,
        )

    if raw_type == "metadata":
        return KiroProgressEvent(
            type=KiroEventType.PROGRESS,
            mode=mode,
            stage=KiroStage.PLANNING,
            summary="Received kiro-cli metadata.",
            payload=data_dict,
        )

    if raw_type == "sessionupdate":
        if isinstance(raw.get("update"), dict):
            update_obj = raw["update"]
        elif isinstance(data_dict.get("update"), dict):
            update_obj = data_dict["update"]
        elif data_dict:
            update_obj = data_dict
        else:
            update_obj = raw
        return _parse_session_update_dict(update_obj, mode)

    if raw_type == "runfinished":
        final_text = (
            raw.get("finalText")
            or data_dict.get("finalText")
            or raw.get("output")
            or data_dict.get("output")
            or ""
        )
        return KiroProgressEvent(
            type=KiroEventType.RESULT,
            mode=mode,
            stage=KiroStage.DONE,
            summary="Completed kiro-cli stream-json run.",
            payload={"output": str(final_text).strip()},
        )

    return None


def _parse_acp_envelope(raw: dict[str, Any], mode: EngineMode) -> KiroProgressEvent | None:
    """Parse JSON-RPC / ACP stream-json event envelopes emitted by kiro-cli."""
    if "error" in raw and isinstance(raw["error"], dict):
        err_msg = str(raw["error"].get("message") or "kiro-cli reported an error.")
        return KiroProgressEvent(
            type=KiroEventType.ERROR,
            mode=mode,
            stage=KiroStage.DONE,
            summary=err_msg,
            payload=raw["error"],
        )

    if "result" in raw and isinstance(raw["result"], dict) and "stopReason" in raw["result"]:
        return KiroProgressEvent(
            type=KiroEventType.RESULT,
            mode=mode,
            stage=KiroStage.DONE,
            summary=f"Completed stream-json turn ({raw['result'].get('stopReason', 'done')}).",
            payload=raw["result"],
        )

    params = raw.get("params")
    if not isinstance(params, dict):
        return None
    update = params.get("update")
    if not isinstance(update, dict):
        return None
    return _parse_session_update_dict(update, mode)


def parse_ndjson_line(
    line: str,
    *,
    mode: EngineMode = EngineMode.KIRO_CLI,
) -> KiroProgressEvent | None:
    """Parse one NDJSON or stream-json line into a KiroProgressEvent."""
    stripped = line.strip()
    if not stripped:
        return None

    try:
        raw: Any = json.loads(stripped)
    except json.JSONDecodeError:
        return None

    if not isinstance(raw, dict):
        return None

    raw_type = str(raw.get("type") or raw.get("event") or "progress").strip().lower()
    if raw_type in {"runstarted", "metadata", "sessionupdate", "runfinished"}:
        v3_event = _parse_kiro_v3_stream_event(raw, raw_type, mode)
        if v3_event is not None:
            return v3_event

    if "params" in raw or "jsonrpc" in raw or ("result" in raw and isinstance(raw.get("result"), dict)):
        acp_event = _parse_acp_envelope(raw, mode)
        if acp_event is not None:
            return acp_event

    raw_tool = raw.get("tool") or raw.get("tool_name")
    tool_name = str(raw_tool).strip() if isinstance(raw_tool, str) and raw_tool.strip() else None

    event_type = _EVENT_TYPE_MAP.get(raw_type, KiroEventType.PROGRESS)
    if tool_name and tool_name.lower() in _MUTATING_TOOLS:
        event_type = KiroEventType.APPROVAL_REQUIRED
    elif tool_name and event_type == KiroEventType.PROGRESS:
        event_type = KiroEventType.TOOL_CALL

    raw_stage = str(raw.get("stage") or "").strip().lower()
    default_stage = KiroStage.TOOL_USE if tool_name else KiroStage.PLANNING
    if event_type == KiroEventType.RESULT:
        default_stage = KiroStage.DONE
    stage = _STAGE_MAP.get(raw_stage, default_stage)

    summary = str(raw.get("summary") or raw.get("message") or raw_type).strip()
    payload = raw.get("payload") if isinstance(raw.get("payload"), dict) else {}
    timestamp = raw.get("timestamp")

    kwargs: dict[str, Any] = {
        "type": event_type,
        "mode": mode,
        "stage": stage,
        "tool": tool_name,
        "summary": summary or "Engine step",
        "payload": payload,
    }
    if isinstance(timestamp, str) and timestamp.strip():
        kwargs["timestamp"] = timestamp.strip()

    return KiroProgressEvent(**kwargs)


async def tail_ndjson_file(
    path: Path,
    stop_event: asyncio.Event,
    *,
    mode: EngineMode = EngineMode.KIRO_CLI,
    poll_interval: float = 0.05,
) -> AsyncIterator[KiroProgressEvent]:
    """Tail an NDJSON progress file incrementally until stop_event is set and drained."""
    offset = 0
    buffer = ""

    while True:
        if path.exists():
            with path.open("r", encoding="utf-8", errors="replace") as handle:
                handle.seek(offset)
                chunk = handle.read()
                offset = handle.tell()
            if chunk:
                buffer += chunk
                while "\n" in buffer:
                    line, buffer = buffer.split("\n", 1)
                    event = parse_ndjson_line(line, mode=mode)
                    if event is not None:
                        yield event

        if stop_event.is_set():
            if buffer.strip():
                event = parse_ndjson_line(buffer, mode=mode)
                if event is not None:
                    yield event
            break

        await asyncio.sleep(poll_interval)

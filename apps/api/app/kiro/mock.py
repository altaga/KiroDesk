"""Deterministic zero-credit mock engine matching kiro-cli event structure."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator

from app.kiro.types import (
    EngineMode,
    KiroEventType,
    KiroProgressEvent,
    KiroRunRequest,
    KiroStage,
)


class MockKiroEngine:
    """Emits normalized KiroProgressEvent sequences without external calls or credits."""

    def __init__(self, step_delay_seconds: float = 0.0) -> None:
        self._step_delay = step_delay_seconds

    async def stream(self, request: KiroRunRequest) -> AsyncIterator[KiroProgressEvent]:
        """Yield deterministic progress, tool, delta, and result events."""
        preview = request.prompt.strip().splitlines()[0][:100]
        kiro_session_id = request.resume_id or f"sess_mock_{request.session_id}"

        gate: dict[str, object] | None = None
        if request.mode == "spec" and not request.resume_id:
            gate = {
                "interaction_type": "user_input",
                "question": "Is this a new feature or a bugfix?",
                "options": [
                    {"id": "feature", "name": "Build a Feature", "kind": "allow_once"},
                    {"id": "bugfix", "name": "Fix a Bug", "kind": "allow_once"},
                ],
                "tool_call_id": "mock-question",
                "ask_kind": "question",
                "tool_title": None,
                "tool_input": None,
                "approve_token": None,
            }
        elif request.agent == "kd-spec-writer" and not request.approve_tools:
            gate = {
                "interaction_type": "tool_approval",
                "question": "Write File",
                "options": [
                    {"id": "accept", "name": "Allow", "kind": "allow_once"},
                    {"id": "reject", "name": "Deny", "kind": "reject_once"},
                ],
                "tool_call_id": "mock-write",
                "ask_kind": "tool_call_approval",
                "tool_title": "Write File",
                "tool_input": '{"path": ".kiro/specs/demo/requirements.md"}',
                "approve_token": "fs_write",
            }

        if gate is not None:
            yield KiroProgressEvent(
                type=KiroEventType.PROGRESS,
                mode=EngineMode.MOCK,
                stage=KiroStage.READING_SPEC,
                summary="Loaded workspace .kiro/steering and specification context.",
                payload={"session_id": request.session_id, "agent": request.agent or "default"},
            )
            yield KiroProgressEvent(
                type=KiroEventType.INTERACTION,
                mode=EngineMode.MOCK,
                stage=KiroStage.TOOL_USE,
                tool=gate["tool_title"] if isinstance(gate["tool_title"], str) else None,
                summary=str(gate["question"]),
                payload=dict(gate),
            )
            yield KiroProgressEvent(
                type=KiroEventType.RESULT,
                mode=EngineMode.MOCK,
                stage=KiroStage.DONE,
                summary="Waiting for operator input.",
                payload={
                    "session_id": request.session_id,
                    "mode": EngineMode.MOCK.value,
                    "output": "",
                    "credits_used": 0.0,
                    "exit_code": 0,
                    "status": "awaiting_input",
                    "kiro_session_id": kiro_session_id,
                    "pending": dict(gate),
                },
            )
            return

        events = [
            KiroProgressEvent(
                type=KiroEventType.PROGRESS,
                mode=EngineMode.MOCK,
                stage=KiroStage.READING_SPEC,
                summary="Loaded workspace .kiro/steering and specification context.",
                payload={"session_id": request.session_id, "agent": request.agent or "default"},
            ),
            KiroProgressEvent(
                type=KiroEventType.PROGRESS,
                mode=EngineMode.MOCK,
                stage=KiroStage.PLANNING,
                summary=f"Planned mock execution for prompt: {preview}",
                payload={"credits_used": 0},
            ),
            KiroProgressEvent(
                type=KiroEventType.TOOL_CALL,
                mode=EngineMode.MOCK,
                stage=KiroStage.TOOL_USE,
                tool="read",
                summary="Inspected .kiro/specs/kiro-engine/requirements.md (mock).",
                payload={"path": ".kiro/specs/kiro-engine/requirements.md"},
            ),
            KiroProgressEvent(
                type=KiroEventType.TOOL_CALL,
                mode=EngineMode.MOCK,
                stage=KiroStage.TOOL_USE,
                tool="grep",
                summary="Checked workspace module layout (mock).",
                payload={"pattern": "KIRO_ENGINE_MODE"},
            ),
            KiroProgressEvent(
                type=KiroEventType.DELTA,
                mode=EngineMode.MOCK,
                stage=KiroStage.SYNTHESIZING,
                summary="Synthesizing response in zero-credit mock mode.",
                payload={
                    "text": f"[mock] Processed request for session '{request.session_id}': {preview}"
                },
            ),
            KiroProgressEvent(
                type=KiroEventType.RESULT,
                mode=EngineMode.MOCK,
                stage=KiroStage.DONE,
                summary="Completed mock engine run with 0 credits used.",
                payload={
                    "session_id": request.session_id,
                    "mode": EngineMode.MOCK.value,
                    "output": f"[mock] Processed request for session '{request.session_id}': {preview}",
                    "credits_used": 0.0,
                    "exit_code": 0,
                    "status": "completed",
                    "kiro_session_id": kiro_session_id,
                    "pending": None,
                },
            ),
        ]

        for event in events:
            if self._step_delay > 0:
                await asyncio.sleep(self._step_delay)
            yield event

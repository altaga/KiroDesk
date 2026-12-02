"""FastAPI endpoints for hybrid intent routing and context compression."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from app.config import Settings, get_settings
from app.kiro.routes import require_operator
from app.kiro.types import EngineMode
from app.router.context import compress_history
from app.router.intent import classify_intent

router = APIRouter(
    prefix="/api/router",
    tags=["router"],
    dependencies=[Depends(require_operator)],
)


class HistoryMessage(BaseModel):
    """Single conversation message eligible for history compression."""

    model_config = ConfigDict(extra="forbid")

    role: Literal["system", "user", "assistant"]
    content: str = Field(max_length=16000)


class RouterDecideRequest(BaseModel):
    """Validated input for routing decision and history compression."""

    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(min_length=1, max_length=16000)
    mode_override: EngineMode | None = None
    history: list[HistoryMessage] = Field(default_factory=list, max_length=100)
    max_history_chars: int = Field(default=4000, ge=256, le=32000)


@router.post("/decide")
def decide_route(
    request: Request,
    body: RouterDecideRequest,
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Classify turn intent and compact conversation history if oversized."""
    decision = classify_intent(
        body.prompt,
        mode_override=body.mode_override,
        default_mode=settings.kiro_engine_mode,
        local_inference=settings.local_inference_enabled,
    )
    raw_history = [item.model_dump() for item in body.history]
    compressed_history, chars_saved = compress_history(
        raw_history,
        max_chars=body.max_history_chars,
    )
    return {
        "ok": True,
        "data": {
            "decision": decision.model_dump(),
            "compressed_history": compressed_history,
            "chars_saved": chars_saved,
        },
        "meta": {"request_id": getattr(request.state, "request_id", "")},
    }

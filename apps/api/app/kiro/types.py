"""Core data models and exceptions for the Kiro engine subsystem."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class EngineMode(str, Enum):
    """Supported execution modes for KiroDesk turns."""

    MOCK = "mock"
    LOCAL = "local"
    KIRO_CLI = "kiro_cli"


class KiroEventType(str, Enum):
    """Normalized SSE event types emitted during an engine run."""

    PROGRESS = "progress"
    TOOL_CALL = "tool_call"
    APPROVAL_REQUIRED = "approval_required"
    INTERACTION = "interaction"
    DELTA = "delta"
    RESULT = "result"
    ERROR = "error"


class KiroStage(str, Enum):
    """Execution lifecycle stages reported to the operator cockpit."""

    READING_SPEC = "reading_spec"
    PLANNING = "planning"
    TOOL_USE = "tool_use"
    SYNTHESIZING = "synthesizing"
    DONE = "done"


class KiroRunRequest(BaseModel):
    """Validated input payload for running a turn through the engine."""

    model_config = ConfigDict(extra="forbid")

    session_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    prompt: str = Field(min_length=1, max_length=16000)
    agent: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    mode_override: EngineMode | None = None
    engine: Literal["v2", "v3"] | None = None
    mode: Literal["default", "spec"] | None = None
    model: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._-]{1,64}$")
    effort: Literal["low", "medium", "high", "xhigh", "max"] | None = None
    resume_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,80}$")
    approve_tools: list[str] = Field(default_factory=list, max_length=8)
    mcp_servers: list[str] = Field(default_factory=list, max_length=8)
    project: str | None = Field(default=None, pattern=r"^[a-z0-9][a-z0-9-]{1,39}$")
    # Run a recipe from .kiro/workflows/ instead of a free-form prompt.
    workflow: str | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{1,62}$")
    workflow_input: str | None = Field(default=None, max_length=500)

    @field_validator("mcp_servers")
    @classmethod
    def _mcp_server_names(cls, value: list[str]) -> list[str]:
        for item in value:
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", item):
                raise ValueError(f"Invalid MCP server name {item!r}.")
        return list(dict.fromkeys(value))


class KiroProgressEvent(BaseModel):
    """Unified progress envelope emitted by mock, local, and kiro_cli engines."""

    type: KiroEventType
    mode: EngineMode
    stage: KiroStage
    tool: str | None = None
    summary: str
    timestamp: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    )
    payload: dict[str, Any] = Field(default_factory=dict)


class KiroRunResult(BaseModel):
    """Final run summary returned after stream completion."""

    session_id: str
    mode: EngineMode
    output: str
    credits_used: float = 0.0
    exit_code: int = 0


class KiroEngineError(Exception):
    """Structured fail-closed error raised by Kiro engine components."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status_code: int = 400,
        field: str | None = None,
        retryable: bool = False,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.field = field
        self.retryable = retryable

"""Application configuration with fail-closed validation."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.kiro.types import EngineMode

_FORBIDDEN_TRUST_TOKENS = frozenset({"*", "all", "trust-all-tools"})
# Write and shell access is only ever granted per action, after the operator approves it.
_MUTATING_TRUST_TOKENS = frozenset({"write", "fs_write", "shell", "execute_bash", "bash", "use_aws"})


class Settings(BaseSettings):
    """Runtime settings for the KiroDesk edge API."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    kiro_engine_mode: EngineMode = EngineMode.LOCAL
    # Optional run caps. 0 (the default) means no cap, like Kiro itself: the only limit is the credits
    # of the Kiro account signed in on the board, which kiro-cli enforces.
    kiro_max_runs_per_session: int = Field(default=0, ge=0, le=1000)
    # Live kiro_cli runs per account per UTC day, whatever session ids it uses. Persisted on disk.
    kiro_max_runs_per_day: int = Field(default=0, ge=0, le=100000)
    # Refuse kiro_cli runs in a workspace that lacks the KiroDesk PreToolUse guard hook.
    kiro_require_guard_hooks: bool = True
    kiro_engine: Literal["v2", "v3"] = "v3"
    kiro_default_model: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._-]{1,64}$")
    kiro_allow_shell_approval: bool = False
    kiro_trust_tools: str = "fs_read,grep,glob"
    # Run shell commands inside Kiro's local sandbox (needs bwrap on Linux); a sandbox failure is fatal.
    kiro_sandbox: bool = False
    # Exit with code 3 if an MCP server the run depends on fails to start, instead of running without it.
    kiro_require_mcp_startup: bool = False
    kiro_timeout_seconds: int = Field(default=120, ge=5, le=1800)
    kiro_workspace_root: Path = Path(".")
    kirodesk_projects_root: Path | None = None
    # KiroDesk answers in one language regardless of the language of the request ("" disables the hint).
    kirodesk_response_language: str = Field(default="English", pattern=r"^[A-Za-z ]{0,30}$")
    kiro_cli_bin: str = "kiro-cli"
    kiro_api_key: SecretStr | None = None
    kirodesk_db_path: Path = Path("data/kirodesk.db")
    kirodesk_operator_token: SecretStr | None = None
    kirodesk_node_name: str | None = None
    # "auto": on-board (Ollama) inference only when the board has a GPU; "on"/"off" force it.
    kirodesk_local_inference: Literal["auto", "on", "off"] = "auto"
    ollama_base_url: str = "http://127.0.0.1:11434"
    ollama_model: str = "qwen2.5:1.5b"
    # Loopback ports the cockpit's app preview may open (comma separated). Nothing else is reachable.
    kirodesk_preview_ports: str = Field(default="5173", pattern=r"^\d{2,5}(,\d{2,5}){0,9}$")

    @field_validator("kiro_trust_tools")
    @classmethod
    def validate_trust_tools(cls, value: str) -> str:
        """Reject wildcard or unrestricted tool approvals."""
        tools = [item.strip() for item in value.split(",") if item.strip()]
        if not tools:
            raise ValueError("KIRO_TRUST_TOOLS must list at least one read-only tool.")
        for tool in tools:
            lowered = tool.lower()
            if lowered in _FORBIDDEN_TRUST_TOKENS or tool.startswith("-") or "*" in tool or "?" in tool:
                raise ValueError(f"Unrestricted tool token {tool!r} is not permitted.")
            if lowered in _MUTATING_TRUST_TOKENS:
                raise ValueError(
                    f"Tool {tool!r} can change the board; it is approved per action, never trusted by default."
                )
        return ",".join(tools)

    @property
    def local_inference_enabled(self) -> bool:
        """Whether turns may be routed to the on-board model."""
        if self.kirodesk_local_inference == "auto":
            from app.edge.gpu import board_has_gpu

            return board_has_gpu()
        return self.kirodesk_local_inference == "on"

    def trust_tools_list(self) -> list[str]:
        """Return the normalized read-only tool allowlist."""
        return [item.strip() for item in self.kiro_trust_tools.split(",") if item.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached runtime settings."""
    return Settings()

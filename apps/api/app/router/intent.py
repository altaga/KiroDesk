"""Rule-based intent classifier for hybrid local vs. kiro_cli routing."""

from __future__ import annotations

import re

from pydantic import BaseModel

from app.kiro.types import EngineMode

_HEAVY_PATTERN = re.compile(
    r"\b("
    r"spec|specs|architect|architecture|refactor|debug|traceback|exception|"
    r"implement|implementation|endpoint|schema|migration|security|audit|"
    r"deploy|docker|dockerfile|patch|pytest|vitest|kiro-cli|middleware|bug"
    r")\b",
    re.IGNORECASE,
)

_LIGHT_PATTERN = re.compile(
    r"\b("
    r"hi|hello|hey|thanks|thank you|translate|"
    r"format|reformat|rewrite|typo|typos|summarize|ping|status"
    r")\b",
    re.IGNORECASE,
)


class RouteDecision(BaseModel):
    """Normalized routing decision and credit-savings estimate."""

    target_mode: EngineMode
    recommended_live_mode: EngineMode
    reason: str
    estimated_credits_saved: int
    was_manual_override: bool


def classify_intent(
    prompt: str,
    *,
    mode_override: EngineMode | None = None,
    default_mode: EngineMode = EngineMode.LOCAL,
    local_inference: bool = True,
) -> RouteDecision:
    """Select the cheapest capable mode while respecting explicit operator overrides."""
    if mode_override is not None:
        return RouteDecision(
            target_mode=mode_override,
            recommended_live_mode=mode_override,
            reason="Manual engine mode selected by operator.",
            estimated_credits_saved=1 if mode_override != EngineMode.KIRO_CLI else 0,
            was_manual_override=True,
        )

    cleaned = prompt.strip()
    has_code_fence = "```" in cleaned
    has_heavy_signal = bool(_HEAVY_PATTERN.search(cleaned)) or has_code_fence or len(cleaned) > 220

    if has_heavy_signal:
        recommended = EngineMode.KIRO_CLI
        reason = "Engineering or multi-step specification workload requires kiro_cli."
        saved = 0
    elif _LIGHT_PATTERN.search(cleaned) or len(cleaned) <= 120:
        recommended = EngineMode.LOCAL
        reason = "Lightweight request handled locally without spending Kiro credits."
        saved = 1
    else:
        recommended = EngineMode.LOCAL
        reason = "Medium general query routed locally to conserve Kiro credits."
        saved = 1

    if not local_inference:
        recommended = EngineMode.KIRO_CLI
        reason = "This board has no on-board model; every turn runs on Kiro."
        saved = 0
        target = EngineMode.KIRO_CLI
    elif default_mode == EngineMode.LOCAL:
        target = EngineMode.LOCAL
    else:
        target = recommended

    return RouteDecision(
        target_mode=target,
        recommended_live_mode=recommended,
        reason=reason,
        estimated_credits_saved=saved,
        was_manual_override=False,
    )

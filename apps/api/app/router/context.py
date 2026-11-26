"""Conversation history compaction to minimize upstream prompt size."""

from __future__ import annotations


def compress_history(
    messages: list[dict[str, str]],
    *,
    max_chars: int = 4000,
    keep_recent: int = 4,
) -> tuple[list[dict[str, str]], int]:
    """Compact older turns when history exceeds max_chars while preserving recent turns."""
    total_chars = sum(len(msg.get("content", "")) for msg in messages)
    if total_chars <= max_chars or len(messages) <= keep_recent:
        return [dict(msg) for msg in messages], 0

    recent = [dict(msg) for msg in messages[-keep_recent:]]
    older = messages[:-keep_recent]
    recent_chars = sum(len(msg.get("content", "")) for msg in recent)
    summary_budget = max(160, max_chars - recent_chars)

    snippets: list[str] = []
    for item in older:
        role = item.get("role", "user")
        text = " ".join(item.get("content", "").split())
        if text:
            snippets.append(f"[{role}] {text[:120]}")

    header = f"Compacted {len(older)} earlier turns: "
    joined = header + " | ".join(snippets)
    if len(joined) > summary_budget:
        joined = joined[: max(0, summary_budget - 3)].rstrip() + "..."

    result = [{"role": "system", "content": joined}, *recent]
    new_chars = sum(len(msg.get("content", "")) for msg in result)
    return result, max(0, total_chars - new_chars)

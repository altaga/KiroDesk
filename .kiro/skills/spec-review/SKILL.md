---
name: spec-review
description: Review a Kiro spec (requirements.md, design.md, tasks.md) for ambiguity, conflicts and missing edge cases, and report open tasks. Use when asked to review, audit or summarise a spec.
---

# Spec review

1. Read the spec folder under `.kiro/specs/<name>/` in this order: requirements, design, tasks.
2. Requirements: each must follow `WHEN <condition> THE SYSTEM SHALL <behaviour>`. Flag any that are vague, untestable, or contradict another.
3. Design: every requirement must be covered by a component or flow. List requirements with no matching design.
4. Tasks: count `- [x]` and `- [ ]`. Report done / total and name the next three open tasks.
5. Output three sections: Gaps (blocking), Risks (non-blocking), Progress. Cite file and heading for every point.
6. Never edit the spec during a review.

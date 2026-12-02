---
name: spec-review
description: Review a Kiro spec (requirements.md, design.md, tasks.md) for ambiguity, conflicts, drift from the code and missing edge cases, and report open tasks. Use when asked to review, audit or summarise a spec.
---

# Spec review

The format rules are in `.kiro/steering/specs.md`. Never edit the spec during a review.

1. Read `.kiro/specs/<name>/` in this order: requirements, design, tasks.
2. **Requirements.** For each one check:
   - EARS form (`WHEN` / `IF … THEN` / `WHILE` / invariant `THE SYSTEM SHALL`), one behaviour, exact values;
   - a status tag (`[built, tested]`, `[built]`, `[open]`, `[removed]`);
   - no conflict with another requirement or another spec.
3. **Drift.** Spot-check `[built]` requirements against the source with read, grep and glob: the route, setting, error code or limit must exist with the stated value. Report every mismatch with the file and line. Source files win.
4. **Design.** Every requirement appears in the Requirement coverage table. List requirements with no design or no test.
5. **Tasks.** Count `- [x]` and `- [ ]`. List `[open]` requirements without a task, open tasks already done in code, and tasks duplicated in other specs.
6. Output four sections, citing file and heading for every point:
   - **Gaps** (blocking): wrong, untestable or untracked requirements.
   - **Drift**: spec says one thing, code another.
   - **Risks** (non-blocking).
   - **Progress**: done / total and the next three open tasks.

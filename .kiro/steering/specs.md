---
inclusion: fileMatch
fileMatchPattern: [".kiro/specs/**/*.md"]
---

# Writing and updating specs

Every feature lives in `.kiro/specs/<feature>/` with `requirements.md`, `design.md` and `tasks.md`. Source files win over any spec: when code and spec disagree, fix the spec in the same change.

## requirements.md

- Open with one paragraph of scope, the list of components (with paths), and related specs.
- Number requirements `R<n>.<m>`. Write each in EARS form:
  - `WHEN <event>, THE SYSTEM SHALL <response>.`
  - `IF <unwanted condition>, THEN THE SYSTEM SHALL <response>.`
  - `WHILE <state>, THE SYSTEM SHALL <response>.`
  - `THE SYSTEM SHALL <always-true property>.` only for invariants.
- One behaviour per requirement, with exact values (codes, limits, timeouts, paths).
- End every requirement with one status tag:
  - `[built, tested]` verified in code and covered by a test (name the test file when useful);
  - `[built]` verified in code, no test;
  - `[open]` not built; it must have a task in `tasks.md`;
  - `[removed]` kept for history, with the date and reason, when a feature is withdrawn.
- Close with **Open questions** (numbered `Q<n>`) and, if any, **Decisions** with who decided.

## design.md

- Describe components, data, routes and flows. Do not repeat requirement text.
- End with a **Requirement coverage** table: requirement ids, where they are implemented, and the test that covers them (or "none").

## tasks.md

- Two sections: **Done** and **Open**, as `- [x]` / `- [ ]` checklists, each task citing requirement ids.
- Every `[open]` requirement has an open task; every finished task is checked in the same change that finishes it.
- A gap shared by several specs (for example "no web test runner") has one owning task; other specs reference it instead of repeating it.

## Reviews

Use the `spec-review` skill. Never edit a spec during a review.

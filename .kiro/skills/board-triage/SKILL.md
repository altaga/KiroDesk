---
name: board-triage
description: Triage a physical edge board (Jetson-class) using the board MCP tools. Use when asked about board health, temperature, memory, disk, services, or "what is wrong with this board".
---

# Board triage

Use the `board` MCP tools for every fact. Never guess a number.

1. Read telemetry first: CPU/GPU/SoC temperature, memory available, disk free, load average.
2. List service states and flag anything not `active`.
3. Compare against these limits and call out every breach:
   - temperature above 75 °C is a warning, above 85 °C is critical
   - memory available under 15 % or disk free under 10 % is a warning
   - load average above the CPU count for 15 minutes is a warning
4. Report as a short table: metric, value, status. Then a ranked list of problems with one recommended action each.
5. You cannot change the board. Phrase remediation as steps for the operator to approve, never as something already done.

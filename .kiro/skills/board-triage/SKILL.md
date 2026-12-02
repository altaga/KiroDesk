---
name: board-triage
description: Triage a physical edge board (Jetson-class) using the board MCP tools. Use when asked about board health, temperature, memory, disk, services, logs, or "what is wrong with this board".
---

# Board triage

Use the `board` MCP tools for every fact. Never guess a number, and say "not reported" when a tool does not return a value.

1. `edge_metrics`: CPU / GPU / SoC temperatures, memory available, disk free, load average, uptime.
2. `service_status`: the state of `kirodesk-api`, `kirodesk-agent` and `ollama`. Flag anything not `active`.
3. For each unhealthy service, read its last lines with `service_logs` (at most 200) and quote only the relevant error lines. Never quote a token, key or password from a log; write `[redacted]`.
4. Compare against these limits and call out every breach:
   - temperature above 75 °C is a warning, above 85 °C is critical;
   - memory available under 15 % or disk free under 10 % is a warning;
   - load average above the CPU count for 15 minutes is a warning;
   - uptime under 10 minutes means a recent reboot: say so, and mention that the relay may take 1–2 minutes to reconnect while the clock syncs.
5. If asked about project state, add `spec_progress` (open tasks per spec).
6. Report as a short table (metric, value, status), then a ranked list of problems with one recommended action each.
7. You cannot change the board. Phrase remediation as steps for the operator to approve, never as something already done.

# kirodesk-board power

Gives any Kiro IDE or CLI (V3) session read-only access to a board's telemetry and service state through the `board` MCP server, plus a `board-triage` skill.

## Install

1. Copy `apps/board-mcp/server.py` from KiroDesk to the machine that will run it.
2. Set `KIRODESK_BOARD_MCP` to its absolute path and approve that variable under *Mcp Approved Env Vars* in Kiro settings.
3. In the IDE powers panel choose **Add Custom Power → Import power from a folder** and pick this folder (or import the repository URL and this subfolder).

The skill activates on keywords such as "board", "temperature" or "services".

The tools are read-only; the server cannot change the board.

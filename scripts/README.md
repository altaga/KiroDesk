# Maintenance scripts

Helpers used to operate a deployment. The home-node installer is separate and lives in [`software`](../software/README.md).

| Script | Purpose |
|---|---|
| [create-owner.mjs](./create-owner.mjs) | Creates the owner account with a random password that is never printed |
| [enable-board-sandbox.sh](./enable-board-sandbox.sh) | Adds the AppArmor profile that Kiro's sandbox needs |
| [update-board.ps1](./update-board.ps1) | Installs changed files on a board, with a backup and a restart |
| [sync-kiro-to-board.ps1](./sync-kiro-to-board.ps1) | Copies `.kiro/` and `AGENTS.md` to a board and fixes the MCP path |
| [render-brand.mjs](./render-brand.mjs) | Renders the raster brand assets |

Back to the [README](../README.md).

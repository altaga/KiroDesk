<#
.SYNOPSIS
  Copies the project's .kiro folder and AGENTS.md to a board and re-applies the board-specific MCP path.

.DESCRIPTION
  Workflow step sessions do not start in the project root, so on a board the `board` MCP server must be
  referenced by an absolute path, while the repository keeps the portable relative one. Copying .kiro
  from the repository would overwrite that path; this script copies and then fixes it in one step.
  It also marks the hook scripts executable. Nothing else on the board is changed.

  Needs PuTTY's pscp and plink on PATH. The password is read from the BOARD_PASSWORD environment
  variable, or plink asks for it. It is never stored.

.EXAMPLE
  $env:BOARD_PASSWORD = Read-Host -AsSecureString | ConvertFrom-SecureString -AsPlainText
  ./scripts/sync-kiro-to-board.ps1 -Board 192.168.55.1 -User operator -RemoteRoot /home/operator/kirodesk -HostKey "SHA256:..."
#>
param(
  [Parameter(Mandatory)] [string] $Board,
  [Parameter(Mandatory)] [string] $User,
  [Parameter(Mandatory)] [string] $RemoteRoot,
  [string] $HostKey = "",
  [string] $Repo = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = "Stop"
if ($RemoteRoot -notmatch '^/[A-Za-z0-9_./-]+$') { throw "RemoteRoot must be a plain absolute path." }
if ($User -notmatch '^[A-Za-z0-9_.-]+$') { throw "User contains unexpected characters." }

$auth = @()
if ($HostKey) { $auth += @("-hostkey", $HostKey) }
if ($env:BOARD_PASSWORD) { $auth += @("-batch", "-pw", $env:BOARD_PASSWORD) }

Write-Host "Copying .kiro and AGENTS.md to ${User}@${Board}:$RemoteRoot"
& pscp @auth -r (Join-Path $Repo ".kiro") "${User}@${Board}:$RemoteRoot/"
& pscp @auth (Join-Path $Repo "AGENTS.md") "${User}@${Board}:$RemoteRoot/AGENTS.md"

$remote = @"
cd '$RemoteRoot'
sed -i 's#"apps/board-mcp/server.py"#"$RemoteRoot/apps/board-mcp/server.py"#' .kiro/agents/kd-board-ops.json .kiro/settings/mcp.json
chmod +x .kiro/hooks/*.py
grep -c '$RemoteRoot/apps/board-mcp/server.py' .kiro/agents/kd-board-ops.json .kiro/settings/mcp.json
"@
& plink @auth -ssh "${User}@${Board}" ($remote -replace "`r", "")

Write-Host "Done. The board MCP path now points at $RemoteRoot/apps/board-mcp/server.py"

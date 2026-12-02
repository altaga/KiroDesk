<#
.SYNOPSIS
  Installs changed repository files on a board, backing up what they replace, then restarts its services.

.DESCRIPTION
  The board keeps a plain copy of the repository (no git) under -RemoteRoot. For every file in -Files this
  script copies the board's current version to .kd-backup/<UTC stamp>/<same path>, uploads the new one,
  restarts the services named in -Restart and checks that they are active and that /health answers.

  Needs PuTTY's pscp and plink on PATH. The password comes from the BOARD_PASSWORD environment variable
  and is never printed or stored. The host key is pinned (-HostKey); a different key aborts the update.

  The target comes from -Board, -User, -RemoteRoot and -HostKey, or from the BOARD_HOST, BOARD_USER,
  BOARD_ROOT and BOARD_HOSTKEY environment variables.

  Rollback: ./scripts/update-board.ps1 -Rollback <stamp> restores every file saved under that stamp.

.EXAMPLE
  ./scripts/update-board.ps1 -Files apps/board-agent/desk_agent.py -Restart agent
.EXAMPLE
  ./scripts/update-board.ps1 -Files apps/api/app/chat/store.py,apps/api/app/main.py -Restart api -DryRun
.EXAMPLE
  ./scripts/update-board.ps1 -Rollback 20261201093000 -Restart api,agent
#>
param(
  [string[]] $Files = @(),
  [ValidateSet("api", "agent")] [string[]] $Restart = @(),
  [string] $Rollback = "",
  [switch] $DryRun,
  [string] $Board = $env:BOARD_HOST,
  [string] $User = $env:BOARD_USER,
  [string] $RemoteRoot = $env:BOARD_ROOT,
  [string] $HostKey = $env:BOARD_HOSTKEY,
  [string] $Repo = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = "Stop"
if (-not $env:BOARD_PASSWORD) { throw "Set BOARD_PASSWORD first (it is read from the environment, never from arguments)." }
if (-not ($Board -and $User -and $RemoteRoot -and $HostKey)) { throw "Set BOARD_HOST, BOARD_USER, BOARD_ROOT and BOARD_HOSTKEY, or pass -Board, -User, -RemoteRoot and -HostKey." }
if ($RemoteRoot -notmatch '^/[A-Za-z0-9_./-]+$') { throw "RemoteRoot must be a plain absolute path." }
if ($User -notmatch '^[A-Za-z0-9_.-]+$') { throw "User contains unexpected characters." }
if ($Rollback -and $Rollback -notmatch '^\d{14}$') { throw "Rollback must be a 14-digit stamp such as 20261201093000." }
if (-not $Rollback -and $Files.Count -eq 0 -and $Restart.Count -eq 0) { throw "Nothing to do: pass -Files, -Restart or -Rollback." }

$auth = @("-batch", "-hostkey", $HostKey, "-pw", $env:BOARD_PASSWORD)
$target = "${User}@${Board}"
$services = @{ api = "kirodesk-api"; agent = "kirodesk-agent" }

function Invoke-Board([string] $Command, [switch] $Sudo) {
  $cmd = $Command -replace "`r", ""
  if ($Sudo) {
    # sudo reads the password from stdin, so it never appears in a command line on the board.
    $out = $env:BOARD_PASSWORD | & plink @auth -ssh $target "sudo -S -p '' sh -c '$cmd'" 2>&1
  } else {
    $out = & plink @auth -ssh $target $cmd 2>&1
  }
  if ($LASTEXITCODE -ne 0) { throw "Board command failed ($LASTEXITCODE): $out" }
  return $out
}

# Only plain relative paths inside the repository; nothing outside apps/, packages/ or AGENTS.md.
$rel = @()
# "-File" invocations pass a comma list as one string; accept both forms.
foreach ($f in ($Files | ForEach-Object { $_ -split ',' } | Where-Object { $_.Trim() })) {
  $p = ($f -replace '\\', '/').Trim()
  if ($p -notmatch '^(apps|packages)/[A-Za-z0-9_./-]+$' -and $p -ne 'AGENTS.md') { throw "Refusing path '$p'." }
  if ($p -match '(^|/)\.\.(/|$)' -or $p -match '(^|/)\.env') { throw "Refusing path '$p'." }
  if (-not (Test-Path -LiteralPath (Join-Path $Repo $p) -PathType Leaf)) { throw "Local file not found: $p" }
  $rel += $p
}

$stamp = if ($Rollback) { $Rollback } else { (Get-Date).ToUniversalTime().ToString("yyyyMMddHHmmss") }
$backup = "$RemoteRoot/.kd-backup/$stamp"

Write-Host "Board: $target ($(Invoke-Board 'hostname'))"

if ($Rollback) {
  $list = Invoke-Board "cd '$backup' && find . -type f | sed 's#^./##'"
  Write-Host "Files in backup ${stamp}:"; $list | ForEach-Object { Write-Host "  $_" }
  if (-not $DryRun) {
    Invoke-Board "cd '$backup' && find . -type f -exec cp -p {} '$RemoteRoot/{}' \;" | Out-Null
    Write-Host "Restored."
  }
} else {
  foreach ($p in $rel) {
    $remote = "$RemoteRoot/$p"
    $dir = $remote.Substring(0, $remote.LastIndexOf('/'))
    $bdir = "$backup/" + ($(if ($p.Contains('/')) { $p.Substring(0, $p.LastIndexOf('/')) } else { "." }))
    $exists = Invoke-Board "test -f '$remote' && echo yes || echo new"
    Write-Host ("  {0,-4} {1}" -f $exists, $p)
    if ($DryRun) { continue }
    if ($exists -eq "yes") { Invoke-Board "mkdir -p '$bdir' && cp -p '$remote' '$bdir/'" | Out-Null }
    Invoke-Board "mkdir -p '$dir'" | Out-Null
    & pscp @auth (Join-Path $Repo $p) "${target}:$remote" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Upload failed for $p" }
  }
  if (-not $DryRun -and $rel.Count) { Write-Host "Backup: $backup (rollback with -Rollback $stamp)" }
}

if ($DryRun) { Write-Host "Dry run: nothing changed."; return }

foreach ($s in $Restart) {
  $unit = $services[$s]
  Invoke-Board "systemctl restart $unit" -Sudo | Out-Null
}
if ($Restart.Count) {
  Start-Sleep -Seconds 4
  foreach ($s in $Restart) { Write-Host ("  {0}: {1}" -f $services[$s], (Invoke-Board "systemctl is-active $($services[$s]) || true")) }
  if ($Restart -contains "api") {
    Write-Host ("  /health: " + (Invoke-Board "curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8000/health || true"))
  }
  if ($Restart -contains "agent") {
    Write-Host "  agent log:"; Invoke-Board "journalctl -u kirodesk-agent -n 5 --no-pager -o cat || true" -Sudo | ForEach-Object { Write-Host "    $_" }
  }
}

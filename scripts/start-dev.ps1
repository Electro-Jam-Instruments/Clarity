<#
.SYNOPSIS
  Launch the Clarity DEV stack (node server + Vite frontend) on the
  isolated DEV ports, serving the repo working-tree code, WITHOUT touching the
  user's production/local server (3001 / 5001 / 5173).

.DESCRIPTION
  Headless-friendly dev launcher. Spawns the two components as INDEPENDENT,
  job-DETACHED processes via WMI (Win32_Process.Create), each writing to its own log
  file under -LogDir.

  Why WMI / Win32_Process.Create instead of Start-Process or start-servers.bat?
    - AGENT-KILL TREND (important): When an automation/agent runs a launcher from its
      shell, child processes inherit the shell's Windows Job Object. When that
      shell/turn is torn down (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE), every descendant
      is killed too — so the dev server "gets killed by the agent" between turns.
      Win32_Process.Create parents the new process to WmiPrvSE, OUTSIDE the agent's
      job object, so it survives across turns. This is the ONLY reliable way observed.
    - start-servers.bat dev runs the server and Vite in the console it is started
      from (never another window), so it ends with that console - and with
      the agent shell that started it.
    - scripts/dev-launcher.mjs runs in the FOREGROUND and kills its own children on
      exit (taskkill /T). Under an agent shell the node parent is reaped with the
      session, taking the whole stack down — and PID reuse can make its stale killAll
      hit an unrelated new server. Do NOT use it from an agent.

  Canonical DEV facts (see .claude/commands/start-dev-server.md):
    Backend HTTP 3002 | HTTPS 3402 | Vite frontend 5174 (by default; -Port and
    -FrontendPort change them, HTTPS is always -Port + 400)
    PROJECTS_ROOT (projects.json + project folders) = C:\Clarity\Projects (-ProjectsRoot)
    The Vite frontend is started with VITE_SERVER_PORT=<Port> so it auto-connects to
    the dev backend (not the 3001 default).

.PARAMETER Port
  The server's HTTP port. Default 3002. HTTPS is Port + 400. A set of dev
  servers runs on one port on every machine (3008); to join them, see
  POST /api/fleet/join in docs/REST-API.md. Production ports are refused.

.PARAMETER FrontendPort
  The Vite port. Default 5174.

.PARAMETER ProjectsRoot
  Folder containing projects.json. Defaults to C:\Clarity\Projects, an install's own.

.PARAMETER LogDir
  Where to write server/frontend logs. Defaults to <repo>\scripts\.dev-logs.

.PARAMETER Stop
  Stop ONLY the dev-stack processes on -Port, its HTTPS port and -FrontendPort
  (3002/3402/5174 by default). Never touches production (3001/3401/5001/5173).

.EXAMPLE
  pwsh -File scripts/start-dev.ps1
  # then open http://localhost:5174  (already pointed at the 3002 dev backend)

.EXAMPLE
  pwsh -File scripts/start-dev.ps1 -Stop
#>
[CmdletBinding()]
param(
  [int]$Port = 3002,
  [int]$FrontendPort = 5174,
  [string]$ProjectsRoot = 'C:\Clarity\Projects',
  [string]$LogDir,
  [switch]$Stop
)

$ErrorActionPreference = 'Stop'
$repo        = Split-Path -Parent $PSScriptRoot   # repo root = parent of scripts\
$serverDir   = Join-Path $repo 'clarity-server'
$frontendDir = Join-Path $repo 'frontend'
if (-not $LogDir) { $LogDir = Join-Path $PSScriptRoot '.dev-logs' }

# DEV ports: HTTPS is always the HTTP port + 400 (the install default, lib/instances.js).
$SERVER_PORT   = "$Port"
$HTTPS_PORT    = "$($Port + 400)"
$FRONTEND_PORT = "$FrontendPort"
# Never production: this script stops whatever listens on its ports.
$production = @(3001, 3401, 5001, 5173)
foreach ($p in @($SERVER_PORT, $HTTPS_PORT, $FRONTEND_PORT)) {
  if ($production -contains [int]$p) { throw "Port $p is production's; refusing. Pick another -Port / -FrontendPort." }
}

function Stop-DevPort([int]$port) {
  $owners = (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).OwningProcess | Select-Object -Unique
  foreach ($id in $owners) {
    if ($id) {
      try { Stop-Process -Id $id -Force -ErrorAction Stop; Write-Host "  stopped PID $id on :$port" }
      catch { Write-Host "  could not stop PID $id on ${port}: $($_.Exception.Message)" }
    }
  }
}

if ($Stop) {
  Write-Host "Stopping DEV stack (ports $SERVER_PORT/$FRONTEND_PORT only)..." -ForegroundColor Yellow
  foreach ($p in @($SERVER_PORT,$HTTPS_PORT,$FRONTEND_PORT)) { Stop-DevPort([int]$p) }
  return
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

# Clear any stale dev-stack listeners before starting (NEVER touches prod ports).
foreach ($p in @($SERVER_PORT,$HTTPS_PORT,$FRONTEND_PORT)) { Stop-DevPort([int]$p) }
Start-Sleep -Seconds 2

# CORS must allow the dev frontend. Prefer an explicit env override if present.
$cors = $env:CORS_ORIGINS
if (-not $cors) {
  $cors = "http://localhost:$FRONTEND_PORT"
}

Write-Host "Starting Clarity DEV stack from repo: $repo" -ForegroundColor Cyan
Write-Host "  PROJECTS_ROOT = $ProjectsRoot" -ForegroundColor Cyan
Write-Host "  logs -> $LogDir" -ForegroundColor DarkGray

# Each component runs as an independent, hidden, detached cmd process. These mirror
# the processes start-servers.bat dev runs, but survive agent teardown.
#
# CRITICAL — why we generate .cmd helpers and launch them via WMI (not Start-Process):
#   1) JOB-OBJECT DETACHMENT. When an automation/agent runs this from its shell,
#      Start-Process children inherit the shell's Windows Job Object. The moment that
#      shell/turn is torn down (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE), EVERY descendant
#      dies with it — so the dev server gets "killed by the agent" between turns.
#      Win32_Process.Create parents the process to WmiPrvSE, OUTSIDE the agent's job,
#      so it survives. (Observed repeatedly: only the server, spawned in a later short
#      shell, kept dying while the frontend from an earlier shell lingered.)
#   2) NO NESTED-QUOTE / TRAILING-SPACE BUGS. Putting `set "VAR=val"` lines in a .cmd
#      file avoids the trailing-space trap (`set VAR=val && ...` captures the space into
#      the value → PROJECTS_ROOT "C:\Clarity\Projects " → EXIT CODE 11 path-not-found).
$helperServer   = Join-Path $LogDir 'run-server.cmd'
$helperFrontend = Join-Path $LogDir 'run-frontend.cmd'

Set-Content -Encoding ascii -Path $helperServer -Value @(
  '@echo off',
  "cd /d `"$serverDir`"",
  "set `"SERVER_PORT=$SERVER_PORT`"",
  "set `"HTTPS_PORT=$HTTPS_PORT`"",
  # A dev server says so: without a role it counts as prod (src/serverRole.js), and a
  # prod server never runs the sibling guard (lib/siblingGuard.js).
  "set `"CLARITY_ROLE=dev`"",
  "set `"PROJECTS_ROOT=$ProjectsRoot`"",
  "set `"CORS_ORIGINS=$cors`"",
  "node lib\server.js > `"$LogDir\server.log`" 2>&1"
)
Set-Content -Encoding ascii -Path $helperFrontend -Value @(
  '@echo off',
  "cd /d `"$frontendDir`"",
  "set `"VITE_SERVER_PORT=$SERVER_PORT`"",
  # vite.config.js has open: true — without this Vite pops a browser window in
  # front of the user (2026-09-21). Agents test headless: scripts/headless-devtest.mjs
  'set "BROWSER=none"',
  "npm run dev -- --port $FRONTEND_PORT --strictPort > `"$LogDir\frontend.log`" 2>&1"
)

function Start-Detached([string]$cmdFile, [string]$label) {
  Write-Host "  -> $label" -ForegroundColor Cyan
  # ShowWindow = 0 (SW_HIDE): no console window appears on the user's desktop.
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "cmd.exe /c `"$cmdFile`""; ProcessStartupInformation = $startup }
  if ($r.ReturnValue -ne 0) { Write-Warning "  WMI Create failed for $label (rv=$($r.ReturnValue))" }
  else { Write-Host "     pid=$($r.ProcessId) (detached via WMI)" -ForegroundColor DarkGray }
}

Start-Detached $helperServer   "clarity-server :$SERVER_PORT (HTTPS $HTTPS_PORT)"
Start-Sleep -Seconds 3
Start-Detached $helperFrontend "frontend (Vite) :$FRONTEND_PORT"

Write-Host ""
Write-Host "DEV stack launching. Open: http://localhost:$FRONTEND_PORT" -ForegroundColor Green
Write-Host "(production 3001/5001/5173 left untouched)" -ForegroundColor DarkGray
Write-Host "Health: http://127.0.0.1:$SERVER_PORT/health   Stop: scripts\start-dev.ps1 -Stop" -ForegroundColor DarkGray

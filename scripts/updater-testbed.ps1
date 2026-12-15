<#
.SYNOPSIS
    The defined test case for the side-by-side updater: build a throwaway
    install on scratch ports, run a scenario against it, assert the outcome,
    tear it down - and WATCH PRODUCTION THE WHOLE TIME.

.DESCRIPTION
    WHY THIS EXISTS. On 2026-10-18 the production server was killed twice by
    updater testing. Not by a kill command - by a test install whose
    start-servers.bat hardcoded port 3001 and freed that port before starting.
    A preflight check had been run and passed, because at that moment nothing
    was wrong. The damage happened minutes later, in the middle of the test,
    and nothing was watching.

    So this harness is built around three rules the earlier attempt lacked:

    1. A WATCHDOG RUNS FOR THE WHOLE TEST, not a check at each end. It samples
       the production listeners every second; if a PID changes, it writes a
       tripwire file immediately. The test fails on that file existing, whatever
       else happened.

    2. THE ARTIFACT IS VERIFIED BEFORE ANYTHING STARTS. The test install's
       start-servers.bat must honour SERVER_PORT. A fix that exists only in the
       repo protects nothing that runs from a package.

    3. EVERYTHING IS STOPPED BY EXACT IDENTITY. The service name and the paths
       are fixed and scratch-only; teardown never guesses.

    Production is 3001/3401/5001/5173 and is never touched. This harness uses
    3005/3405 and clarity-devtest-root\swaptest beside the checkout.

.PARAMETER Scenario
    bootstrap      - build the old-style starting install from the published package
    update         - old-style install -> a local build, expect success and the
                     one-time migration to the junction layout
    rollback       - stage, then sabotage the staged tree so the new version
                     cannot start, expect the old one to come back and serve
    held           - update and roll back with a process sitting inside the install
    migration-held - the one-time migration with something holding the folder:
                     must abort safely, then succeed once it is released
    installer      - install.ps1 end to end: fresh install, -Update
                     (no service; uses the published package for fresh installs)
    setup          - build the install and leave it running (for manual poking)
    teardown       - stop and remove everything this harness made

.EXAMPLE
    powershell -NoProfile -File scripts\updater-testbed.ps1 -Scenario update
#>

[CmdletBinding()]
param(
    [ValidateSet('bootstrap', 'update', 'rollback', 'held', 'migration-held', 'installer', 'setup', 'teardown')]
    [string]$Scenario = 'update',

    [string]$Root = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'clarity-devtest-root\swaptest'),
    [int]$Port = 3005,
    [int]$HttpsPort = 3405,
    [string]$ServiceName = 'ClarityUpdateTest',
    [string]$FromVersion = '0.7.26-beta',

    # What the locally built package claims to be, so the swap is observable.
    [string]$ToVersion = '0.7.99-test',
    # Further versions for the scenarios that update more than once.
    [string]$ToVersion2 = '0.7.100-test',
    [string]$ToVersion3 = '0.7.101-test',

    # Hand the updater the port instead of letting it observe one. Off by
    # default, so the normal run exercises the observation path.
    [switch]$GivePort
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Install = Join-Path $Root 'ClarityT'
$Tripwire = Join-Path $env:TEMP 'clarity-prod-tripwire.txt'
$WatchdogFlag = Join-Path $env:TEMP 'clarity-watchdog-stop.txt'

function Say { param([string]$m, [string]$level = 'INFO') Write-Host ('{0} [{1}] {2}' -f (Get-Date -Format 'HH:mm:ss'), $level, $m) }
# RUN THE UPDATER AND LIVE THROUGH ITS STDERR.
#
# Under $ErrorActionPreference='Stop', a line a child process writes to stderr
# becomes a TERMINATING error here - so Stop-Service's perfectly ordinary
# "Waiting for service..." warnings aborted this harness mid-run while the
# update it was watching went on to succeed. The run then reported failure and
# skipped its own teardown. Judge the child by its EXIT CODE, as install.ps1
# learned to do.
# Native commands write to stderr on perfectly ordinary runs - npm prints
# deprecation notices there - and under $ErrorActionPreference='Stop' each such
# line is a TERMINATING error. That killed this harness's own bootstrap while
# npm was succeeding. Judge by the exit code, as everything else here does.
function Invoke-Native {
    param([scriptblock]$Command)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $Command 2>&1 | Out-Null; return $LASTEXITCODE } finally { $ErrorActionPreference = $prev }
}

function Invoke-Updater {
    param([string[]]$Arguments)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $script = Join-Path $Install 'scripts/update-swap.ps1'
        & powershell -NoProfile -ExecutionPolicy Bypass -File $script @Arguments 2>&1 |
            ForEach-Object { Say "  $_" }
        return $LASTEXITCODE
    } finally { $ErrorActionPreference = $prev }
}

function Fail { param([string]$m) Say $m 'FAIL'; Stop-Watchdog; exit 1 }

# --- the watchdog -----------------------------------------------------------

$PROD_PORTS = @(3001, 3401, 5001, 5173)

function Get-ProdPids {
    $map = @{}
    foreach ($p in $PROD_PORTS) {
        $c = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        $map["$p"] = if ($c) { [int]$c.OwningProcess } else { 0 }
    }
    return $map
}

function Start-Watchdog {
    Remove-Item $Tripwire, $WatchdogFlag -Force -ErrorAction SilentlyContinue
    $baseline = Get-ProdPids
    Say ("Production baseline: " + (($baseline.Keys | Sort-Object | ForEach-Object { "$_=$($baseline[$_])" }) -join ' '))

    # A separate process, so it keeps sampling while this one blocks on a swap.
    $script = @'
param($baselineJson, $tripwire, $flag)
$base = $baselineJson | ConvertFrom-Json
$ports = 3001, 3401, 5001, 5173
while (-not (Test-Path $flag)) {
    foreach ($p in $ports) {
        $c = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        $now = if ($c) { [int]$c.OwningProcess } else { 0 }
        $was = [int]$base."$p"
        if ($now -ne $was) {
            "PRODUCTION CHANGED at $(Get-Date -Format o): port $p was pid $was, now pid $now" |
                Add-Content -LiteralPath $tripwire
            # Keep watching: a restart shows as two changes and both are evidence.
            $base."$p" = $now
        }
    }
    Start-Sleep -Milliseconds 1000
}
'@
    $file = Join-Path $env:TEMP 'clarity-prod-watchdog.ps1'
    Set-Content -LiteralPath $file -Value $script -Encoding utf8
    $json = ($baseline | ConvertTo-Json -Compress)
    $proc = Start-Process powershell -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $file, $json, $Tripwire, $WatchdogFlag
    ) -PassThru -WindowStyle Hidden
    $script:WatchdogPid = $proc.Id
    Say "Watchdog running (pid $($proc.Id)), sampling production every second"
}

function Stop-Watchdog {
    Set-Content -LiteralPath $WatchdogFlag -Value 'stop' -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
    if ($script:WatchdogPid) {
        Get-Process -Id $script:WatchdogPid -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    }
}

function Assert-ProductionUntouched {
    if (Test-Path $Tripwire) {
        Say 'PRODUCTION WAS TOUCHED DURING THIS TEST:' 'FAIL'
        Get-Content $Tripwire | ForEach-Object { Say "  $_" 'FAIL' }
        return $false
    }
    Say 'Production untouched for the whole run'
    return $true
}

# --- the install ------------------------------------------------------------

function Assert-ArtifactHonoursPort {
    $bat = Join-Path $Install 'start-servers.bat'
    if (-not (Test-Path -LiteralPath $bat)) { Fail "No start-servers.bat in $Install" }
    $text = Get-Content -LiteralPath $bat -Raw
    if ($text -notmatch 'if not defined SERVER_PORT') {
        Fail "THE ARTIFACT does not honour SERVER_PORT - it would start on 3001 and take production's port. Refusing."
    }
    if ($text -match '(?m)^set SERVER_PORT=3001') {
        Fail 'THE ARTIFACT still hardcodes SERVER_PORT=3001 somewhere. Refusing.'
    }
    Say 'Artifact honours SERVER_PORT (checked in the file that will actually run)'
}

# BUILD A TEST INSTALL FROM NOTHING.
#
# The harness must not depend on a leftover install from a previous run, or on
# anything belonging to production. This downloads the published package and
# builds a complete install in the scratch area - the same thing a real machine
# has, on ports nothing else uses.
function Initialize-TestInstall {
    # Back to an old-style install: a real directory, no junction, no version
    # folders - the state every machine is in before its first self-update, so
    # the next update exercises the one-time migration.
    Clear-TestInstallTree
    New-Item -ItemType Directory -Path $Install -Force | Out-Null

    $zip = Join-Path $Root 'clarity-server.zip'
    $url = 'https://electro-jam-instruments.github.io/Clarity/ClarityServer/beta/clarity-server.zip'
    Say "Downloading $url"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 600
    Expand-Archive -LiteralPath $zip -DestinationPath $Install -Force
    Remove-Item $zip -Force

    if (-not (Test-Path (Join-Path $Install 'clarity-server\lib\server.js'))) {
        Fail 'The package did not contain a server - nothing to test'
    }

    foreach ($d in @('.', 'clarity-server', 'frontend')) {
        Say "npm install in $d"
        Push-Location (Join-Path $Install $d)
        try {
            $code = Invoke-Native { & npm install --no-audit --no-fund }
            if ($code -ne 0) { Fail "npm install failed in $d (exit $code)" }
        } finally { Pop-Location }
    }

    Say 'Building the frontend'
    Push-Location (Join-Path $Install 'frontend')
    try {
        $code = Invoke-Native { & npm run build }
        if ($code -ne 0) { Fail "Frontend build failed (exit $code)" }
    } finally { Pop-Location }

    # The WinSW binary, copied rather than downloaded again. Read-only use of
    # the production install: a file copy, nothing started, nothing changed.
    $winsw = 'C:\Clarity\ClarityServer.exe'
    if (Test-Path $winsw) {
        Copy-Item $winsw (Join-Path $Install "$ServiceName.exe") -Force
    } else {
        Say 'No local WinSW binary to copy; run setup-service.bat in the test install first' 'WARN'
    }

    Say "Test install built at $Install"
}

function New-TestInstall {
    if (-not (Test-Path $Install)) { Fail "No test install at $Install. Run -Scenario bootstrap first." }

    # The working tree's launcher and updater, so the test exercises what we are
    # about to ship rather than what shipped last time.
    Copy-Item (Join-Path $RepoRoot 'start-servers.bat') (Join-Path $Install 'start-servers.bat') -Force
    New-Item -ItemType Directory -Path (Join-Path $Install 'scripts') -Force | Out-Null
    Copy-Item (Join-Path $RepoRoot 'scripts\update-swap.ps1') (Join-Path $Install 'scripts\') -Force
    Assert-ArtifactHonoursPort

    # Configured the way an install from before the renames is: ROOT_FOLDER in
    # .env, copilot_args and session_type "cli" in projects.json. The projects
    # folder sits beside the install, where start-servers.bat looks when .env
    # names none, so the old install still finds it. The update must rename all
    # three (Assert-ConfigRenamed).
    $projects = Join-Path $Root 'Projects'
    New-Item -ItemType Directory -Path $projects -Force | Out-Null
    Get-ChildItem -LiteralPath $projects -Filter 'projects.json.before-rename-*' | Remove-Item -Force
    $oldProjects = @(
        '{',
        '  "version": "1.0",',
        '  "projects": [',
        '    { "project_id": "rename-claude", "name": "Rename Claude", "relative_path": null, "session_type": "cli" },',
        '    { "project_id": "rename-grok", "name": "Rename Grok", "relative_path": null, "session_type": "grok", "copilot_args": ["--verbose"] }',
        '  ]',
        '}'
    ) -join "`r`n"
    [IO.File]::WriteAllText((Join-Path $projects 'projects.json'), $oldProjects, (New-Object Text.UTF8Encoding $false))

    # Declare what it is, and pin it one release behind so there is work to do.
    $envFile = Join-Path $Install '.env'
    $lines = @(
        "ROOT_FOLDER=$projects",
        'CLARITY_ROLE=test',
        'CLARITY_LABEL=updater testbed',
        # The install's own service: the only one the updater acts on.
        "CLARITY_SERVICE_NAME=$ServiceName"
    )
    Set-Content -LiteralPath $envFile -Value $lines -Encoding ascii

    $pkgPath = Join-Path $Install 'clarity-server\package.json'
    $pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
    $pkg.version = $FromVersion
    # ASCII, not Set-Content -Encoding utf8: PowerShell 5.1 writes a BOM and
    # Node's JSON.parse rejects it (found the hard way, 2026-10-18).
    [IO.File]::WriteAllText($pkgPath, ($pkg | ConvertTo-Json -Depth 20), (New-Object Text.UTF8Encoding $false))
    Say "Test install ready at $Install (version $FromVersion, role test)"
}

function Register-TestService {
    $xml = @"
<service>
  <id>$ServiceName</id>
  <name>Clarity Updater Testbed</name>
  <description>Throwaway install for updater tests. Ports $Port/$HttpsPort. Safe to delete.</description>
  <executable>$Install\start-servers.bat</executable>
  <arguments>service</arguments>
  <workingdirectory>$Install</workingdirectory>
  <serviceaccount><domain>.\</domain><user>ClarityService</user><allowservicelogon>true</allowservicelogon></serviceaccount>
  <env name="USERPROFILE" value="C:\Users\ClarityService.Server-A" />
  <env name="APPDATA" value="C:\Users\ClarityService.Server-A\AppData\Roaming" />
  <env name="LOCALAPPDATA" value="C:\Users\ClarityService.Server-A\AppData\Local" />
  <env name="PATH" value="C:\Windows\system32;C:\Windows;C:\Program Files\nodejs;C:\Program Files\Git\cmd" />
  <env name="SERVER_PORT" value="$Port" />
  <env name="HTTPS_PORT" value="$HttpsPort" />
  <env name="CLARITY_LABEL" value="updater testbed" />
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>2</keepFiles></log>
  <logpath>$Install\logs</logpath>
  <stoptimeout>15 sec</stoptimeout>
  <startmode>Manual</startmode>
</service>
"@
    Set-Content -LiteralPath (Join-Path $Install "$ServiceName.xml") -Value $xml -Encoding utf8
    New-Item -ItemType Directory -Path (Join-Path $Install 'logs') -Force | Out-Null
    & (Join-Path $Install "$ServiceName.exe") install | Out-Null
    Start-Service $ServiceName
    Say "Service $ServiceName registered and started"
}

function Wait-TestHealth {
    param([string]$ExpectVersion, [int]$TimeoutSeconds = 60)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 2
        try {
            $h = Invoke-RestMethod "http://127.0.0.1:$Port/health" -TimeoutSec 3
            if (-not $ExpectVersion -or $h.version -eq $ExpectVersion) { return $h }
        } catch { }
    }
    return $null
}

# --- junction-safe deletion -------------------------------------------
#
# After its first update the test install is a junction (ClarityT) to a version
# folder (ClarityT-<version>). Older PowerShell builds could delete what a
# junction POINTS AT through Remove-Item -Recurse (Server-A's 5.1.26100 does not),
# so this harness never relies on it: links are removed as links, trees with
# `rmdir /s` (which does not follow junctions inside them either).

function Test-IsJunction {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    return [bool]((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Remove-TreeSafely {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if (Test-IsJunction $Path) { [IO.Directory]::Delete($Path, $false); return }   # the link only
    $null = Invoke-Native { & cmd.exe /c rmdir /s /q $Path }
}

# Every folder that belongs to the test install: the install itself, its version
# folders (ClarityT-<semver>...) and leftovers of the old rename-based layout.
# A sibling merely starting with the same letters is NOT matched.
function Get-TestInstallFolders {
    $leafName = Split-Path $Install -Leaf
    $versioned = '^' + [regex]::Escape($leafName) + '-\d+\.\d+\.\d+'
    Get-ChildItem (Split-Path $Install -Parent) -Directory -Force -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -match $versioned -or $_.Name -like "$leafName.old-*" -or
        $_.Name -like "$leafName.failed-*" -or $_.Name -eq "$leafName.staging"
    }
}

# Back to nothing: the junction (as a link), every version folder, every leftover.
function Clear-TestInstallTree {
    if (Test-Path -LiteralPath $Install) {
        Say "Removing the previous test install$(if (Test-IsJunction $Install) { ' (junction and version folders)' })"
        Remove-TreeSafely $Install
    }
    foreach ($d in @(Get-TestInstallFolders)) { Remove-TreeSafely $d.FullName }
}

function Remove-TestEverything {
    if (Get-Service $ServiceName -ErrorAction SilentlyContinue) {
        Stop-Service $ServiceName -Force -ErrorAction SilentlyContinue
        $exe = Join-Path $Install "$ServiceName.exe"
        if (Test-Path $exe) { & $exe uninstall | Out-Null }
        Say "Service $ServiceName removed"
    }
    # Keep the CURRENT install (so update/rollback can run again without a
    # bootstrap); everything else goes.
    $current = if (Test-IsJunction $Install) { ((Get-Item -LiteralPath $Install -Force).Target | Select-Object -First 1).TrimEnd('\') } else { $Install }
    foreach ($d in @(Get-TestInstallFolders)) {
        if ($d.FullName -ieq $current) { continue }
        Remove-TreeSafely $d.FullName
    }
    Say 'Scratch trees cleaned'
}

# --- scenarios --------------------------------------------------------------

# BUILD A PACKAGE FROM THE WORKING TREE.
#
# Testing against the PUBLISHED package only ever proves what the last release
# does - and the last release is exactly what we are fixing. The release
# workflow's file list is mirrored here so the test installs what we are about
# to ship.
function New-LocalPackage {
    param([string]$Version = $ToVersion)
    $stage = Join-Path $Root 'pkg-stage'
    $zip = Join-Path $Root "clarity-local-$Version.zip"
    Remove-TreeSafely $stage
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Path $stage -Force | Out-Null

    # The same contents as the release package (release.yml's zip list).
    foreach ($d in @('clarity-server', 'frontend', 'shared', 'bin')) {
        $src = Join-Path $RepoRoot $d
        if (-not (Test-Path $src)) { continue }
        # node_modules and dist are rebuilt by the updater; copying them would
        # make this take minutes and prove less.
        # robocopy's exit codes below 8 are successes (1 = files copied), which
        # is why it is run through Invoke-Native and its code ignored unless >= 8.
        $code = Invoke-Native { robocopy $src (Join-Path $stage $d) /E /NFL /NDL /NJH /NJS /NP /XD node_modules dist coverage }
        if ($code -ge 8) { Fail "robocopy failed for $d (exit $code)" }
    }
    foreach ($f in @('install.ps1', 'start-servers.bat', 'setup-service.bat',
                     'package.json', 'package-lock.json', '.env.example', 'LICENSE')) {
        $src = Join-Path $RepoRoot $f
        if (Test-Path $src) { Copy-Item $src (Join-Path $stage $f) -Force }
    }
    $scriptsOut = Join-Path $stage 'scripts'
    New-Item -ItemType Directory -Path $scriptsOut -Force | Out-Null
    Copy-Item (Join-Path $RepoRoot 'scripts/update-swap.ps1') $scriptsOut -Force
    Copy-Item (Join-Path $RepoRoot 'scripts/preflight-ports.ps1') $scriptsOut -Force
    Copy-Item (Join-Path $RepoRoot 'scripts/setup-service.ps1') $scriptsOut -Force
    Copy-Item (Join-Path $RepoRoot 'scripts/server-ports.ps1') $scriptsOut -Force

    # A distinct version so the swap is observable.
    $pkgPath = Join-Path $stage 'clarity-server/package.json'
    $pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
    $pkg.version = $Version
    [IO.File]::WriteAllText($pkgPath, ($pkg | ConvertTo-Json -Depth 20), (New-Object Text.UTF8Encoding $false))

    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
    Remove-TreeSafely $stage
    Say "Built a local package at $zip (version $Version)"
    return $zip
}

# A process sitting inside the install, the way an Explorer window or a terminal
# does. Started hidden; stopped by its exact pid, never by name.
function Start-Holder {
    param([string]$Where = (Join-Path $Install 'clarity-server'))
    $p = Start-Process powershell -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 900' `
        -WorkingDirectory $Where -PassThru -WindowStyle Hidden
    Start-Sleep -Seconds 1
    Say "Holder pid $($p.Id) is sitting inside $Where"
    return $p
}

function Stop-Holder {
    param($Holder)
    if ($Holder -and -not $Holder.HasExited) { Stop-Process -Id $Holder.Id -Force -ErrorAction SilentlyContinue }
}

# One update to $Version from a package built from the working tree.
# Returns the updater's exit code; the caller decides what it should be.
function Invoke-UpdateTo {
    param([string]$Version)
    $pkg = New-LocalPackage -Version $Version
    Push-Location (Split-Path $Install -Parent)
    try {
        # No -Port by default: the updater must find the port itself - declared
        # by the service definition, and checked against the one it observes.
        $updaterArgs = @('-InstallPath', $Install, '-Role', 'test', '-VerifyPort', '39002', '-PackagePath', $pkg)
        if ($GivePort) { $updaterArgs += @('-Port', "$Port") }
        return (Invoke-Updater $updaterArgs)
    } finally { Pop-Location }
}

# Stage $Version, break it AFTER verification, then swap: the restarted service
# fails its health check, which is the rollback path.
function Invoke-SabotagedUpdate {
    param([string]$Version)
    $pkg = New-LocalPackage -Version $Version
    Push-Location (Split-Path $Install -Parent)
    try {
        $code = Invoke-Updater @('-InstallPath', $Install, '-Role', 'test', '-Port', "$Port",
                                 '-StageOnly', '-VerifyPort', '39002', '-PackagePath', $pkg)
        if ($code -ne 0) { Fail "Staging exited $code" }

        # The staged folder is named for its version and may carry a unique
        # suffix, so the updater records where it put it.
        $record = Join-Path (Split-Path $Install -Parent) ((Split-Path $Install -Leaf) + '.update\staged-path.txt')
        if (-not (Test-Path $record)) { Fail 'The updater left no record of where it staged' }
        $staged = ([IO.File]::ReadAllText($record)).Trim()
        if (-not (Test-Path $staged)) { Fail "Staged tree $staged does not exist" }
        Set-Content -LiteralPath (Join-Path $staged 'clarity-server\lib\server.js') -Value 'process.exit(97)' -Encoding ascii

        # Expected to FAIL: a zero exit here would mean no rollback happened.
        $code = Invoke-Updater @('-InstallPath', $Install, '-Role', 'test', '-Port', "$Port", '-SwapOnly')
        if ($code -eq 0) { Fail 'The sabotaged version reported success - rollback never happened' }
    } finally { Pop-Location }
}

function Invoke-UpdateScenario {
    $before = Wait-TestHealth -ExpectVersion $FromVersion
    if (-not $before) { Fail "Test server never came up on $Port" }
    Say "Test server serving $($before.version) on $Port"

    # The starting install is bootstrapped from the PUBLISHED package, whose
    # server may predate roles entirely - so it can only be checked if it
    # reports one. The real check is on the updated server, below.
    if ($before.PSObject.Properties.Name -contains 'role' -and $before.role -and $before.role -ne 'test') {
        Fail "Test server reports role '$($before.role)', not 'test' - the role in .env was ignored"
    }

    $code = Invoke-UpdateTo -Version $ToVersion
    if ($code -ne 0) { Fail "Updater exited $code" }

    $after = Wait-TestHealth -ExpectVersion $ToVersion
    if (-not $after) { Fail "Test server is not serving $ToVersion on $Port after the swap" }
    Say "UPDATED: $($before.version) -> $($after.version)"

    # The first update migrates an old-style install to the junction layout.
    if (-not (Test-IsJunction $Install)) { Fail "$Install is not a junction after the first update - migration did not happen" }
    Say "$Install is now a junction (migrated to versioned folders)"

    # THE ROLE MUST HAVE COME FROM .env: the service definition deliberately
    # does not set CLARITY_ROLE, so only start-servers.bat reading .env can
    # make the updated server say 'test'.
    if ($after.role -ne 'test') {
        Fail "Updated server reports role '$($after.role)', not 'test' - the role in .env was ignored"
    }
    Say "Role 'test' came from .env, as declared"

    Assert-ConfigRenamed
}

# The one-time rename of old configuration names (update-swap.ps1,
# Update-ConfigNames): new names in place, a backup beside each file.
function Assert-ConfigRenamed {
    $envText = [IO.File]::ReadAllText((Join-Path $Install '.env'))
    if ($envText -notmatch '(?m)^PROJECTS_ROOT=' -or $envText -match '(?m)^ROOT_FOLDER=') {
        Fail ".env was not renamed: $envText"
    }
    if (-not (Get-ChildItem -LiteralPath $Install -Filter '.env.before-rename-*')) { Fail 'No backup of the old .env beside it' }

    $projects = Join-Path $Root 'Projects'
    $json = [IO.File]::ReadAllText((Join-Path $projects 'projects.json'))
    if ($json -match '"copilot_args"' -or $json -match '"session_type"\s*:\s*"cli"' -or
        $json -notmatch '"agent_args"' -or $json -notmatch '"session_type"\s*:\s*"claude"') {
        Fail "projects.json was not renamed: $json"
    }
    if (-not (Get-ChildItem -LiteralPath $projects -Filter 'projects.json.before-rename-*')) { Fail 'No backup of the old projects.json beside it' }
    Say 'Old configuration names renamed (.env and projects.json), with a backup beside each'
}

function Invoke-RollbackScenario {
    $before = Wait-TestHealth -ExpectVersion $null
    if (-not $before) { Fail "Test server never came up on $Port" }
    Say "Test server serving $($before.version) on $Port"

    Say 'Staging a new version, then sabotaging it so it cannot start'
    Invoke-SabotagedUpdate -Version $ToVersion

    $after = Wait-TestHealth -ExpectVersion $before.version -TimeoutSeconds 120
    if (-not $after) { Fail "ROLLBACK FAILED: nothing serving $($before.version) on $Port" }
    Say "ROLLED BACK and serving again: $($after.version)"
}

# AN UPDATE MUST SUCCEED WITH SOMETHING SITTING INSIDE THE INSTALL.
#
# With the rename-based swap this was impossible - Windows will not rename a
# directory that any process has open. Behind a junction it must just work,
# and so must the rollback.
function Invoke-HeldScenario {
    $before = Wait-TestHealth -ExpectVersion $FromVersion
    if (-not $before) { Fail "Test server never came up on $Port" }

    Say "Step 1: first update ($FromVersion -> $ToVersion) migrates to the junction layout"
    if ((Invoke-UpdateTo -Version $ToVersion) -ne 0) { Fail 'The migrating update failed' }
    if (-not (Wait-TestHealth -ExpectVersion $ToVersion)) { Fail "Not serving $ToVersion after the first update" }
    if (-not (Test-IsJunction $Install)) { Fail 'Not a junction after the first update' }

    $holder = Start-Holder
    try {
        Say "Step 2: update ($ToVersion -> $ToVersion2) WITH a process sitting inside the install"
        if ((Invoke-UpdateTo -Version $ToVersion2) -ne 0) { Fail 'The update failed while something was inside the install' }
        if (-not (Wait-TestHealth -ExpectVersion $ToVersion2)) { Fail "Not serving $ToVersion2" }
        if ($holder.HasExited) { Fail 'The process inside the install was killed' }
        Say "UPDATED with a holder inside: now $ToVersion2, holder still running"

        Say "Step 3: a failed update with the holder still inside must roll back"
        Invoke-SabotagedUpdate -Version $ToVersion3
        if (-not (Wait-TestHealth -ExpectVersion $ToVersion2 -TimeoutSeconds 120)) {
            Fail "ROLLBACK FAILED with a holder inside: not serving $ToVersion2"
        }
        if ($holder.HasExited) { Fail 'The process inside the install was killed by the rollback' }
        Say "ROLLED BACK with a holder inside: serving $ToVersion2 again, holder still running"
    } finally { Stop-Holder $holder }
}

# THE ONE-TIME MIGRATION, BLOCKED.
#
# The migration is the only rename left, so something inside an old-style
# install can still block it. It must abort safely - old version still
# serving, nothing changed - and succeed once the holder goes away.
function Invoke-MigrationHeldScenario {
    $before = Wait-TestHealth -ExpectVersion $FromVersion
    if (-not $before) { Fail "Test server never came up on $Port" }
    if (Test-IsJunction $Install) { Fail 'This scenario needs an old-style install - run bootstrap first' }

    $holder = Start-Holder
    try {
        Say 'Step 1: update with a process inside an OLD-STYLE install - the migration must abort safely'
        $code = Invoke-UpdateTo -Version $ToVersion
        if ($code -eq 0) { Fail 'The update reported success although the migration should have been blocked' }
        if (-not (Wait-TestHealth -ExpectVersion $FromVersion -TimeoutSeconds 90)) { Fail "Not serving $FromVersion after the blocked migration" }
        if (Test-IsJunction $Install) { Fail 'The install changed although the migration was blocked' }
        if ($holder.HasExited) { Fail 'The process inside the install was killed' }
        Say "Blocked safely: still $FromVersion, still a real directory, holder untouched"
    } finally { Stop-Holder $holder }

    Start-Sleep -Seconds 1
    Say 'Step 2: the holder has gone - the same update must now succeed'
    if ((Invoke-UpdateTo -Version $ToVersion) -ne 0) { Fail 'The update failed even with nothing inside the install' }
    if (-not (Wait-TestHealth -ExpectVersion $ToVersion)) { Fail "Not serving $ToVersion" }
    if (-not (Test-IsJunction $Install)) { Fail 'Not a junction after the migration' }
    Say "Migrated and updated once the holder left: now $ToVersion"
}

# THE INSTALLER, END TO END - no service involved.
#
# A fresh install must land in the junction layout (a versioned folder, the
# install path a junction to it); `install.ps1 -Update` must update it side by
# side through the updater. The fresh install downloads the PUBLISHED package, because that is
# what a new machine runs; the update installs one built from the working tree.
# A fresh install reports failure only on screen (it is usually run through
# `irm | iex`, where exit would close the user's window), so it is judged by
# what it leaves on disk.
$InstallerTarget = Join-Path $Root 'ClarityI'

function Get-LinkTarget {
    param([string]$Path)
    return ((Get-Item -LiteralPath $Path -Force).Target | Select-Object -First 1).TrimEnd('\')
}

function Get-TreeVersion {
    param([string]$Path)
    $pkg = Join-Path $Path 'clarity-server\package.json'
    if (-not (Test-Path -LiteralPath $pkg)) { return '' }
    return (Get-Content -LiteralPath $pkg -Raw | ConvertFrom-Json).version
}

function Clear-InstallerTree {
    Remove-TreeSafely $InstallerTarget
    $versioned = '^' + [regex]::Escape((Split-Path $InstallerTarget -Leaf)) + '-\d+\.\d+\.\d+'
    Get-ChildItem $Root -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match $versioned } | ForEach-Object { Remove-TreeSafely $_.FullName }
}

function Invoke-Installer {
    param([string[]]$Arguments)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $script:InstallerOutput = New-Object System.Collections.Generic.List[string]
    try {
        & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot 'install.ps1') @Arguments 2>&1 |
            ForEach-Object { $script:InstallerOutput.Add("$_"); Say "  $_" }
        return $LASTEXITCODE
    } finally { $ErrorActionPreference = $prev }
}

function Test-InstallerSaid {
    param([string]$Text)
    return [bool]($script:InstallerOutput | Where-Object { $_ -like "*$Text*" })
}

function Invoke-InstallerScenario {
    # The installer installs missing prerequisites; a test must not.
    foreach ($tool in 'node', 'git', 'claude') {
        if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Fail "$tool is missing - install.ps1 would try to install it. Not doing that in a test." }
    }
    $projects = Join-Path $Root 'installer-projects'
    Clear-InstallerTree
    New-Item -ItemType Directory -Path $projects -Force | Out-Null

    try {
        Say 'Step 1: a fresh install (the published package) lands in the junction layout'
        $null = Invoke-Installer @('-Yes', '-NoSetup', '-InstallPath', $InstallerTarget)
        if (-not (Test-IsJunction $InstallerTarget)) { Fail "A fresh install did not make $InstallerTarget a junction" }
        $firstTree = Get-LinkTarget $InstallerTarget
        $firstVersion = Get-TreeVersion $InstallerTarget
        if ((Split-Path $firstTree -Leaf) -ne "ClarityI-$firstVersion") { Fail "ClarityI points at $firstTree, not ClarityI-$firstVersion" }
        Say "Fresh install: ClarityI -> $(Split-Path $firstTree -Leaf)"

        # setup.bat writes .env; -NoSetup skips it, so write what the updater needs.
        [IO.File]::WriteAllText((Join-Path $InstallerTarget '.env'),
            "PROJECTS_ROOT=$projects`r`nCLARITY_ROLE=test`r`n", (New-Object Text.UTF8Encoding $false))

        # A failed update must SAY it failed. install.ps1 once returned the
        # updater's printed lines along with its exit code, and `exit` turned
        # that list into 0 - every failed update reported success.
        Say 'Step 2a: an update that fails must exit non-zero and leave the install alone'
        $code = Invoke-Installer @('-Update', '-InstallPath', $InstallerTarget,
                                   '-UpdaterPath', (Join-Path $RepoRoot 'scripts\update-swap.ps1'),
                                   '-PackagePath', (Join-Path $Root 'no-such-package.zip'))
        if ($code -eq 0) { Fail 'install.ps1 -Update exited 0 although the update failed' }
        if (-not (Test-InstallerSaid 'No package at')) { Fail "The updater's own message never reached the screen" }
        if ((Get-LinkTarget $InstallerTarget) -ine $firstTree) { Fail 'A failed update changed where the install points' }
        Say "Failed update exited $code, said why, and changed nothing"

        Say 'Step 2: install.ps1 -Update updates it side by side (no service, so no port and no restart)'
        $pkg = New-LocalPackage -Version $ToVersion
        $code = Invoke-Installer @('-Update', '-InstallPath', $InstallerTarget,
                                   '-UpdaterPath', (Join-Path $RepoRoot 'scripts\update-swap.ps1'), '-PackagePath', $pkg)
        if ($code -ne 0) { Fail "install.ps1 -Update exited $code" }
        if (-not (Test-InstallerSaid 'Install layout: junction')) { Fail "The updater's progress never reached the screen" }
        $secondTree = Get-LinkTarget $InstallerTarget
        if ((Split-Path $secondTree -Leaf) -ne "ClarityI-$ToVersion") { Fail "After the update ClarityI points at $secondTree, not ClarityI-$ToVersion" }
        if ((Get-TreeVersion $InstallerTarget) -ne $ToVersion) { Fail "ClarityI does not contain $ToVersion after the update" }
        if (-not (Test-Path (Join-Path $InstallerTarget '.env'))) { Fail '.env was not carried into the new version' }
        if ((Get-TreeVersion $firstTree) -ne $firstVersion) { Fail "The previous version $firstVersion is gone - nothing to roll back to" }
        Say "Updated: ClarityI -> ClarityI-$ToVersion, $firstVersion kept beside it"
    } finally {
        Clear-InstallerTree
        Remove-TreeSafely $projects
        # The installer makes a Projects folder beside a fresh install.
        $made = Join-Path $Root 'Projects'
        if ((Test-Path $made) -and -not (Get-ChildItem $made -Force)) { Remove-Item $made -Force }
    }
}

# --- main -------------------------------------------------------------------

Say "Scenario: $Scenario"

if ($Scenario -eq 'teardown') {
    Remove-TestEverything
    exit 0
}

# Refuse before anything starts, and record what production looks like.
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'preflight-ports.ps1') `
    -Check -UsingPorts "$Port,$HttpsPort,39001,39002"
if ($LASTEXITCODE -ne 0) { Fail 'Preflight refused' }

Start-Watchdog
try {
    if ($Scenario -eq 'bootstrap') {
        Initialize-TestInstall
        Stop-Watchdog
        if (-not (Assert-ProductionUntouched)) { exit 1 }
        Say 'PASS: bootstrap'
        exit 0
    }

    if ($Scenario -eq 'installer') {
        # No test install and no service: the installer makes its own.
        Invoke-InstallerScenario
    } else {
        New-TestInstall
        Register-TestService

        switch ($Scenario) {
            'update'   { Invoke-UpdateScenario }
            'rollback' { Invoke-RollbackScenario }
            'held'     { Invoke-HeldScenario }
            'migration-held' { Invoke-MigrationHeldScenario }
            'setup'    { Say "Left running on $Port. Tear down with -Scenario teardown." }
        }
    }
} finally {
    if ($Scenario -notin @('setup', 'installer')) { Remove-TestEverything }
    Stop-Watchdog
}

if (-not (Assert-ProductionUntouched)) { exit 1 }
Say "PASS: $Scenario"
exit 0

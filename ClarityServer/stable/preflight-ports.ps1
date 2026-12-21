<#
.SYNOPSIS
    Refuse to run anything that could touch the PRODUCTION server, and prove
    afterwards that it did not.

.DESCRIPTION
    WHY THIS EXISTS (2026-10-18): an agent stood up a test install to exercise
    the side-by-side updater. The test install was built from the published
    package, whose start-servers.bat hardcoded port 3001 AND killed whatever was
    listening on it before starting. So the test killed the production server.
    The fix to start-servers.bat was real, but it was only in the repo - the
    artifact under test still had the old code.

    The lesson is not "be careful". It is that any test able to reach a
    production port must be fenced by something that checks, and must be
    verified afterwards against facts rather than intent.

    TWO MODES:

      -Check    Before you start anything. Records the PIDs currently listening
                on the production ports to a snapshot file, and fails if you
                asked to use one of those ports.

      -Verify   After your test. Compares the live PIDs against the snapshot and
                FAILS if any production listener changed - which means something
                restarted it, which means your test reached production.

.EXAMPLE
    scripts\preflight-ports.ps1 -Check -UsingPorts 3005,3405
    # ... run the test ...
    scripts\preflight-ports.ps1 -Verify
#>

[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$Verify,

    # Ports the thing you are about to start will bind. Checked against the
    # production list before anything runs.
    #
    # TAKEN AS STRINGS AND PARSED HERE ON PURPOSE. With -File, PowerShell hands
    # "3001,3005" to an [int[]] parameter as ONE string and quietly mangles it,
    # so the guard reported "OK to use: 30013005" for a list containing a
    # production port. A guard that passes when it should refuse is worse than
    # no guard, so this accepts either form and does the splitting itself.
    [string[]]$UsingPorts = @(),

    [string]$SnapshotPath = "$env:TEMP\clarity-prod-ports.json"
)

$ErrorActionPreference = 'Stop'

# The production stack on THIS machine, by convention. Kept as a backstop only:
# a port list is a guess about an install, and acting on a guess is what caused
# the incident this script exists to prevent.
$ProdPorts = @(3001, 3401, 5001, 5173)

# Ports worth asking. Any Clarity server found here is ASKED what it is
# (/health reports role to a caller it trusts) rather than judged by its number, so
# this works on machines whose ports differ from the convention.
$ProbePorts = @(3001, 3002, 3003, 3005, 3401, 3402, 3403, 3405)

# Ask a port what is listening there. Returns $null when nothing answers.
function Get-ServerIdentity {
    param([int]$Port)
    try {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2 -ErrorAction Stop
        if ($h.service -ne 'clarity-server') { return $null }
        # No role field: a server with keys says what it is only to a caller
        # holding one, and one from before 2026-10-18 cannot say at all. Either
        # way it is production - the same careful default the server itself
        # applies to an unlabelled install.
        $role = if ($h.PSObject.Properties.Name -contains 'role' -and $h.role) { "$($h.role)" } else { 'prod (assumed; it did not say)' }
        return [pscustomobject]@{ Port = $Port; Role = $role; Version = $h.version; Label = $h.label }
    } catch { return $null }
}

# Every Clarity server currently reachable that says it is production.
function Get-ProductionServers {
    $found = @()
    foreach ($p in $ProbePorts) {
        $id = Get-ServerIdentity -Port $p
        if ($id -and $id.Role -like 'prod*') { $found += $id }
    }
    return , $found
}

function Get-ListenerMap {
    $map = @{}
    foreach ($p in $ProdPorts) {
        $conn = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        $map["$p"] = if ($conn) { [int]$conn.OwningProcess } else { 0 }
    }
    return $map
}

# "3001,3005" / @('3001','3005') / @(3001,3005) all become @(3001,3005).
function ConvertTo-PortList {
    param([string[]]$Raw)
    $out = @()
    foreach ($item in $Raw) {
        if (-not $item) { continue }
        foreach ($piece in ($item -split '[,; ]+')) {
            if (-not $piece) { continue }
            $n = 0
            if (-not [int]::TryParse($piece.Trim(), [ref]$n)) {
                Write-Host "[PREFLIGHT] REFUSED: '$piece' is not a port number." -ForegroundColor Red
                exit 1
            }
            $out += $n
        }
    }
    return , $out
}

if ($Check) {
    $wanted = ConvertTo-PortList -Raw $UsingPorts
    $clash = @($wanted | Where-Object { $ProdPorts -contains $_ })
    if ($clash.Count -gt 0) {
        Write-Host "[PREFLIGHT] REFUSED: you asked to use production port(s): $($clash -join ', ')" -ForegroundColor Red
        Write-Host "[PREFLIGHT] Production is 3001/3401/5001/5173. Pick others." -ForegroundColor Red
        exit 1
    }

    # OCCUPIED MEANS NO, WHATEVER IT IS.
    #
    # Asking /health only identifies something that answers. Three things do
    # not: a server too old to have the endpoint, one still starting, and
    # anything that is not Clarity at all. Treating silence as "free to use"
    # would put the dangerous case - an unidentifiable listener - in the same
    # bucket as an empty port.
    #
    # So the rule does not depend on identification at all: if something is
    # already listening where the test wants to be, the test does not start.
    # Identification below is for the REPORT, not for the decision.
    foreach ($p in $wanted) {
        $conn = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($conn) {
            $who = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
            $id = Get-ServerIdentity -Port $p
            $desc = if ($id) { "a clarity-server (role: $($id.Role), v$($id.Version))" }
                    elseif ($who) { "$($who.ProcessName) (pid $($who.Id)), which did not identify itself" }
                    else { 'an unidentified process' }
            Write-Host "[PREFLIGHT] REFUSED: port $p is already in use by $desc." -ForegroundColor Red
            Write-Host "[PREFLIGHT] Pick a free port. Do not take one you cannot account for." -ForegroundColor Red
            exit 1
        }
    }

    # ASK, DO NOT ASSUME. A server that says it is production is off limits even
    # if it is on a port this script has never heard of.
    $prod = Get-ProductionServers
    foreach ($srv in $prod) {
        $named = if ($srv.Label) { " ($($srv.Label))" } else { '' }
        Write-Host ("[PREFLIGHT] PRODUCTION server on port {0}{1}: v{2}" -f $srv.Port, $named, $srv.Version)
        if ($wanted -contains $srv.Port) {
            Write-Host "[PREFLIGHT] REFUSED: port $($srv.Port) belongs to a production server." -ForegroundColor Red
            exit 1
        }
    }

    $map = Get-ListenerMap
    $map | ConvertTo-Json | Set-Content -LiteralPath $SnapshotPath -Encoding utf8
    Write-Host "[PREFLIGHT] Production listeners recorded:"
    foreach ($k in ($map.Keys | Sort-Object)) {
        Write-Host ("  port {0}: {1}" -f $k, $(if ($map[$k]) { "pid $($map[$k])" } else { 'nothing listening' }))
    }
    if ($wanted.Count -gt 0) { Write-Host "[PREFLIGHT] OK to use: $($wanted -join ', ')" }
    exit 0
}

if ($Verify) {
    if (-not (Test-Path -LiteralPath $SnapshotPath)) {
        Write-Host "[PREFLIGHT] No snapshot at $SnapshotPath - run -Check BEFORE the test, or this proves nothing." -ForegroundColor Red
        exit 1
    }
    $before = Get-Content -LiteralPath $SnapshotPath -Raw | ConvertFrom-Json
    $after = Get-ListenerMap

    $changed = @()
    foreach ($p in $ProdPorts) {
        $was = [int]$before."$p"
        $now = [int]$after["$p"]
        if ($was -ne $now) { $changed += "port $p was pid $was, is now pid $now" }
    }

    if ($changed.Count -gt 0) {
        Write-Host "[PREFLIGHT] FAILED - production changed during this test:" -ForegroundColor Red
        $changed | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
        Write-Host "[PREFLIGHT] Something restarted a production listener. Stop and report this." -ForegroundColor Red
        exit 1
    }

    Write-Host "[PREFLIGHT] Production untouched (same PIDs on all four ports)."
    exit 0
}

Write-Host "Usage: preflight-ports.ps1 -Check [-UsingPorts 3005,3405]   |   -Verify"
exit 2

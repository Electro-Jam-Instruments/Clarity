<#
.SYNOPSIS
    Update a Clarity install side-by-side: build the new version beside the old
    one, prove it works, then swap in seconds - with a real rollback.

.DESCRIPTION
    THE INSTALL LAYOUT. An install is one ROOT folder (-InstallPath,
    default C:\Clarity):
      <root>\versions\<version>   the code, one folder per version
      <root>\current              junction to the version in use: the only thing that runs
      <root>\update               this script's work folder (download, result, logs)
      <root>\logs                 the server's and the service's logs
      <root>\.env, .env.local, <service>.exe, <service>.xml   this machine's settings
    An install in any other shape (the old "<folder> is a junction to
    <folder>-<version> beside it") is refused with one line, and nothing is
    changed: it is moved to this layout by hand first (the migration runbook).

    THIS SCRIPT NEVER TOUCHES THE LIVE VERSION UNTIL IT HAS A WORKING ONE.

      Phase 1 (minutes, zero downtime - the server keeps serving):
        download -> extract to <root>\versions\<version>
      Phase 2 (verify, still zero downtime):
        start the NEW version on a scratch port, ask /health what version it is,
        stop it. Anything wrong here and the new folder is deleted. Nothing
        changed.
      Phase 3 (the switch, seconds):
        stop the service -> point <root>\current at the new version -> start the
        service -> health-check. A failed health check points current back at
        the old version and starts it again.

    The settings live at the root, so nothing is carried between versions, and
    the service is registered against <root>\<service>.exe, which never moves.

    WHAT IS NOT SOLVED HERE: agent processes die with the server. They are spawned
    as children over inherited stdio pipes, so a new server process cannot re-adopt
    them; a separate supervisor process would fix it. Schedule the swap
    for when nothing is mid-turn.
#>

[CmdletBinding()]
param(
    [string]$InstallPath = "C:\Clarity",
    [ValidateSet('alpha', 'beta', 'stable')]
    [string]$Channel = 'alpha',

    # Explicit version to install. Default: whatever the channel currently offers.
    [string]$Version = '',

    # Stage and verify, then stop. Nothing is swapped. For testing the slow half
    # without risking the live install.
    [switch]$StageOnly,

    # Swap using an already-built staging tree (skips download/build). For testing
    # the fast half, and for retrying a swap whose staging already verified.
    [switch]$SwapOnly,

    # Scratch port for proving the staged build answers /health.
    [int]$VerifyPort = 39001,

    # How many older version folders to keep as rollback material.
    [int]$KeepOld = 1,

    # THE PORT THIS INSTALL OWNS. Everything this script does is scoped to it:
    # health is read only there, and the swap is refused if the new version
    # would come up anywhere else.
    #
    # Omit it and the port is the one the install declares - SERVER_PORT in its
    # service definition, else in its .env, the launcher's own order - or, with
    # neither, the running server's (observed). If none can answer, this REFUSES
    # rather than assuming 3001 - assuming a port is how a test install came
    # back on production's (2026-10-18). If two answer differently, it refuses
    # too (Resolve-Port).
    [int]$Port = 0,

    # A LOCAL package to install instead of downloading the channel's.
    #
    # For testing the version we are about to ship rather than the one already
    # published: without it, a test can only ever prove what last release does.
    # Never set in normal use - a real update takes its package from the
    # channel and nowhere else.
    [string]$PackagePath = '',
    # With -PackagePath: the package's SHA-256. Given, a package that does not
    # match it is refused; not given, the local package is installed as it is.
    [string]$PackageSha256 = '',

    # Check this script's own logic and exit, touching nothing: path matching,
    # role parsing, failed-tree naming, port selection. Run by the server test
    # suite, so `npm run verify` covers the PowerShell too - none of the bugs a
    # code review found here on 2026-10-18 were visible to it before.
    [switch]$SelfTest,

    # With -SelfTest: also run the REAL port probe against these ports and
    # print which one it picks. The test suite stands up a decoy and a real
    # clarity-server on two ports and checks the decoy is not chosen.
    [string]$SelfTestProbePorts = '',

    # WHICH KIND OF INSTALL YOU BELIEVE YOU ARE UPDATING.
    #
    # Must match what the install says it is. Updating production means saying
    # 'prod' out loud: it stops the server, kills every running agent session,
    # and cannot be undone except by rolling back. An install that declares
    # nothing counts as prod, so this is required for every existing install
    # until it says otherwise - deliberately, because the alternative is that
    # the careful path and the dangerous one look identical from the outside.
    [ValidateSet('prod', 'dev', 'test')]
    [string]$Role = '',

    # Accept whatever role the install declares instead of naming it. For
    # install.ps1 -Update: a person running the installer against an install
    # has already said which install they mean, and the installer should not
    # carry its own copy of the role rules (they live here, once).
    [switch]$RoleFromInstall,

    # THE AGENTS CLARITY RUNS (update-agents.ps1, 2026-10-28). Off unless asked,
    # so an update behaves exactly as before without it.
    #   -UpdateAgents   also update the agents that are installed, while Clarity
    #                   is stopped between the old version and the new
    #   -AgentsOnly     the same without changing Clarity's version: stop, update
    #                   the agents, start the same version again
    #   -InstallAgents  agents to add if missing, e.g. "codex-acp,gh"
    [switch]$UpdateAgents,
    [switch]$AgentsOnly,
    [string]$InstallAgents = '',
    # Only these agents are updated or installed (update-agents.ps1 -Only); all when empty.
    [string]$OnlyAgents = '',

    # Which run this is: written into the result, so a caller can tell this
    # run's result from an earlier one's (the server passes the id it answered
    # the request with). Made up here when not given.
    [string]$RunId = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $RunId) { $RunId = [guid]::NewGuid().ToString('N').Substring(0, 12) }

# --- layout: <root>\versions\<version> behind <root>\current ---
#
# WHY A JUNCTION. Windows will not rename a directory that any process has open
# - an Explorer window on it, a terminal sitting in it, an editor, a virus scan.
# Switching versions re-points <root>\current, which never touches the folder it
# pointed at, so nothing holding that folder can block it (measured on Server-A
# 2026-10-18: a junction re-pointed while a process sat inside it; the old
# folder and the process were untouched).
#
# DELETING NEAR JUNCTIONS. Older PowerShell builds had a well-known bug where
# Remove-Item -Recurse on a junction deleted the CONTENTS OF THE TARGET. The
# build on Server-A (5.1.26100) does not - measured 2026-10-18, for a junction and
# for a junction nested inside a folder - but older Windows machines may still
# have it, and the cost of being wrong is the live install. So nothing here
# relies on it either way: a junction is only removed with Remove-Junction
# (the link, nothing it points at; refuses anything that is not a junction),
# and trees only with Remove-TreeSafely (rmdir /s, which never follows one).

function Test-IsJunction {
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $false }
    $item = Get-Item -LiteralPath $Path -Force
    return [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Get-JunctionTarget {
    param([string]$Path)
    $target = (Get-Item -LiteralPath $Path -Force).Target
    if ($target -is [array]) { $target = $target[0] }
    return ("$target").TrimEnd([IO.Path]::DirectorySeparatorChar)
}

function Remove-Junction {
    param([string]$Path)
    if (-not (Test-IsJunction $Path)) {
        throw "$Path is not a junction - refusing to remove it (it may be a real install)"
    }
    # recursive = $false: removes the link itself, never what it points at.
    [IO.Directory]::Delete($Path, $false)
}

# Point a junction at a folder, replacing whatever it pointed at. If creating
# the new link fails, the old one is put back rather than leaving nothing at the
# install path.
function Set-Junction {
    param([string]$Path, [string]$Target)
    $previous = $null
    if (Test-IsJunction $Path) {
        $previous = Get-JunctionTarget $Path
        Remove-Junction $Path
    } elseif (Test-Path -LiteralPath $Path) {
        throw "$Path exists and is not a junction - refusing to replace a real directory"
    }
    try {
        New-Item -ItemType Junction -Path $Path -Target $Target -ErrorAction Stop | Out-Null
    } catch {
        if ($previous) { New-Item -ItemType Junction -Path $Path -Target $previous -ErrorAction SilentlyContinue | Out-Null }
        throw
    }
    $now = Get-JunctionTarget $Path
    if ($now -ne $Target.TrimEnd([IO.Path]::DirectorySeparatorChar)) {
        throw "Junction $Path points at '$now', expected '$Target'"
    }
    # Naming the right folder is not enough - it must READ through (see Repair-Junction).
    Repair-Junction $Path
}

# A JUNCTION THAT NAMES THE RIGHT FOLDER BUT READS EMPTY (Server-B, 2026-10-31).
# The link existed and named the correct version folder, yet reading through it
# returned an empty folder - so an install read through it looked MISSING and
# the updater refused to touch it. The folder itself was whole. It had been
# made by a hand-update the evening before and read fine minutes later; it went
# bad over the machine's sleep and time off the network. No root cause is
# proven. The fix that worked: remove the link and make an identical one.
#
# So after every swap, and at the start of every run, a known file is read
# THROUGH the link; if that fails while the folder it names is healthy, the
# link is rebuilt. The server does the same at start (lib/installLayout.js).
$JunctionProbe = 'clarity-server\package.json'
function Test-JunctionReadable {
    param([string]$Path)
    return (Test-Path -LiteralPath (Join-Path $Path $JunctionProbe))
}
function Repair-Junction {
    param([string]$Path)
    if (-not (Test-IsJunction $Path) -or (Test-JunctionReadable $Path)) { return }
    $target = Get-JunctionTarget $Path
    if (-not (Test-Path -LiteralPath (Join-Path $target $JunctionProbe))) {
        throw "$Path names $target, but neither the link nor the folder has $JunctionProbe - the install itself is incomplete"
    }
    Write-Log "$Path names $target, which is whole, but reads empty through the link - rebuilding the link" 'WARN'
    Remove-Junction $Path
    New-Item -ItemType Junction -Path $Path -Target $target -ErrorAction Stop | Out-Null
    if (-not (Test-JunctionReadable $Path)) {
        throw "Rebuilt $Path -> $target, and it still reads empty through the link"
    }
    Write-Log "Rebuilt $Path -> $target; it reads correctly"
}

# THE INSTALL ROOT. An install is one root folder: <root>\versions\<version>
# holds each version, <root>\current is a junction to the one in use. A path given
# as the root, <root>\current or <root>\versions\<version> gives the root. A path
# in the old layout - a junction itself, or with clarity-server directly in it -
# is refused with the one line the updater, the installer and the app all say;
# so is a folder that cannot be a root (a drive, a versions folder, a projects folder).
#
# KEEP THIS FUNCTION IDENTICAL in install.ps1, scripts/setup-service.ps1 and
# scripts/update-swap.ps1: each runs on its own, so they cannot share a file, and
# tests/scripts/serviceName.test.js fails if the copies differ.
function Resolve-InstallRoot {
    param([string]$Path)
    $given = "$Path".Trim().TrimEnd('\')
    $p = $given
    $parent = [IO.Path]::GetDirectoryName($p)
    if ($parent -and ((Split-Path -Leaf $parent) -ieq 'versions')) { $p = Split-Path -Parent $parent }
    elseif ($parent -and ((Split-Path -Leaf $p) -ieq 'current') -and (Test-Path -LiteralPath (Join-Path $parent 'versions'))) { $p = $parent }
    $item = Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
    if (($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) -or (Test-Path -LiteralPath (Join-Path $p 'clarity-server'))) {
        throw "$given is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed."
    }
    if (-not [IO.Path]::GetDirectoryName($p) -or ((Split-Path -Leaf $p) -ieq 'versions') -or (Test-Path -LiteralPath (Join-Path $p 'projects.json'))) {
        throw "$given cannot be a Clarity install folder. Give a folder of its own, such as C:\Clarity. Nothing was changed."
    }
    return $p
}

# --- paths ------------------------------------------------------------------

# Every path this run uses, from the root. A function so the self-test can
# point a run at a scratch root.
function Set-InstallPaths {
    param([string]$Root)
    $script:InstallPath  = $Root
    $script:CurrentLink  = Join-Path $Root 'current'
    $script:VersionsPath = Join-Path $Root 'versions'
    $script:WorkPath     = Join-Path $Root 'update'
    $script:StagedRecord = Join-Path $script:WorkPath 'staged-path.txt'
    $script:ResultFile   = Join-Path $script:WorkPath 'last-result.json'
    $script:LogFile      = Join-Path $script:WorkPath ("update-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
}

# Not this layout: the one line to say, and nothing may be written (see main).
$LayoutRefusal = ''
try { $InstallRoot = Resolve-InstallRoot $InstallPath } catch { $LayoutRefusal = $_.Exception.Message; $InstallRoot = "$InstallPath".Trim() }
Set-InstallPaths -Root $InstallRoot
# Where the new version is built. Decided once the target version is known
# (see Resolve-StagingPath); a -SwapOnly retry reads it back from the work dir.
$StagingPath = ''
$ChannelBaseUrl = "https://electro-jam-instruments.github.io/Clarity/ClarityServer/$Channel"

# --- output -----------------------------------------------------------------

function Write-Log {
    param([string]$Message, [string]$Level = 'INFO')
    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'HH:mm:ss'), $Level, $Message
    Write-Host $line
    try { Add-Content -LiteralPath $LogFile -Value $line -Encoding utf8 } catch { }
}

# TELL THE RUNNING SERVER WHAT IS HAPPENING, so it can tell every
# connected client: the rail shows "Updating" instead of a server that goes
# quiet and then vanishes. POST /api/update/progress accepts only a direct
# local request. Best effort: an update never waits for, or fails on, this.
function Send-Progress {
    param([string]$Phase, [string]$Message = '', [string]$To = '', [int]$OnPort = $Port)
    if ($OnPort -le 0) { return }
    try {
        $body = @{ phase = $Phase; message = $Message; to = $To } | ConvertTo-Json -Compress
        Invoke-RestMethod -Uri "http://127.0.0.1:$OnPort/api/update/progress" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 3 | Out-Null
    } catch { }
}

function Write-Result {
    param([bool]$Ok, [string]$Phase, [string]$Message, [string]$FromVersion = '', [string]$ToVersion = '', [bool]$RolledBack = $false, $Agents = $null)
    $payload = [ordered]@{
        runId       = $RunId
        ok          = $Ok
        phase       = $Phase
        message     = $Message
        fromVersion = $FromVersion
        toVersion   = $ToVersion
        rolledBack  = $RolledBack
        installPath = $InstallPath
        log         = $LogFile
        finishedAt  = (Get-Date).ToString('o')
    }
    # Each agent: { name, label, state, from, to, ok, error } - so a caller can
    # say what happened to every one. Never a reason to fail the update.
    if ($null -ne $Agents) { $payload.agents = @($Agents) }
    # The service had to be stopped by ending its processes (see Stop-Services).
    if ($script:StopForced) { $payload.stopForced = $true }
    # The result is never lost to something in it that will not serialize:
    # then it is written without the agents, and says so.
    try { $json = $payload | ConvertTo-Json -Compress -Depth 6 }
    catch {
        $payload.Remove('agents')
        $payload.message = "$Message (the agents' results could not be written: $($_.Exception.Message))"
        $json = $payload | ConvertTo-Json -Compress -Depth 6
    }
    # NO BOM. Set-Content -Encoding utf8 on Windows PowerShell 5.1 writes a
    # byte-order mark, and Node's JSON.parse rejects it outright - so the server
    # reading this file back would see nothing but a parse error, and every
    # update would look like it had never run. Found the only way it could be:
    # by running the real thing end to end (2026-10-18).
    try {
        [IO.File]::WriteAllText($ResultFile, $json, (New-Object Text.UTF8Encoding $false))
    } catch {
        Write-Log "Could not write the result to $ResultFile`: $($_.Exception.Message)" 'ERROR'
    }
    # One parseable line, so the caller never has to scrape the log.
    Write-Host "RESULT $json"
}

# Native commands write to stderr on perfectly ordinary runs (npm notices, git
# progress). Under $ErrorActionPreference='Stop' in Windows PowerShell each such
# line becomes a TERMINATING error, which once killed builds that had in fact
# succeeded. Run them with the preference relaxed and judge by the exit code.
function Invoke-Native {
    param([scriptblock]$Command)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $Command 2>&1 } finally { $ErrorActionPreference = $prev }
}

# --- guards -----------------------------------------------------------------

function ConvertTo-Role {
    param([string]$Raw)
    # dotenv strips surrounding quotes, so this must too - otherwise
    # CLARITY_ROLE="test" reads as the unknown value '"test"' and falls back to
    # prod, and the updater disagrees with the server it is updating.
    $v = $Raw.Trim().Trim('"', "'").ToLower()
    if ($v -in @('prod', 'dev', 'test')) { return $v }
    if ($v -in @('production', 'live')) { return 'prod' }
    if ($v -in @('development', 'devel')) { return 'dev' }
    if ($v -in @('testing', 'staging')) { return 'test' }
    return 'prod'
}

# WHAT THIS INSTALL SAYS IT IS, read in the SAME order the running server sees
# it, so the two can never disagree:
#
#   1. the service definition (<env name="CLARITY_ROLE" .../>) - set before
#      start-servers.bat runs, so it wins there too;
#   2. the install's .env - start-servers.bat reads it before applying a mode
#      default, and dotenv would not override an already-set value anyway;
#   3. nothing said: prod, the careful default.
#
# The first version read only .env, while start-servers.bat pre-set the role to
# prod before node started and dotenv (no override) kept it. So an install that
# set CLARITY_ROLE=test in .env reported prod on /health, the client sent prod,
# and this script read test and refused every update (code review, 2026-10-18).
function Get-InstallRole {
    param([string]$Path)

    $xml = Join-Path $Path "$(Get-InstallServiceName $Path).xml"
    if (Test-Path -LiteralPath $xml) {
        $text = Get-Content -LiteralPath $xml -Raw
        if ($text -match 'name\s*=\s*"CLARITY_ROLE"\s+value\s*=\s*"([^"]*)"') {
            return (ConvertTo-Role $Matches[1])
        }
    }

    $envFile = Join-Path $Path '.env'
    if (Test-Path -LiteralPath $envFile) {
        foreach ($line in Get-Content -LiteralPath $envFile) {
            if ($line -match '^\s*CLARITY_ROLE\s*=\s*(.+?)\s*$') {
                return (ConvertTo-Role $Matches[1])
            }
        }
    }
    return 'prod'
}

function Get-InstalledVersion {
    param([string]$Path)
    $pkg = Join-Path $Path 'clarity-server\package.json'
    if (-not (Test-Path -LiteralPath $pkg)) { return '' }
    try { return (Get-Content -LiteralPath $pkg -Raw | ConvertFrom-Json).version } catch { return '' }
}

# The channel's own VERSION file, which is what install.ps1 reads. The top-level
# version.json is not channel-specific, so using it here
# would offer a stable install a beta version.
function Get-ChannelVersion {
    $file = Join-Path $WorkPath 'VERSION'
    Save-Download -Url "$ChannelBaseUrl/VERSION" -Path $file
    return ([IO.File]::ReadAllText($file)).Trim().Trim('"')
}

# --- phase 1: build the new tree beside the old one -------------------------

# The version folder being served: what <root>\current points at.
function Get-CurrentTree {
    return (Get-JunctionTarget $CurrentLink)
}

# The version inside a package, read without unpacking it, so the folder it is
# built in can be named for what it actually contains.
function Get-PackageVersion {
    param([string]$Zip)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        $entry = $archive.Entries | Where-Object { $_.FullName -match '^(?:[^/\\]+[/\\])?clarity-server[/\\]package\.json$' } | Select-Object -First 1
        if (-not $entry) { return '' }
        $reader = New-Object IO.StreamReader($entry.Open())
        try { return (($reader.ReadToEnd() | ConvertFrom-Json).version) } finally { $reader.Close() }
    } finally { $archive.Dispose() }
}

# --- the package's fingerprint ----------------------------------------
#
# A PACKAGE IS INSTALLED ONLY IF IT IS THE ONE THAT WAS PUBLISHED. The release
# publishes clarity-server.zip.sha256 beside the zip (as sha256sum writes it);
# Save-ChannelPackage fetches it first and the zip is checked against it, and
# refused - the zip deleted, nothing else touched - when it does not match or
# there is none. A local package (-PackagePath) is checked against
# -PackageSha256 when one is given.
#
# KEEP Assert-PackageFingerprint AND Save-ChannelPackage IDENTICAL in install.ps1
# and scripts/update-swap.ps1: the installer runs on its own (irm | iex), so they
# cannot share a file, and tests/scripts/update-swap.selftest.test.js fails if
# the two copies differ.
function Assert-PackageFingerprint {
    param([string]$Zip, [string]$Sha256 = '')
    if (-not $Sha256) { return }   # a local package with no -PackageSha256: installed as given
    # -ne ignores case: sha256sum writes lowercase, Get-FileHash uppercase.
    if ((Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash -ne $Sha256.Trim()) {
        Remove-Item -LiteralPath $Zip -Force -ErrorAction SilentlyContinue
        throw 'The download does not match its published fingerprint, so it was not installed.'
    }
}

# The channel's package: its published fingerprint, then the zip, checked
# against it - both saved in -Folder, which is kept (Save-Download). The zip's path.
function Save-ChannelPackage {
    param([string]$ZipUrl, [string]$Folder, [int]$PauseSeconds = 3)
    $sumFile = Join-Path $Folder 'clarity-server.zip.sha256'
    $sha = ''
    try {
        Save-Download -Url "$ZipUrl.sha256" -Path $sumFile -PauseSeconds $PauseSeconds
        $sha = @("$([IO.File]::ReadAllText($sumFile))".Trim() -split '\s+')[0]
    } catch [IO.FileNotFoundException] { }
    if ($sha -notmatch '^[0-9a-fA-F]{64}$') { throw 'No fingerprint was published for this download, so it was not installed.' }
    $zip = Join-Path $Folder 'clarity-server.zip'
    Save-Download -Url $ZipUrl -Path $zip -Sha256 $sha -PauseSeconds $PauseSeconds
    return $zip
}

# --- downloads that survive a dropped connection -------------------------
#
# A laptop over a train's connection (rc19): the 16-minute package download got
# through, then the service wrapper's download dropped once and the service was
# never set up. Every download the installer, the service setup and the updater
# make goes through Save-Download:
#   - it is saved in a known folder that is KEPT: <file>.part while it comes,
#     <file> once it is all there (and matches its SHA-256, when one is given);
#   - a finished file already there that matches its SHA-256 is used as it is,
#     so a retry downloads nothing again;
#   - a dropped connection is tried again (-Tries in all), carrying on from what
#     was saved where the server allows it (HTTP Range), from the start where not;
#   - an answer that it is not there (404, no such file) is final, not tried
#     again: it throws IO.FileNotFoundException;
#   - a file that does not match its SHA-256 is deleted: one pieced together
#     from a resume is fetched again whole, any other is refused.
# Throws when it cannot; what was saved is kept for the next run.
#
# KEEP THIS FUNCTION IDENTICAL in install.ps1, scripts/setup-service.ps1 and
# scripts/update-swap.ps1: each runs on its own, so they cannot share a file,
# and tests/scripts/update-swap.selftest.test.js fails if the copies differ.
function Save-Download {
    param([string]$Url, [string]$Path, [string]$Sha256 = '', [int]$Tries = 4, [int]$PauseSeconds = 3)
    $want = "$Sha256".Trim()
    if ($want -and (Test-Path -LiteralPath $Path)) {
        if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $want) { return }
        Remove-Item -LiteralPath $Path -Force
    }
    $part = "$Path.part"
    New-Item -ItemType Directory -Path (Split-Path -Parent $Path) -Force | Out-Null
    # With no SHA-256 to check it by, a part left by another run is not carried on from.
    if (-not $want) { Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $why = ''
    for ($try = 1; $try -le $Tries; $try++) {
        if ($try -gt 1 -and $PauseSeconds -gt 0) { Start-Sleep -Seconds ($PauseSeconds * ($try - 1)) }
        $have = 0L
        if (Test-Path -LiteralPath $part) { $have = (Get-Item -LiteralPath $part).Length }
        $res = $null; $body = $null; $out = $null; $final = ''; $broke = ''; $resumed = $false
        try {
            $req = [Net.WebRequest]::Create($Url)
            if ($req -is [Net.HttpWebRequest]) {
                $req.UserAgent = 'ClarityInstaller'
                if ($have -gt 0) { $req.AddRange([long]$have) }
            }
            try { $res = $req.GetResponse() }
            catch {
                $code = 0; $missing = $false
                for ($e = $_.Exception; $e; $e = $e.InnerException) {
                    if ($e -is [Net.WebException] -and $e.Response -is [Net.HttpWebResponse]) { $code = [int]$e.Response.StatusCode; $e.Response.Close() }
                    if ($e -is [IO.FileNotFoundException] -or $e -is [IO.DirectoryNotFoundException]) { $missing = $true }
                }
                if ($code -eq 416) { Remove-Item -LiteralPath $part -Force; throw 'the part saved before no longer fits' }
                if ($missing) { $final = "There is no $Url" }
                elseif ($code -ge 400 -and $code -lt 500) { $final = "$Url answered HTTP $code" }
                throw
            }
            $resumed = ($have -gt 0) -and ($res -is [Net.HttpWebResponse]) -and ([int]$res.StatusCode -eq 206)
            if (-not $resumed) { $have = 0L }
            $total = if ($res.ContentLength -ge 0) { $have + $res.ContentLength } else { -1L }
            $mode = if ($resumed) { [IO.FileMode]::Append } else { [IO.FileMode]::Create }
            $out = New-Object IO.FileStream($part, $mode, [IO.FileAccess]::Write)
            $body = $res.GetResponseStream()
            $buf = New-Object byte[] 65536
            while (($n = $body.Read($buf, 0, $buf.Length)) -gt 0) { $out.Write($buf, 0, $n) }
            $out.Close(); $out = $null
            $got = (Get-Item -LiteralPath $part).Length
            if ($total -ge 0 -and $got -ne $total) { $broke = "the connection closed after $got of $total bytes" }
        } catch {
            $broke = $_.Exception.Message
        } finally {
            if ($out) { $out.Close() }
            if ($body) { $body.Close() }
            if ($res) { $res.Close() }
        }
        if ($final) { throw (New-Object IO.FileNotFoundException $final) }
        if ($broke) { $why = $broke; continue }
        if ($want -and (Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $want) {
            Remove-Item -LiteralPath $part -Force
            if ($resumed) { $why = 'what was pieced together did not match its fingerprint'; continue }
            throw 'The download does not match its published fingerprint, so it was not installed.'
        }
        Move-Item -LiteralPath $part -Destination $Path -Force
        return
    }
    throw "The download of $Url did not finish after $Tries tries ($why)."
}

# WHERE THE NEW VERSION IS BUILT: <root>\versions\<version> - the folder
# current will point at once it is proven.
#
# Never the live tree (re-installing the running version builds under a unique
# name instead). An earlier attempt of the same name is removed; if something
# holds it open, a unique name is used rather than failing - a held folder is
# never a reason not to update.
function Resolve-StagingPath {
    param([string]$Version)
    $safe = ($Version -replace '[^\w\.\-]', '_')
    $candidate = Join-Path $VersionsPath $safe

    if ($candidate -ieq (Get-CurrentTree)) {
        $candidate = Join-Path $VersionsPath (New-UniqueVersionName -Version $Version)
        Write-Log "Version $Version is the one running; building beside it at $candidate"
        return $candidate
    }
    if (Test-Path -LiteralPath $candidate) {
        if (Test-IsJunction $candidate) { throw "$candidate is a junction, not a version folder - refusing to build there" }
        try {
            Remove-TreeSafely $candidate
            Write-Log "Removed an earlier attempt at $candidate"
        } catch {
            $candidate = Join-Path $VersionsPath (New-UniqueVersionName -Version $Version)
            Write-Log "An earlier attempt is held open; building at $candidate instead" 'WARN'
        }
    }
    return $candidate
}

# --- the Kokoro voice is asked for -----------------------------------------
#
# addons\kokoro.wanted in an install's folder asks its server for the Kokoro
# add-on: the server fetches it when it next starts and removes the request
# (clarity-server/lib/kokoroAddon.js). The installer leaves it for -WithKokoro,
# the updater for an update from an install that had Kokoro. The download, its
# check and unpacking are the server's alone - one place, not one per script.
#
# KEEP THIS FUNCTION IDENTICAL in install.ps1 and scripts/update-swap.ps1: each
# runs on its own, so they cannot share a file, and
# tests/scripts/update-swap.selftest.test.js fails if the copies differ.
function Request-KokoroVoice {
    param([string]$Folder, [string]$Why)
    $dir = Join-Path $Folder 'addons'
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $dir 'kokoro.wanted'), "Asked for by $Why`r`n")
}

# AN UPDATE KEEPS THE KOKORO VOICE. The add-on lives in the install's versioned
# folder, so the new version's folder starts without it. The old install had
# Kokoro when it has the add-on, a request for it pending, or Kokoro built in
# (every version before the add-on: no clarity-server\kokoro-addon.json); then the new
# folder asks for it. Decided HERE, while the new folder is built: only the
# updater knows the old install, and the new server cannot tell at its first
# start (this run's result is not written yet - seen on a test server, rc20 -> rc21). True when
# it asked.
function Copy-KokoroRequest {
    param([string]$From, [string]$To)
    $had = (Test-Path -LiteralPath (Join-Path $From 'addons\kokoro\manifest.json')) -or
           (Test-Path -LiteralPath (Join-Path $From 'addons\kokoro.wanted')) -or
           -not (Test-Path -LiteralPath (Join-Path $From 'clarity-server\kokoro-addon.json'))
    if ($had) { Request-KokoroVoice -Folder $To -Why 'the update, from an install that had it' }
    return $had
}

function New-StagedTree {
    param([string]$TargetVersion)

    # The package is published to GitHub Pages per channel, not attached to the
    # GitHub release (the release asset is the npm tarball).
    $zipPath = Join-Path $WorkPath 'clarity-server.zip'
    if ($PackagePath) {
        if (-not (Test-Path -LiteralPath $PackagePath)) { throw "No package at $PackagePath" }
        Write-Log "Using the local package $PackagePath (not the channel)"
        Copy-Item -LiteralPath $PackagePath -Destination $zipPath -Force
        Assert-PackageFingerprint -Zip $zipPath -Sha256 $PackageSha256
    } else {
        $zipUrl = "$ChannelBaseUrl/clarity-server.zip"
        Send-Progress -Phase 'downloading' -Message "Downloading $TargetVersion" -To $TargetVersion
        Write-Log "Downloading $zipUrl (kept in $WorkPath until it is all there)"
        $zipPath = Save-ChannelPackage -ZipUrl $zipUrl -Folder $WorkPath
    }

    Write-Log "Extracting to $StagingPath"
    # Not Expand-Archive: it took 25 seconds for this package, this takes 4.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $StagingPath)

    # Some archives wrap everything in a single top-level folder. Flatten it so the
    # staged tree has the same shape as the install.
    $entries = @(Get-ChildItem -LiteralPath $StagingPath -Force)
    if ($entries.Count -eq 1 -and $entries[0].PSIsContainer -and -not (Test-Path -LiteralPath (Join-Path $StagingPath 'clarity-server'))) {
        $inner = $entries[0].FullName
        Write-Log "Flattening wrapper directory $($entries[0].Name)"
        Get-ChildItem -LiteralPath $inner -Force | ForEach-Object {
            Move-Item -LiteralPath $_.FullName -Destination $StagingPath -Force
        }
        Remove-TreeSafely $inner
    }

    if (-not (Test-Path -LiteralPath (Join-Path $StagingPath 'clarity-server\lib\server.js'))) {
        throw "Staged tree has no clarity-server\lib\server.js - the package is not what we expected"
    }

    # The settings (.env, the service's files) stay at the root: nothing to carry.
    # Only the Kokoro voice lives in a version folder (it is matched to it).
    if (Copy-KokoroRequest -From (Get-CurrentTree) -To $StagingPath) {
        Write-Log "  The install had the Kokoro voice: the new version fetches it as it starts"
    }

    # THE PACKAGE IS COMPLETE (0.9.11): it carries the built app (frontend\dist)
    # and the server's own packages (clarity-server\node_modules), so nothing
    # is installed or built here. npm on a work computer can be set to a
    # company's registry, with sign-in details that refuse the download (npm
    # error E401) - so an update that ran npm failed there, and could not be
    # made to work from here.
    foreach ($need in @('frontend\dist\index.html', 'clarity-server\node_modules\dotenv\package.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $StagingPath $need))) { throw "The package is not complete: it has no $need" }
    }
    # Remember where it is: the folder name can carry a unique suffix, and a
    # -SwapOnly retry has no other way to find it. No BOM - see Write-Result.
    [IO.File]::WriteAllText($StagedRecord, $StagingPath, (New-Object Text.UTF8Encoding $false))
    Write-Log "Staged tree is built at $StagingPath"
}

# --- phase 2: prove it runs, before anything is stopped ---------------------

# A STAGED SERVER MUST NOT OUTLIVE ITS RUN (Server-B: a staged server from
# the 03:30 fleet update was still listening on the verify port at noon, so every
# later update died with "exited immediately (code 1)" - EADDRINUSE). The stop
# was `taskkill ... | Out-Null` inside a try/catch: its failure was swallowed and
# nothing checked the process was gone, so it failed silently - on a run that
# otherwise succeeded.
#
# Ends the process and its children, then PROVES it: waits for it to exit, falls
# back to Stop-Process, and says so if it is still there.
function Stop-StagedServerProcess {
    param([int]$ProcessId)
    $null = Invoke-Native { & taskkill.exe /PID $ProcessId /T /F }
    $p = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if ($p) { try { [void]$p.WaitForExit(10000) } catch { } }
    if (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) {
        try { Stop-Process -Id $ProcessId -Force -ErrorAction Stop } catch { Write-Log "  Stop-Process $($ProcessId): $($_.Exception.Message)" 'WARN' }
        Start-Sleep -Milliseconds 800
    }
    return -not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)
}

# The verify port is this updater's own: nothing else uses it. Before staging, a
# staged server left by an earlier run (a run that died before its cleanup, or
# that could not stop it) is ended - but ONLY a node.exe running lib/server.js.
# Anything else on the port is not ours: it is left alone and named, and the
# update says what to do. Never a production or dev port.
$script:ProtectedPorts = @(3001, 3002, 3003, 3401, 3402, 3403, 5001, 5002, 5173, 5174)
function Clear-StaleVerifyPort {
    param([int]$Port)
    if ($script:ProtectedPorts -contains $Port) {
        throw "Port $Port is a Clarity server port, not a verify port. Pass -VerifyPort with an unused port (default 39001)."
    }
    $owners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess } | Sort-Object -Unique)
    foreach ($ownerId in $owners) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId" -ErrorAction SilentlyContinue
        $cmd = if ($proc) { [string]$proc.CommandLine } else { '' }
        if ($proc -and $proc.Name -eq 'node.exe' -and $cmd -match 'lib[\/]server\.js') {
            Write-Log "Port $Port is held by a staged server left from an earlier update (pid $ownerId, started $($proc.CreationDate)): ending it"
            if (-not (Stop-StagedServerProcess -ProcessId $ownerId)) {
                throw "The staged server left on port $Port (pid $ownerId) will not stop. End it (Task Manager > Details > node.exe $ownerId) and update again."
            }
        } else {
            throw "Port $Port, which the staged server needs to prove the new version, is held by pid $ownerId ($cmd). It is not a staged Clarity server, so it is left alone. End it, or pass -VerifyPort with an unused port."
        }
    }
    # Gone, not just asked to go.
    $deadline = (Get-Date).AddSeconds(8)
    while ((Get-Date) -lt $deadline -and @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue).Count -gt 0) { Start-Sleep -Milliseconds 300 }
    if (@(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue).Count -gt 0) {
        throw "Port $Port is still in use after ending the staged server left on it."
    }
}

function Test-StagedTree {
    param([string]$ExpectedVersion)

    Clear-StaleVerifyPort -Port $VerifyPort

    $scratchRoot = Join-Path $WorkPath 'verify-projects'
    if (-not (Test-Path -LiteralPath $scratchRoot)) { New-Item -ItemType Directory -Path $scratchRoot -Force | Out-Null }

    Write-Log "Starting the staged server on port $VerifyPort to prove it works"
    $serverDir = Join-Path $StagingPath 'clarity-server'
    # Start-Process -Environment is PowerShell 7.4+; this has to run on the
    # Windows PowerShell 5.1 that ships with the machine. Set the variables on
    # THIS process so the child inherits them, and put them back afterwards.
    $saved = @{}
    $vars = @{
        SERVER_PORT   = "$VerifyPort"
        HTTPS_PORT    = '0'
        PROJECTS_ROOT = $scratchRoot
        LOG_LEVEL     = 'info'
        # A temporary run: no fleet file or sync, no identity saved, no
        # access written - it must leave nothing behind and share nothing.
        CLARITY_VERIFY_ONLY = '1'
    }
    foreach ($k in $vars.Keys) {
        $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
        [Environment]::SetEnvironmentVariable($k, $vars[$k], 'Process')
    }
    try {
        $proc = Start-Process -FilePath 'node' -ArgumentList 'lib/server.js' -WorkingDirectory $serverDir -PassThru -WindowStyle Hidden
    } finally {
        foreach ($k in $vars.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
    }

    try {
        $deadline = (Get-Date).AddSeconds(60)
        $served = $null
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 500
            if ($proc.HasExited) { throw "The staged server exited immediately (code $($proc.ExitCode))" }
            try {
                $health = Invoke-RestMethod -Uri "http://127.0.0.1:$VerifyPort/health" -TimeoutSec 3
                $served = $health.version
                break
            } catch { }
        }

        if (-not $served) { throw "The staged server never answered /health on port $VerifyPort" }
        if ($served -ne $ExpectedVersion) {
            throw "The staged server reports version $served, expected $ExpectedVersion"
        }
        Write-Log "Staged server answered /health with $served"
    } finally {
        if (-not $proc.HasExited) {
            Write-Log "Stopping the staged server (pid $($proc.Id))"
            if (-not (Stop-StagedServerProcess -ProcessId $proc.Id)) {
                Write-Log "The staged server (pid $($proc.Id)) is STILL RUNNING and holds port $VerifyPort; the next update will end it" 'ERROR'
            }
        }
    }
}

# --- phase 3: the swap ------------------------------------------------------

# The executable from a service's PathName, which is a command line: the exe
# may be quoted (and contain spaces) and may be followed by arguments.
function Get-ExeFromCommandLine {
    param([string]$CommandLine)
    $cl = "$CommandLine".Trim()
    if (-not $cl) { return '' }
    if ($cl.StartsWith('"')) {
        $end = $cl.IndexOf('"', 1)
        if ($end -lt 0) { return $cl.Trim('"') }
        return $cl.Substring(1, $end - 1)
    }
    return ($cl -split ' ')[0]
}

# Is this file INSIDE that install directory?
#
# THE TRAILING SEPARATOR IS THE WHOLE POINT. Without it, C:\Clarity is a
# prefix of C:\ClarityT and C:\Clarity-test, and updating one install
# would stop a sibling install's service and read its port. It was lost once to
# a quoting accident - the line read TrimEnd('') + '' - so it is built from a
# char rather than a literal that can be mangled, and the self-test checks it.
function Test-PathInInstall {
    param([string]$ExePath, [string]$Root)
    if (-not $ExePath -or -not $Root) { return $false }
    $sep = [IO.Path]::DirectorySeparatorChar
    $prefix = $Root.TrimEnd($sep) + $sep
    return $ExePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}

# ALLOWED TO STOP AND START THE SERVICE? (Server-B, 2026-11-03: -Update from a
# PowerShell that was not elevated built 0.8.10, then Windows refused every stop
# and start - "Cannot open ClarityServer service" - after the old server's
# processes had already been ended.) Asked BEFORE anything is downloaded or
# stopped: Windows is asked to open the service with stop and start rights -
# exactly what the swap needs - which changes nothing. Works for an
# administrator and for an account granted those rights (the in-app update).
function Test-CanControlService {
    param([string]$Name)
    if (-not ('ClarityScm' -as [type])) {
        Add-Type -Namespace '' -Name 'ClarityScm' -MemberDefinition @"
[DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern IntPtr OpenSCManager(string machine, string db, uint access);
[DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern IntPtr OpenService(IntPtr scm, string name, uint access);
[DllImport("advapi32.dll", SetLastError = true)]
public static extern bool CloseServiceHandle(IntPtr h);
"@
    }
    $SC_MANAGER_CONNECT = 0x0001
    $SERVICE_START_STOP = 0x0010 -bor 0x0020
    # [NullString]::Value, not $null: PowerShell hands $null to a string
    # parameter as "", which Windows rejects as an invalid machine name.
    $scm = [ClarityScm]::OpenSCManager([NullString]::Value, [NullString]::Value, $SC_MANAGER_CONNECT)
    if ($scm -eq [IntPtr]::Zero) { return $false }
    try {
        $h = [ClarityScm]::OpenService($scm, $Name, $SERVICE_START_STOP)
        if ($h -eq [IntPtr]::Zero) { return $false }
        [void][ClarityScm]::CloseServiceHandle($h)
        return $true
    } finally {
        [void][ClarityScm]::CloseServiceHandle($scm)
    }
}

function Assert-CanControlServices {
    foreach ($svc in (Get-ServicesForInstall)) {   # returned as ,$found: no @() - that wraps it again (0.8.11 standalone: "property Name cannot be found")
        if (-not (Test-CanControlService $svc.Name)) {
            throw "This PowerShell is not allowed to stop and start the service $($svc.Name), so nothing was downloaded or stopped. Open PowerShell as administrator (right-click, Run as administrator) and run the update again."
        }
        Write-Log "Allowed to stop and start service $($svc.Name)"
    }
}

# THIS INSTALL'S SERVICE, and no other (2026-11-21: a production and a dev
# Clarity side by side, each its own service). Found by what it runs: the
# service whose executable is inside this install - whatever it is called. (By
# name alone, a dev install whose service an older build had named ClarityServer
# was updated as if it had none: never stopped, its WinSW files not carried, so
# it could not start again - review H4.) A service that runs from anywhere else
# is never acted on, whatever its name. The name the install records (or its
# role's default) only chooses between two of its own; with two and neither
# named, the update refuses before anything is downloaded, stopped or changed.
# Returned as a list of none or one, whatever its state.
function Get-ServicesForInstall {
    $name = Get-InstallServiceName $InstallPath
    if ($name -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$') { throw "CLARITY_SERVICE_NAME in $InstallPath\.env is not a service name ('$name'). Nothing was changed." }
    $mine = @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object { Test-PathInInstall -ExePath (Get-ExeFromCommandLine $_.PathName) -Root $InstallPath })
    if ($mine.Count -gt 1) {
        $named = @($mine | Where-Object { $_.Name -ceq $name })
        if ($named.Count -ne 1) { throw "More than one Windows service runs from $InstallPath ($((@($mine | ForEach-Object { $_.Name }) -join ', '))), and none is the one its .env names ($name). Nothing was stopped, started or changed. Name the one to keep: CLARITY_SERVICE_NAME=<name> in its .env." }
        $mine = $named
    }
    return , $mine
}

# The name of the service this install runs as: the one found (above), else the
# name it records - for an install with no service yet.
function Get-InstallServiceNameInUse {
    $mine = Get-ServicesForInstall
    if ($mine.Count -gt 0) { return $mine[0].Name }
    return (Get-InstallServiceName $InstallPath)
}

# KEEP Get-DefaultServiceName AND Get-InstallServiceName IDENTICAL in install.ps1,
# scripts/setup-service.ps1 and scripts/update-swap.ps1: each runs on its own, so
# they cannot share a file, and tests/scripts/serviceName.test.js fails if they differ.

# The name a role's install gets when it names none.
function Get-DefaultServiceName {
    param([string]$Role)
    switch ("$Role".Trim().Trim('"', "'").ToLower()) {
        'dev' { return 'ClarityServer-dev' }
        'test' { return 'ClarityServer-test' }
        default { return 'ClarityServer' }
    }
}

# The service an install names as its own: CLARITY_SERVICE_NAME in its .env,
# else its role's default. An install from before the name was recorded is prod's
# ClarityServer, which is the name every such service has.
function Get-InstallServiceName {
    param([string]$Path)
    $named = ''; $role = ''
    $envFile = Join-Path $Path '.env'
    if (Test-Path -LiteralPath $envFile) {
        foreach ($line in Get-Content -LiteralPath $envFile) {
            if ($line -match '^\s*CLARITY_SERVICE_NAME\s*=\s*(.*?)\s*$') { $named = $Matches[1].Trim('"', "'") }
            elseif ($line -match '^\s*CLARITY_ROLE\s*=\s*(.*?)\s*$') { $role = $Matches[1] }
        }
    }
    if ($named) { return $named }
    return (Get-DefaultServiceName -Role $role)
}

# This install's service files, named for its service: <name>.exe (WinSW) and
# <name>.xml (the service definition).
function Get-ServiceFiles {
    $name = Get-InstallServiceNameInUse
    return @("$name.exe", "$name.xml")
}

function Get-RunningClarityServices {
    # ONLY services whose binary lives in THIS install. Matching on the name
    # "clarity" (which is what install.ps1 does) would stop every Clarity service
    # on the machine - including a production one this update has no business
    # touching, and including the one that is running the agent that asked for
    # the update. The install path is the only honest test of "is this mine".
    $names = @()
    foreach ($svc in (Get-ServicesForInstall)) {
        if ($svc.State -eq 'Running') { $names += $svc.Name }
    }
    return , $names
}

# WHEN THE SERVICE WILL NOT STOP (Server-A, 2026-10-28). With Copilot's ACP
# children open, WinSW crashed stopping node's tree ("Process was not started by
# this object", in StopDescendants); Stop-Service failed, the update gave up -
# and Windows' restart-on-failure started the OLD version, so the sessions ended
# anyway, with nothing saying so. Now a failed stop is followed by: Windows'
# restart-on-failure held off, the service's own process tree (the wrapper and
# everything under it) ended, the stop tried once more, and the recovery
# settings put back from the service definition. Only if that fails too does the
# update give up - having started the service again itself, and saying so.
$script:StopForced = $false

function Stop-OneService {
    param([string]$Name)
    try { Stop-Service -Name $Name -Force -ErrorAction Stop } catch { Write-Log "  Stop-Service $($Name): $($_.Exception.Message)" 'WARN' }
    try { (Get-Service -Name $Name).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30)) } catch { }
    return ((Get-Service -Name $Name).Status -eq 'Stopped')
}

# "5 sec", "1 hour", "500 ms" -> milliseconds. Pure, for the self-test.
function ConvertTo-Milliseconds {
    param([string]$Text)
    if ($Text -notmatch '^\s*(\d+)\s*([a-zA-Z]*)') { return $null }
    $n = [int]$Matches[1]
    switch -Regex ($Matches[2].ToLowerInvariant()) {
        '^(ms|msec|millisecond|milliseconds)$' { return $n }
        '^(|s|sec|secs|second|seconds)$' { return $n * 1000 }
        '^(m|min|mins|minute|minutes)$' { return $n * 60000 }
        '^(h|hour|hours)$' { return $n * 3600000 }
        '^(d|day|days)$' { return $n * 86400000 }
        default { return $null }
    }
}

# The recovery settings a service definition asks for, as sc.exe takes them:
# @{ actions = 'restart/5000/restart/10000'; reset = 3600 } - or $null. Pure.
function Get-RecoveryActions {
    param([string]$XmlText)
    if (-not $XmlText) { return $null }
    $doc = New-Object Xml.XmlDocument
    try { $doc.LoadXml($XmlText) } catch { return $null }
    $steps = @()
    foreach ($f in @($doc.SelectNodes('/service/onfailure'))) {
        $kind = switch ($f.GetAttribute('action')) { 'restart' { 'restart' } 'reboot' { 'reboot' } default { '' } }
        $ms = ConvertTo-Milliseconds $f.GetAttribute('delay')
        if ($null -eq $ms) { $ms = 0 }
        $steps += "$kind/$ms"
    }
    if (-not $steps.Count) { return $null }
    $resetNode = $doc.SelectSingleNode('/service/resetfailure')
    $resetMs = if ($resetNode) { ConvertTo-Milliseconds $resetNode.InnerText } else { $null }
    $reset = if ($null -ne $resetMs) { [int]($resetMs / 1000) } else { 86400 }
    return @{ actions = ($steps -join '/'); reset = $reset }
}

# THE RESTART POLICY OF AN INSTALL THAT ALREADY EXISTS (the flood of 2026-11-21:
# a crashing server came back every few seconds, and re-armed the flood each
# time). setup-service.bat writes ClarityServer.xml from the template ONCE, and
# every update carries that file over - so a better policy in the template
# reached no installed machine.
#
# Pure: the text of a generated service definition with its onfailure and
# resetfailure lines replaced by the template's, and EVERY OTHER LINE AS IT WAS
# - the account, the PATH, the settings and any secret among them are not read,
# parsed or rewritten. $null when that cannot be done safely: the template has
# no such lines, the file has none, or the file mentions them anywhere but on
# whole lines of their own (not the shape setup writes). Then nothing is changed.
function Set-RestartPolicyText {
    param([string]$XmlText, [string]$TemplateText)
    $policyLine = '^\s*(<onfailure\b[^<>]*/>|<resetfailure>[^<>]*</resetfailure>)\s*$'
    $wanted = @($TemplateText -split '\r?\n' | Where-Object { $_ -match $policyLine } | ForEach-Object { $_.TrimEnd() })
    if (-not $wanted.Count) { return $null }
    $lines = [regex]::Split($XmlText, '(?<=\n)')
    $mine = @($lines | Where-Object { $_ -match $policyLine })
    $mentions = [regex]::Matches($XmlText, '<onfailure\b|<resetfailure\b').Count
    if (-not $mine.Count -or $mentions -ne $mine.Count) { return $null }
    $eol = if ($XmlText.Contains("`r`n")) { "`r`n" } else { "`n" }
    $out = New-Object Text.StringBuilder
    $placed = $false
    foreach ($line in $lines) {
        if ($line -match $policyLine) {
            if (-not $placed) { foreach ($w in $wanted) { [void]$out.Append($w + $eol) }; $placed = $true }
            continue
        }
        [void]$out.Append($line)
    }
    return $out.ToString()
}

# The same, on the file. Read and written as bytes, one byte one character, so
# nothing outside the policy lines can change - whatever the file's encoding
# and whether or not it starts with a byte-order mark.
function Update-RestartPolicy {
    param([string]$XmlPath, [string]$TemplatePath)
    if (-not (Test-Path -LiteralPath $XmlPath) -or -not (Test-Path -LiteralPath $TemplatePath)) { return }
    $bytes = [IO.File]::ReadAllBytes($XmlPath)
    $latin1 = [Text.Encoding]::GetEncoding(28591)
    $text = $latin1.GetString($bytes)
    $new = Set-RestartPolicyText -XmlText $text -TemplateText ([IO.File]::ReadAllText($TemplatePath))
    if ($null -eq $new) {
        Write-Log "  The restart lines in $(Split-Path -Leaf $XmlPath) are not as setup writes them, so they are left as they are. To change them by hand, see the onfailure and resetfailure lines in bin\ClarityServer.xml.template." 'WARN'
        return
    }
    if ($new -ceq $text) { Write-Log '  The restart policy in the service definition is already this version''s'; return }
    [IO.File]::WriteAllBytes($XmlPath, $latin1.GetBytes($new))
    Write-Log '  The restart policy in the service definition is now this version''s (only its onfailure and resetfailure lines changed)'
}

# --- a service that starts after Windows has settled -------------------------
# DELAYED AUTOMATIC START (Brett, 2026-12-18, issue #62): at boot a service that
# started with Windows ran past its 30-second start limit (event 7009), and once
# was not started at all - Windows' restart-on-failure covers neither. Delayed,
# it starts about two minutes after Windows. Only a service set to start
# automatically is changed: a disabled or manual one stays as it is.
# KEEP THIS FUNCTION IDENTICAL in scripts/setup-service.ps1 and
# scripts/update-swap.ps1 (tests/scripts/update-swap.selftest.test.js).
function Set-DelayedStart {
    param([string]$Name)
    $svc = Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$Name" -ErrorAction SilentlyContinue
    if (-not $svc) { return "No service $Name, so its start was not changed" }
    if ($svc.Start -ne 2) { return "$Name does not start automatically, so its start was left as it is" }
    # No such value on a service that was never delayed, and strict mode throws on a missing one.
    if ($svc.PSObject.Properties['DelayedAutostart'] -and $svc.DelayedAutostart -eq 1) { return "$Name already starts after Windows has settled (delayed automatic start)" }
    $null = & sc.exe config $Name start= delayed-auto 2>&1
    if ($LASTEXITCODE -ne 0) { return "[WARN] $Name was not set to delayed automatic start (sc.exe exit $LASTEXITCODE). In an administrator terminal: sc.exe config $Name start= delayed-auto" }
    return "$Name now starts after Windows has settled (delayed automatic start)"
}

# After the switch, before the start. The server is stopped here, so nothing these
# settings do may keep it stopped: what fails is a warning, and the start goes on.
# (One threw, and left the server stopped and nothing rolled back: issue #139.)
function Set-ServiceSettings {
    param([string[]]$Names)
    $steps = @(
        # The service definition at the root keeps this machine's account, PATH and
        # settings. Only its restart policy is brought up to this version's.
        { Update-RestartPolicy -XmlPath (Join-Path $InstallPath (Get-ServiceXmlName)) -TemplatePath (Join-Path $StagingPath 'bin\ClarityServer.xml.template') }
        # Windows restarts a crashed service by what it was last TOLD, not by the
        # file: tell it the restart policy of the version now in place.
        { foreach ($n in $Names) { Restore-RecoveryRestart $n } }
        { foreach ($n in $Names) { $said = Set-DelayedStart $n; if ($said.StartsWith('[WARN] ')) { Write-Log "  $($said.Substring(7))" 'WARN' } else { Write-Log "  $said" } } }
    )
    foreach ($step in $steps) {
        try { & $step } catch { Write-Log "  A service setting was not changed; the update goes on: $_" 'WARN' }
    }
}

function Suspend-RecoveryRestart {
    param([string]$Name)
    $null = Invoke-Native { & sc.exe failure $Name reset= 0 actions= '""' }
    Write-Log "  Windows' restart-on-failure held off for $Name while it is stopped"
}

function Restore-RecoveryRestart {
    param([string]$Name)
    $xml = Join-Path $InstallPath (Get-ServiceXmlName)
    $r = if (Test-Path -LiteralPath $xml) { Get-RecoveryActions ([IO.File]::ReadAllText($xml)) } else { $null }
    if (-not $r) { Write-Log "  No recovery settings in the service definition to put back for $Name" 'WARN'; return }
    $null = Invoke-Native { & sc.exe failure $Name reset= $r.reset actions= $r.actions }
    if ($LASTEXITCODE -ne 0) {
        Write-Log "  Windows did not take the restart-on-failure settings for $Name (sc.exe exit $LASTEXITCODE). In an administrator terminal: sc.exe failure $Name reset= $($r.reset) actions= $($r.actions)" 'WARN'
        return
    }
    Write-Log "  Restart-on-failure set for $Name ($($r.actions), reset $($r.reset) s)"
}

function Stop-Services {
    param([string[]]$Names)
    foreach ($n in $Names) {
        Write-Log "Stopping service $n"
        if (Stop-OneService $n) { continue }

        Write-Log "Service $n did not stop. Ending its processes and trying once more." 'WARN'
        $script:StopForced = $true
        Suspend-RecoveryRestart $n
        $stopped = $false
        try {
            $svc = Get-CimInstance Win32_Service -Filter "Name='$n'" -ErrorAction SilentlyContinue
            $wrapper = if ($svc -and $svc.ProcessId) { [int]$svc.ProcessId } else { 0 }
            if ($wrapper) {
                $tree = Get-DescendantPids -RootPid $wrapper
                Write-Log "  Ending $n's process tree: $($tree -join ', ')"
                $null = Invoke-Native { & taskkill.exe /PID $wrapper /T /F }
                Start-Sleep -Seconds 3
            }
            $stopped = Stop-OneService $n
        } finally {
            Restore-RecoveryRestart $n
        }
        if (-not $stopped) {
            # Nothing has been switched yet: start it again on the version it had,
            # so the machine is not left without its server.
            Start-Services -Names @($n)
            # Say what is true: whether it is running again, not what was hoped.
            $now = (Get-Service -Name $n -ErrorAction SilentlyContinue).Status
            $after = if ($now -eq 'Running') { 'it is running again on the version it had; reopen its sessions' } else { "it is $(if ($now) { $now } else { 'not found' }) - start it again (Windows may restart it by itself within a minute)" }
            throw "The service $n would not stop, even after its processes were ended, so the update was abandoned and nothing was switched. Its sessions have ended and $after."
        }
        Write-Log "Service $n is stopped (its processes had to be ended; its sessions ended with them)" 'WARN'
    }
}

function Start-Services {
    param([string[]]$Names)
    foreach ($n in $Names) {
        Write-Log "Starting service $n"
        try {
            Start-Service -Name $n
            try { (Get-Service -Name $n).WaitForStatus('Running', [TimeSpan]::FromSeconds(30)) } catch { }
        } catch {
            Write-Log "Could not start $n`: $_" 'ERROR'
        }
    }
}

function Wait-ForHealth {
    param([int]$Port, [string]$ExpectedVersion, [int]$TimeoutSeconds = 90)
    # ONE port. A reply from any other port is somebody else's server, and
    # accepting it once already turned a failed update into a reported success.
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 2
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 3
            if ($health.version -eq $ExpectedVersion) {
                Write-Log "  /health on port $Port reports $ExpectedVersion"
                return $true
            }
            Write-Log "  /health on port $Port says $($health.version), waiting for $ExpectedVersion"
        } catch { }
    }
    return $false
}

# The port this install declares, as its launcher reads it (scripts\server-ports.ps1):
# SERVER_PORT in its service definition, which the service hands the server
# and nothing overrides, else SERVER_PORT in its .env. @{ Port; From }, or $null.
# (Reading only the definition, a production install whose port is in its .env
# - every one setup-service made before 2026-11-21 - declared nothing.)
function Get-DeclaredPort {
    $xml = Join-Path $InstallPath (Get-ServiceXmlName)
    if ((Test-Path -LiteralPath $xml) -and ((Get-Content -LiteralPath $xml -Raw) -match 'name\s*=\s*"SERVER_PORT"\s+value\s*=\s*"(\d+)"')) {
        return @{ Port = [int]$Matches[1]; From = "declared in this install's service definition" }
    }
    $envFile = Join-Path $InstallPath '.env'
    if (Test-Path -LiteralPath $envFile) {
        foreach ($line in Get-Content -LiteralPath $envFile) {
            if ($line -match '^\s*SERVER_PORT\s*=\s*(.*?)\s*$') {
                $v = $Matches[1].Trim('"', "'")
                if ($v -match '^\d{1,5}$') { return @{ Port = [int]$v; From = "SERVER_PORT in this install's .env" } }
                throw "SERVER_PORT in $envFile is not a port ('$v'). Nothing was changed."
            }
        }
    }
    return $null
}

# Every process descended from one, by pid.
function Get-DescendantPids {
    param([int]$RootPid)
    $all = Get-CimInstance Win32_Process
    $out = @($RootPid)
    $frontier = @($RootPid)
    while ($frontier.Count -gt 0) {
        $next = @()
        foreach ($proc in $all) {
            if ($frontier -contains [int]$proc.ParentProcessId -and $out -notcontains [int]$proc.ProcessId) {
                $out += [int]$proc.ProcessId
                $next += [int]$proc.ProcessId
            }
        }
        $frontier = $next
    }
    return , $out
}

# Does a Clarity server answer on this port?
function Test-IsClarityPort {
    param([int]$Port)
    try {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 3 -ErrorAction Stop
        return ($h.service -eq 'clarity-server')
    } catch { return $false }
}

# WHICH OF THESE PORTS IS THE SERVER? Ask each one; do not pick the lowest.
#
# Agent sessions are children of the server, so an agent running a dev server
# on 3000 is in the same process tree - and "lowest port" would choose it, poll
# it for 90 seconds, and roll back a perfectly good update (code review,
# 2026-10-18). The port that answers /health as clarity-server is the server;
# nothing else is. HTTPS ports do not answer plain http and drop out on their
# own. The probe is a parameter so the self-test can check the choice without
# a network.
function Select-ClarityPort {
    param([int[]]$Candidates, [scriptblock]$Probe = { param($p) Test-IsClarityPort -Port $p })
    foreach ($candidate in @($Candidates | Sort-Object -Unique)) {
        if (& $Probe $candidate) { return $candidate }
    }
    return $null
}

# The port this install's running server answers on, or $null. -Expect, the
# port already known, is the answer when this install's tree listens there: an
# agent's own clarity-server, a child of this one, may answer on a lower port.
# Seeing nothing proves nothing: in a scheduled task, as the service account,
# it saw nothing while production answered on 3001 (2026-12-06).
function Get-ObservedPort {
    param([int]$Expect = 0)
    foreach ($svc in (Get-ServicesForInstall)) {
        if (-not $svc.ProcessId) { continue }
        $pids = Get-DescendantPids -RootPid ([int]$svc.ProcessId)
        $listening = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
            Where-Object { $pids -contains [int]$_.OwningProcess } |
            ForEach-Object { [int]$_.LocalPort } | Sort-Object -Unique)
        if ($Expect -and ($listening -contains $Expect)) { return $Expect }
        $chosen = Select-ClarityPort -Candidates $listening
        if ($chosen) { return $chosen }
        if ($listening.Count -gt 0) {
            Write-Log ("This install's processes listen on " + ($listening -join ', ') +
                       " but none answered as clarity-server") 'WARN'
        }
    }
    return $null
}

# THE ONE PORT THIS RUN IS ABOUT.
#
# Given on the command line, else declared by the install (Get-DeclaredPort),
# else observed - and nothing beats nothing: if none can say, this refuses. The
# old version answered with a LIST and fell back to 3001, so a health check
# could be satisfied by a reply from someone else's server - which is exactly
# what happened.
#
# Every source that answers must agree, or this refuses. Health is read on this
# port and nowhere else, and a port that disagrees with the install - -Port 3001
# typed for a dev install on 3008 - would check production's server and could
# take its reply for this one's. Nothing has been stopped yet when this runs,
# so a refusal leaves everything as it was.
function Resolve-Port {
    $sources = @()
    if ($Port -gt 0) { $sources += @{ Port = $Port; From = 'given on the command line' } }
    $declared = Get-DeclaredPort
    if ($declared) { $sources += $declared }
    $observed = Get-ObservedPort -Expect $(if ($sources.Count) { $sources[0].Port } else { 0 })
    if ($observed) { $sources += @{ Port = $observed; From = "observed: this install's server answers there" } }

    if ($sources.Count -eq 0) {
        throw ("Cannot tell which port this install owns - it is not given, SERVER_PORT is in neither " +
               "its service definition nor its .env, and no server of this install was seen answering. " +
               "Pass -Port <n> explicitly. Refusing to guess.")
    }
    $chosen = $sources[0]
    $other = @($sources | Where-Object { $_.Port -ne $chosen.Port })
    if ($other.Count -gt 0) {
        throw ("The port this install owns is not clear: " + (($sources | ForEach-Object { "$($_.Port) ($($_.From))" }) -join ', ') +
               ". Nothing was stopped or changed. Make them agree (or pass the right -Port) and update again.")
    }
    Write-Log ("Port $($chosen.Port) (" + (($sources | ForEach-Object { $_.From }) -join '; ') + ")")
    return $chosen.Port
}

function Assert-StagingUsable {
    # The staging tree is normally built and proved by this same run, but
    # -SwapOnly exists to retry a swap, and a retry must not be the one path
    # that skips every check.
    if (-not (Test-Path -LiteralPath (Join-Path $StagingPath 'clarity-server/lib/server.js'))) {
        throw "Staging at $StagingPath has no clarity-server/lib/server.js - refusing to swap it in"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $InstallPath '.env'))) {
        throw "$InstallPath has no .env - refusing to switch to a version that cannot be configured"
    }
}

function Assert-StagedHonoursPort {
    param([int]$OwnedPort)

    # An install on the default port can only come back on the default port, so
    # there is nothing it could take from anyone.
    if ($OwnedPort -eq 3001) { return }
    $configured = $OwnedPort

    $bat = Join-Path $StagingPath 'start-servers.bat'
    if (-not (Test-Path -LiteralPath $bat)) {
        throw "Staging has no start-servers.bat - refusing to swap"
    }
    $batText = Get-Content -LiteralPath $bat -Raw
    if ($batText -notmatch 'if not defined SERVER_PORT') {
        throw ("This install is configured for port $configured, but the new version's " +
               "start-servers.bat ignores SERVER_PORT and would start on 3001 - taking a " +
               "port that belongs to another server. Refusing to swap.")
    }
}

# A folder name that cannot collide with an earlier one: version, then a
# timestamp and a random fragment. Used when the natural name (<version>) is
# already taken - by the running version, or by an earlier attempt that
# something is still holding open.
function New-UniqueVersionName {
    param([string]$Version)
    $safe = ($Version -replace '[^\w\.\-]', '_')
    $stamp = Get-Date -Format 'yyyyMMddHHmmss'
    $rand = [guid]::NewGuid().ToString('N').Substring(0, 6)
    return "{0}-{1}-{2}" -f $safe, $stamp, $rand
}

# Delete a real directory tree WITHOUT following junctions inside it.
#
# On older PowerShell builds Remove-Item -Recurse could FOLLOW a junction it met
# and delete whatever it pointed at (not on Server-A's 5.1.26100 - see the note at
# the top - but the cost of finding out on another machine is too high); npm
# can leave junctions inside node_modules. `rmdir /s` removes a nested junction
# as a link and goes no further, on every Windows. A junction at the root is
# refused outright - use Remove-Junction.
function Remove-TreeSafely {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if (Test-IsJunction $Path) { throw "$Path is a junction - refusing to delete through it" }
    $null = Invoke-Native { & cmd.exe /c rmdir /s /q $Path }
    if (Test-Path -LiteralPath $Path) { throw "Could not remove $Path (something is holding it open)" }
}

# --- the agents --------------------------------------------------------------
#
# Fetched while Clarity still runs; updated while it is stopped - after the
# service stops and before the new version starts, when no agent program is in
# use and no session can start. Sessions then resume on the new versions. An
# agent that fails is reported in the result and never blocks or rolls back the
# Clarity update.
$AgentsScript = Join-Path $PSScriptRoot 'update-agents.ps1'
$script:AgentResults = $null

# The first service registered against this install, or $null. (Get-ServicesForInstall
# returns its list as ONE object, so it is indexed, never piped: piping an empty
# one runs the next step once on the empty list.)
function Get-FirstServiceForInstall {
    $all = Get-ServicesForInstall
    if ($all.Count -gt 0) { return $all[0] }
    return $null
}

# The service definition this install's service runs from: <name>.xml.
function Get-ServiceXmlName {
    return (Get-ServiceFiles)[1]
}

function Get-AgentStepArgs {
    param([string]$Mode, [string]$Script, [string]$Work, [string]$EnvFile, [string]$Install = '', [string]$Xml = '', [string]$Service = '', [string]$Only = '')
    $a = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $Script, '-Mode', $Mode, '-WorkPath', $Work, '-EnvFile', $EnvFile)
    if ($Install) { $a += @('-Install', $Install) }
    if ($Only) { $a += @('-Only', $Only) }
    if ($Xml) { $a += @('-ServiceXml', $Xml) }
    if ($Service) { $a += @('-ServiceName', $Service) }
    return , $a
}

function Invoke-AgentStep {
    param([ValidateSet('prefetch', 'apply')][string]$Mode, [string]$ServiceXml = '', [int]$OnPort = 0)
    try {
        if (-not (Test-Path -LiteralPath $AgentsScript)) {
            Write-Log "update-agents.ps1 is not beside this updater - the agents are not updated" 'WARN'
            if ($Mode -eq 'apply') { $script:AgentResults = @([ordered]@{ name = 'agents'; label = 'Agents'; state = 'failed'; ok = $false; error = 'update-agents.ps1 was not found beside the updater' }) }
            return
        }
        $first = Get-FirstServiceForInstall
        $svc = if ($first) { $first.Name } else { '' }
        $argv = Get-AgentStepArgs -Mode $Mode -Script $AgentsScript -Work (Join-Path $WorkPath 'agents') -EnvFile (Join-Path $InstallPath '.env') -Install $InstallAgents -Xml $ServiceXml -Service $svc -Only $OnlyAgents
        # What the running server launches (it wrote this at start, lib/agents/inUse.js).
        $p = if ($OnPort) { $OnPort } else { $Port }
        if ($p) { $argv += @('-InUseFile', (Join-Path $env:USERPROFILE ".clarity-server\agents-in-use-$p.json")) }
        Write-Log "Agents: $Mode"
        foreach ($line in @(Invoke-Native { & powershell.exe @argv })) {
            $t = "$line"
            if ($t.StartsWith('AGENTS ')) {
                if ($Mode -eq 'apply') { $script:AgentResults = @((ConvertFrom-Json -InputObject $t.Substring(7)) | ForEach-Object { $_ }) }
            } elseif ($t) { Write-Log "  $t" }
        }
    } catch {
        Write-Log "The agents step failed: $_" 'WARN'
        if ($Mode -eq 'apply') { $script:AgentResults = @([ordered]@{ name = 'agents'; label = 'Agents'; state = 'failed'; ok = $false; error = "$_" }) }
    }
}

# --- an install with no service ----------------------------------------
#
# The installer's default install has no Windows service: install.ps1 starts the
# server once, hidden, as cmd.exe /d /c node "<root>\current\clarity-server\lib\server.js"
# > <root>\logs\first-run.log. An update stops that server and starts the new
# version the same way - but only a server proven this install's own by
# scripts\server-ports.ps1, the rules start-servers.bat stops by. This updater is
# published and run on its own, so the rules are read from the version folder
# being started (-Rules); dot-sourced inside each function, they stay there.

# This install's own server listening on the port: its process ids, the node
# first, then its own cmd wrapper. $null - and why, logged - when there is
# none, or the port is held by anything that is not this install's.
function Get-PlainServer {
    param([int]$OnPort, [string]$Rules)
    if (-not (Test-Path -LiteralPath $Rules)) {
        Write-Log "No service, and $Rules is missing, so this install's own server cannot be told from another: nothing is stopped or started" 'WARN'
        return $null
    }
    . $Rules
    $ids = @()
    foreach ($id in (Get-PortListener -Port $OnPort)) {
        $p = Get-ProcessById -Id $id
        if (-not (Test-OwnServerProcess -Process $p -Install $CurrentLink)) {
            $what = if ($p) { "$($p.Name) (process $id): $(if ($p.CommandLine) { $p.CommandLine } else { $p.ExecutablePath })" } else { "process $id" }
            Write-Log "Port $OnPort is in use by $what - not this install's server, so it is left running and nothing is started" 'WARN'
            return $null
        }
        $ids += [int]$id
        $parent = if ($p.ParentProcessId) { Get-ProcessById -Id ([int]$p.ParentProcessId) } else { $null }
        if (Test-OwnServerProcess -Process $parent -Install $CurrentLink) { $ids += [int]$parent.ProcessId }
    }
    if (-not $ids.Count) {
        Write-Log "No service, and nothing listens on port $($OnPort): there is no server of this install's to restart"
        return $null
    }
    Write-Log "This install's server runs without a service on port $OnPort (process $($ids -join ', '))"
    return , $ids
}

# Stops them by id, each proved this install's own again at that moment (a
# wrapper that ended with its server may have handed its id on), then waits for
# the port to be free.
function Stop-PlainServer {
    param([int[]]$Ids, [int]$OnPort, [string]$Rules)
    . $Rules
    foreach ($id in $Ids) {
        if (-not (Test-OwnServerProcess -Process (Get-ProcessById -Id $id) -Install $CurrentLink)) { continue }
        Write-Log "Stopping this install's server (process $id)"
        Stop-ListenerProcess -Id $id
    }
    $deadline = (Get-Date).AddSeconds(15)
    while (@(Get-PortListener -Port $OnPort).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
    if (@(Get-PortListener -Port $OnPort).Count -gt 0) { Write-Log "Port $OnPort is still in use 15 seconds after this install's server was stopped" 'WARN' }
}

# Starts the version current points at, the installer's way, hidden - and
# through WMI, so it is not this updater's child and outlives it.
function Start-PlainServer {
    $server = Join-Path $CurrentLink 'clarity-server'
    $logs = Join-Path $InstallPath 'logs'
    New-Item -ItemType Directory -Path $logs -Force | Out-Null
    $line = "cmd.exe /d /c node `"$server\lib\server.js`" > `"$(Join-Path $logs 'first-run.log')`" 2>&1"
    Write-Log "Starting this install's server: $line"
    $hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line; CurrentDirectory = $server; ProcessStartupInformation = $hidden }
    if ($r.ReturnValue -ne 0) { Write-Log "Windows did not start this install's server (Win32_Process Create returned $($r.ReturnValue))" 'ERROR' }
    else { Write-Log "  Started (process $($r.ProcessId))" }
}

# Agents only (-AgentsOnly, or -UpdateAgents when Clarity is already current):
# stop, update the agents, start the same version, check it answers.
function Invoke-AgentsOnly {
    param([string]$Version)
    if ((Get-ServicesForInstall).Count -gt 0 -or $Port -gt 0 -or (Get-DeclaredPort)) { $port = Resolve-Port } else { $port = 0 }
    $services = Get-RunningClarityServices
    $portRules = Join-Path $CurrentLink 'scripts\server-ports.ps1'
    $plain = $null
    if ($services.Count -eq 0 -and $port -gt 0) { $plain = Get-PlainServer -OnPort $port -Rules $portRules }
    Invoke-AgentStep -Mode prefetch -ServiceXml (Join-Path $InstallPath (Get-ServiceXmlName)) -OnPort $port
    Send-Progress -Phase 'agents' -Message 'Restarting to update the agents' -To $Version -OnPort $port
    Stop-Services -Names $services
    if ($plain) { Stop-PlainServer -Ids $plain -OnPort $port -Rules $portRules }
    try {
        Invoke-AgentStep -Mode apply -ServiceXml (Join-Path $InstallPath (Get-ServiceXmlName)) -OnPort $port
    } finally {
        Start-Services -Names $services
        if ($plain) { Start-PlainServer }
    }
    if ($services.Count -eq 0 -and -not $plain) { return $true }
    return (Wait-ForHealth -Port $port -ExpectedVersion $Version)
}

function Invoke-Swap {
    param([string]$FromVersion, [string]$ToVersion)

    # THE port this install owns - and the only one its health may be read
    # from. Accepting "any port that answers with the right version" is how
    # production's reply was once mistaken for proof that this install updated.
    #
    # With no service registered against this install, no port given and none
    # in its .env, the swap needs no port: nothing is restarted or
    # health-checked, and the new version is picked up the next time it is
    # started. With a port given (the server passes its own) or declared in its
    # .env (the installer writes it), this install's own server on it - the installer's
    # default, started without a service - is stopped and started again on the
    # new version, and health-checked there (Get-PlainServer).
    if ((Get-ServicesForInstall).Count -gt 0 -or $Port -gt 0 -or (Get-DeclaredPort)) {
        $port = Resolve-Port
        # Checked HERE, while the server is still up and observable.
        Assert-StagedHonoursPort -OwnedPort $port
        Write-Log "Health will be checked on port $port, and nowhere else"
    } else {
        $port = 0
        Write-Log "No service is registered against this install, so no port is involved"
    }
    $services = Get-RunningClarityServices
    Write-Log ("Services running: {0}" -f $(if ($services.Count) { $services -join ', ' } else { 'none' }))
    $portRules = Join-Path $StagingPath 'scripts\server-ports.ps1'
    $plain = $null
    if ($services.Count -eq 0 -and $port -gt 0) { $plain = Get-PlainServer -OnPort $port -Rules $portRules }
    if ($services.Count -eq 0 -and -not $plain) {
        Write-Log "No Clarity service is running. The swap will happen, but nothing will be restarted automatically." 'WARN'
    }

    # The last thing the running server can pass on: it is about to go.
    Send-Progress -Phase 'switching' -Message "Restarting to switch to $ToVersion" -To $ToVersion -OnPort $port
    Stop-Services -Names $services
    if ($plain) { Stop-PlainServer -Ids $plain -OnPort $port -Rules $portRules }

    # The agents, while nothing is running (the service definition gets their
    # folders on its PATH).
    if ($UpdateAgents) { Invoke-AgentStep -Mode apply -ServiceXml (Join-Path $InstallPath (Get-ServiceXmlName)) -OnPort $port }

    # Point current at the new version.
    $currentTree = Get-CurrentTree
    try {
        Write-Log "Pointing $CurrentLink at $(Split-Path -Leaf $StagingPath)"
        Set-Junction -Path $CurrentLink -Target $StagingPath
    } catch {
        Write-Log "Could not point current at the new version: $_" 'ERROR'
        Set-Junction -Path $CurrentLink -Target $currentTree
        Start-Services -Names $services
        if ($plain) { Start-PlainServer }
        throw "Swap reversed - the old version is back in place"
    }

    # start-clarity.bat and stop-clarity.bat at the top (issue #57): an install
    # from before them gets them now. Never a reason to undo the update.
    try { & (Join-Path $StagingPath 'scripts\root-commands.ps1') -Root $InstallPath; Write-Log "start-clarity.bat and stop-clarity.bat are in $InstallPath" }
    catch { Write-Log "start-clarity.bat and stop-clarity.bat were not written: $_" 'WARN' }

    Set-ServiceSettings -Names $services

    Start-Services -Names $services
    if ($plain) { Start-PlainServer }

    if ($services.Count -eq 0 -and -not $plain) {
        Write-Log "Swapped. No service to start, so nothing was health-checked. If this install is running by hand, restart it to pick up $ToVersion."
        return $false
    }

    if (Wait-ForHealth -Port $port -ExpectedVersion $ToVersion) {
        Write-Log "New version $ToVersion is serving from $(Split-Path -Leaf $StagingPath)"
        return $false   # not rolled back
    }

    # ROLLBACK - point the junction back at the old version. Nothing can block
    # this: it never touches either folder, which is the whole point of the
    # layout. (The rename-based rollback could be blocked, and once was.)
    Write-Log "The new version did not come up healthy - rolling back" 'ERROR'
    Stop-Services -Names $services
    if ($plain) {
        $new = Get-PlainServer -OnPort $port -Rules $portRules
        if ($new) { Stop-PlainServer -Ids $new -OnPort $port -Rules $portRules }
    }
    try {
        Set-Junction -Path $CurrentLink -Target $currentTree
    } catch {
        Write-Log "Could not point back at $currentTree ($_)." 'ERROR'
        Write-Log "The old version is intact there: point $CurrentLink at it and start the service." 'ERROR'
        Start-Services -Names $services
        if ($plain) { Start-PlainServer }
        return $true
    }
    Start-Services -Names $services
    if ($plain) { Start-PlainServer }
    if (Wait-ForHealth -Port $port -ExpectedVersion $FromVersion) {
        Write-Log "Rolled back to $FromVersion and it is serving again"
    } else {
        Write-Log "ROLLED BACK but $FromVersion is not answering either - this machine needs a human" 'ERROR'
    }
    Write-Log "The failed version is left at $StagingPath for inspection; a later update cleans it up"
    return $true
}

# WHICH VERSION FOLDERS MAY BE DELETED. Pure, so the self-test can check it.
#
# Given the folders in <root>\versions - and only those, so nothing outside this
# install can ever be a candidate. The current version is never a candidate,
# and the newest $Keep others are kept as rollback material.
function Select-VersionFoldersToRemove {
    param([object[]]$Folders, [string]$Current, [int]$Keep)
    $candidates = @($Folders |
        Where-Object { $_.FullName -ine $Current } |
        Sort-Object LastWriteTime -Descending)
    # Emitted one at a time (callers wrap in @()), so it pipes like any list.
    if ($candidates.Count -le $Keep) { return }
    $candidates[$Keep..($candidates.Count - 1)]
}

function Remove-OldTrees {
    # Each version folder is about a gigabyte. Keep the current one and the
    # newest $KeepOld others; a folder something is holding open is simply left
    # for next time - never an error, never a reason the update failed.
    $current = Get-CurrentTree
    $folders = @(Get-ChildItem -LiteralPath $VersionsPath -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object { -not (Test-IsJunction $_.FullName) })

    # A folder any Windows service runs from is never touched, whatever its name.
    $serviceExes = @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue |
        ForEach-Object { Get-ExeFromCommandLine $_.PathName } | Where-Object { $_ })

    foreach ($dir in @(Select-VersionFoldersToRemove -Folders $folders -Current $current -Keep $KeepOld)) {
        if (@($serviceExes | Where-Object { Test-PathInInstall $_ $dir.FullName }).Count -gt 0) {
            Write-Log "Keeping $($dir.Name): a Windows service runs from it"
            continue
        }
        try {
            Remove-TreeSafely $dir.FullName
            Write-Log "Removed old version $($dir.Name)"
        } catch {
            Write-Log "  $($dir.Name) is held open; leaving it for next time" 'WARN'
        }
    }
}

# --- self-test --------------------------------------------------------------

function Invoke-SelfTest {
    $script:failures = 0
    function Check {
        param([string]$Name, [bool]$Ok, [string]$Detail = '')
        if ($Ok) { Write-Host "PASS  $Name" }
        else { Write-Host "FAIL  $Name  $Detail"; $script:failures++ }
    }

    # 1. Path matching - a sibling install must NEVER match.
    $root = 'C:\Clarity'
    Check 'own exe is inside the install' (Test-PathInInstall 'C:\Clarity\ClarityServer.exe' $root)
    Check 'own nested file is inside the install' (Test-PathInInstall 'C:\Clarity\bin\ClarityServer.exe' $root)
    Check 'sibling ClarityT is NOT inside' (-not (Test-PathInInstall 'C:\ClarityT\ClarityServer.exe' $root))
    Check 'sibling Clarity-test is NOT inside' (-not (Test-PathInInstall 'C:\Clarity-test\ClarityServer.exe' $root))
    Check 'sibling Clarity.old is NOT inside' (-not (Test-PathInInstall 'C:\Clarity.old-0.7.27\ClarityServer.exe' $root))
    Check 'match ignores case' (Test-PathInInstall 'c:\CLARITY\ClarityServer.exe' $root)
    Check 'root with a trailing separator still works' (Test-PathInInstall 'C:\Clarity\x.exe' 'C:\Clarity\')
    Check 'the install directory itself is not "inside"' (-not (Test-PathInInstall 'C:\Clarity' $root))
    Check 'empty path never matches' (-not (Test-PathInInstall '' $root))

    # 1a. THE LAYOUT, on real folders in a scratch place: <root>,
    # <root>\current and <root>\versions\<x> all mean <root>; an old-layout
    # install is refused with one line, and NOTHING is written anywhere.
    $lt = Join-Path ([IO.Path]::GetTempPath()) ('swap-layout-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $ltSaved = @{ InstallPath = $script:InstallPath; CurrentLink = $script:CurrentLink; VersionsPath = $script:VersionsPath; WorkPath = $script:WorkPath
                  StagedRecord = $script:StagedRecord; ResultFile = $script:ResultFile; LogFile = $script:LogFile }
    $self = $PSCommandPath
    $holder = $null
    try {
        $R = Join-Path $lt 'Clarity'
        $v1 = Join-Path $R 'versions\0.8.21-beta'; $v2 = Join-Path $R 'versions\0.8.22-beta'
        foreach ($v in $v1, $v2) {
            New-Item -ItemType Directory -Path (Join-Path $v 'clarity-server') -Force | Out-Null
            [IO.File]::WriteAllText((Join-Path $v $JunctionProbe), ('{"version":"' + (Split-Path -Leaf $v) + '"}'))
        }
        New-Item -ItemType Junction -Path (Join-Path $R 'current') -Target $v2 | Out-Null
        [IO.File]::WriteAllText((Join-Path $R '.env'), "SERVER_PORT=3005`r`n")

        $refusalOf = { param($p) try { $null = Resolve-InstallRoot $p; return '' } catch { return $_.Exception.Message } }
        Check 'layout: the root is the install' ((Resolve-InstallRoot $R) -ieq $R)
        Check 'layout: <root>\current means the root' ((Resolve-InstallRoot (Join-Path $R 'current')) -ieq $R)
        Check 'layout: <root>\versions\<version> means the root' ((Resolve-InstallRoot $v1) -ieq $R)
        Check 'layout: a trailing separator is ignored' ((Resolve-InstallRoot "$R\") -ieq $R)
        $said = & $refusalOf (Join-Path $R 'versions')
        Check 'layout: the versions folder alone is refused' ($said -ceq "$(Join-Path $R 'versions') cannot be a Clarity install folder. Give a folder of its own, such as C:\Clarity. Nothing was changed.") $said
        $said = & $refusalOf 'C:\'
        Check 'layout: a drive root is refused' ($said -ne '') $said
        New-Item -ItemType Directory -Path (Join-Path $lt 'Projects') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $lt 'Projects\projects.json'), '{}')
        $said = & $refusalOf (Join-Path $lt 'Projects')
        Check 'layout: a projects folder is refused' ($said -like '*cannot be a Clarity install folder*') $said

        # The old layout: C:\...\Clarity a junction to Clarity-<version> beside it,
        # and a real folder with the code directly in it.
        $oldParent = Join-Path $lt 'old'
        $oldTree = Join-Path $oldParent 'Clarity-0.8.4-beta'
        New-Item -ItemType Directory -Path (Join-Path $oldTree 'clarity-server') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $oldTree $JunctionProbe), '{"version":"0.8.4-beta"}')
        [IO.File]::WriteAllText((Join-Path $oldTree '.env'), "SERVER_PORT=3005`r`n")
        $oldLink = Join-Path $oldParent 'Clarity'
        New-Item -ItemType Junction -Path $oldLink -Target $oldTree | Out-Null
        $oldReal = Join-Path $lt 'oldreal\Clarity'
        New-Item -ItemType Directory -Path (Join-Path $oldReal 'clarity-server') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $oldReal '.env'), "SERVER_PORT=3005`r`n")
        $OldLayoutLine = '{0} is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.'
        Check 'layout: an old-layout junction is refused with the line' ((& $refusalOf $oldLink) -ceq "$oldLink is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.")
        Check 'layout: an old-layout versioned folder is refused with the line' ((& $refusalOf $oldTree) -ceq ($OldLayoutLine -f $oldTree))
        Check 'layout: an old-layout real folder (the code directly in it) is refused with the line' ((& $refusalOf $oldReal) -ceq ($OldLayoutLine -f $oldReal))

        # The real script, run against them: the line, exit 1, and not one file
        # written - no work folder, no result, no log, beside it or inside it.
        $empty = Join-Path $lt 'Empty'
        New-Item -ItemType Directory -Path (Join-Path $empty 'versions') -Force | Out-Null
        $snap = { (@(Get-ChildItem -LiteralPath $lt -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }) | Sort-Object) -join '|' }
        $run = { param($p) $o = @(& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $self -InstallPath $p -Role prod 2>&1); [pscustomobject]@{ Out = (($o | ForEach-Object { "$_" }) -join "`n").Trim(); Code = $LASTEXITCODE } }
        foreach ($case in @(@{ Name = 'an old-layout junction'; Path = $oldLink; Said = ($OldLayoutLine -f $oldLink) },
                            @{ Name = 'an old-layout real folder'; Path = $oldReal; Said = ($OldLayoutLine -f $oldReal) },
                            @{ Name = 'a root with no install in it'; Path = $empty; Said = "No Clarity install at $empty. Nothing was changed." })) {
            $before = & $snap
            $res = & $run $case.Path
            $after = & $snap
            Check "refusal: $($case.Name) - the run says exactly one line, exits 1 and writes nothing" (($res.Out -ceq $case.Said) -and ($res.Code -eq 1) -and ($before -ceq $after)) "code=$($res.Code) out=$($res.Out)"
        }

        # Where everything goes, from the root.
        Set-InstallPaths -Root $R
        Check 'paths: the work folder, result, staged record and log are in <root>\update' (($WorkPath -ieq (Join-Path $R 'update')) -and ($ResultFile -ieq (Join-Path $R 'update\last-result.json')) -and ($StagedRecord -ieq (Join-Path $R 'update\staged-path.txt')) -and ((Split-Path -Parent $LogFile) -ieq (Join-Path $R 'update')) -and ((Split-Path -Leaf $LogFile) -like 'update-*.log'))
        Check 'paths: the version in use is what current points at' ((Get-CurrentTree) -ieq $v2)
        Check 'staging: a new version is built in <root>\versions\<version>' ((Resolve-StagingPath -Version '0.8.23-beta') -ieq (Join-Path $R 'versions\0.8.23-beta'))
        $same = Resolve-StagingPath -Version '0.8.22-beta'
        Check 'staging: the running version again gets a name of its own in versions' (((Split-Path -Parent $same) -ieq (Join-Path $R 'versions')) -and ((Split-Path -Leaf $same) -like '0.8.22-beta-*') -and -not (Test-Path -LiteralPath $same) -and (Test-JunctionReadable $v2)) $same
        $held = Join-Path $R 'versions\0.8.24-beta'
        New-Item -ItemType Directory -Path $held -Force | Out-Null
        $holder = Start-Process powershell -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 30' -WorkingDirectory $held -PassThru -WindowStyle Hidden
        Start-Sleep -Milliseconds 800
        $other = Resolve-StagingPath -Version '0.8.24-beta'
        Check 'staging: an earlier attempt held open gets a unique name, and is left as it is' (((Split-Path -Leaf $other) -like '0.8.24-beta-*') -and ((Split-Path -Parent $other) -ieq (Join-Path $R 'versions')) -and (Test-Path -LiteralPath $held)) $other
        Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue
        try { [void]$holder.WaitForExit(10000) } catch { }
        $holder = $null
        Check 'staging: an earlier attempt nobody holds is removed, and its name used' (((Resolve-StagingPath -Version '0.8.24-beta') -ieq $held) -and -not (Test-Path -LiteralPath $held))

        # Cleanup scans <root>\versions and nothing else. current points at an
        # older version than the newest, and a service runs from the oldest.
        $C = Join-Path $lt 'Clean'
        $age = 5
        foreach ($n in '0.8.18-beta', '0.8.19-beta', '0.8.20-beta', '0.8.21-beta', '0.8.22-beta') {
            $d = Join-Path $C "versions\$n"
            New-Item -ItemType Directory -Path $d -Force | Out-Null
            (Get-Item -LiteralPath $d).LastWriteTime = (Get-Date).AddDays(-$age); $age--
        }
        New-Item -ItemType Junction -Path (Join-Path $C 'current') -Target (Join-Path $C 'versions\0.8.21-beta') | Out-Null
        New-Item -ItemType Directory -Path (Join-Path "$C-test" 'versions\0.8.1-beta') -Force | Out-Null
        (Get-Item -LiteralPath (Join-Path "$C-test" 'versions\0.8.1-beta')).LastWriteTime = (Get-Date).AddDays(-30)
        New-Item -ItemType Directory -Path (Join-Path $C 'logs'), (Join-Path $C 'Projects') -Force | Out-Null
        & {
            function Get-CimInstance { param([string]$ClassName, [string]$Filter, $ErrorAction)
                if ($ClassName -eq 'Win32_Service') { return @([pscustomobject]@{ Name = 'ClaritySelfTest'; PathName = "`"$C\versions\0.8.18-beta\ClarityServer.exe`"" }) } }
            Set-InstallPaths -Root $C
            Remove-OldTrees
        }
        $left = (@(Get-ChildItem -LiteralPath (Join-Path $C 'versions') -Directory | ForEach-Object { $_.Name }) | Sort-Object) -join ','
        Check 'cleanup: in <root>\versions, current, the newest other and a service''s folder are kept; the rest go' ($left -ceq '0.8.18-beta,0.8.21-beta,0.8.22-beta') $left
        Check 'cleanup: a sibling root with its own versions is never touched' (Test-Path -LiteralPath (Join-Path "$C-test" 'versions\0.8.1-beta'))
        Check 'cleanup: nothing at the root but versions is touched (current, logs, Projects)' ((Test-JunctionReadable (Join-Path $C 'current')) -or ((Get-JunctionTarget (Join-Path $C 'current')) -ieq (Join-Path $C 'versions\0.8.21-beta'))) -and (Test-Path -LiteralPath (Join-Path $C 'logs')) -and (Test-Path -LiteralPath (Join-Path $C 'Projects'))

        # The settings stay at the root: nothing is carried into a new version,
        # and the switch brings the root's service definition up to the new
        # version's restart policy.
        Check 'no carry-over: a new version gets nothing from the old but its Kokoro request' ((-not (Get-Variable -Name CarryOver -Scope Script -ErrorAction SilentlyContinue)) -and ((Get-Command New-StagedTree).Definition -notmatch 'Copy-Item -LiteralPath \$from'))
        Check 'restart policy: the switch updates <root>\<service>.xml' ((Get-Command Set-ServiceSettings).Definition -match [regex]::Escape('Update-RestartPolicy -XmlPath (Join-Path $InstallPath (Get-ServiceXmlName))'))
        Check 'start: the switch sets each service to delayed automatic start, after restoring its restart-on-failure' ((Get-Command Set-ServiceSettings).Definition -match '(?s)Restore-RecoveryRestart \$n \} \}\s*\{ foreach \(\$n in \$Names\) \{ \$said = Set-DelayedStart \$n')
        Check 'start: the switch sets them just before the start' ((Get-Command Invoke-Swap).Definition -match '(?s)Set-ServiceSettings -Names \$services\s+Start-Services -Names \$services')
        # A service that starts with Windows, never delayed: its registry key has no DelayedAutostart (issue #139).
        $saidStart = & { function Get-ItemProperty { [pscustomobject]@{ Start = 2 } }; function sc.exe { $global:LASTEXITCODE = 0 }; Set-DelayedStart 'Auto' }
        Check 'start: a service never delayed is set, though the value is not there' ($saidStart -ceq 'Auto now starts after Windows has settled (delayed automatic start)')
        $threw = & { $script:toldAuto = @(); function Update-RestartPolicy { throw 'no file' }; function Restore-RecoveryRestart { param($Name) $script:toldAuto += "recovery $Name" }; function Set-DelayedStart { param($Name) $script:toldAuto += "start $Name"; throw 'no value' }
            try { Set-ServiceSettings -Names @('Auto'); '' } catch { "$_" } }
        Check 'start: a service setting that fails never stops the start, and the rest are still set' ((-not $threw) -and (($script:toldAuto -join ', ') -ceq 'recovery Auto, start Auto')) $threw
    } finally {
        if ($holder -and -not $holder.HasExited) { Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue; try { [void]$holder.WaitForExit(10000) } catch { } }
        foreach ($k in $ltSaved.Keys) { Set-Variable -Scope Script -Name $k -Value $ltSaved[$k] }
        foreach ($j in @(Get-ChildItem -LiteralPath $lt -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue)) { try { [IO.Directory]::Delete($j.FullName, $false) } catch { } }
        $null = Invoke-Native { & cmd.exe /c rmdir /s /q $lt }
    }

    # 1b. An install with NO service (standalone) passes the rights check -
    # 0.8.11 threw "The property 'Name' cannot be found" there and no
    # standalone machine could update.
    $savedInstall = $script:InstallPath
    $script:InstallPath = Join-Path $env:TEMP 'clarity-selftest-no-service'
    New-Item -ItemType Directory -Path $script:InstallPath -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $script:InstallPath '.env'), "CLARITY_SERVICE_NAME=ClaritySelfTestNoSuchService`r`n")
    $noServiceOk = $true; $noServiceErr = ''
    try { Assert-CanControlServices } catch { $noServiceOk = $false; $noServiceErr = $_.Exception.Message }
    Remove-Item -LiteralPath $script:InstallPath -Recurse -Force -ErrorAction SilentlyContinue
    $script:InstallPath = $savedInstall
    Check 'an install with no service passes the rights check' $noServiceOk $noServiceErr

    # 1b2. THIS INSTALL'S SERVICE AND NO OTHER (2026-11-21). Production and dev
    # side by side, each its own service, in scratch folders; Windows' service
    # list, the service cmdlets and sc.exe are stood in for inside this block
    # only, and every call is recorded. Updating dev must reach only dev's.
    $sv = Join-Path ([IO.Path]::GetTempPath()) ('swap-services-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $svSaved = @{ InstallPath = $script:InstallPath; LogFile = $script:LogFile }
    try {
        $prodInstall = Join-Path $sv 'Clarity'; $devInstall = Join-Path $sv 'Clarity-dev'
        New-Item -ItemType Directory -Path $prodInstall, $devInstall -Force | Out-Null
        $script:LogFile = Join-Path $sv 'selftest.log'
        [IO.File]::WriteAllText((Join-Path $prodInstall '.env'), "SERVER_PORT=3001`r`n")
        [IO.File]::WriteAllText((Join-Path $devInstall '.env'), "SERVER_PORT=3008`r`nCLARITY_ROLE=dev`r`nCLARITY_SERVICE_NAME=ClarityServer-dev`r`n")
        $definition = '<service><env name="CLARITY_ROLE" value="dev"/><env name="SERVER_PORT" value="3008"/><onfailure action="restart" delay="10 sec"/><resetfailure>1 hour</resetfailure></service>'
        [IO.File]::WriteAllText((Join-Path $devInstall 'ClarityServer-dev.xml'), $definition)
        & {
            $script:svcCalls = @()
            $script:fakeServices = @{
                'ClarityServer' = [pscustomobject]@{ Name = 'ClarityServer'; PathName = "`"$prodInstall\ClarityServer.exe`""; State = 'Running'; ProcessId = 0 }
                'ClarityServer-dev' = [pscustomobject]@{ Name = 'ClarityServer-dev'; PathName = "`"$devInstall\ClarityServer-dev.exe`""; State = 'Running'; ProcessId = 0 }
            }
            $script:stuck = $false
            function Get-CimInstance { param([string]$ClassName, [string]$Filter, $ErrorAction)
                if ($ClassName -eq 'probe') { $script:svcCalls += 'cim probe'; return }
                if ($ClassName -eq 'Win32_Service' -and -not $Filter) { return @($script:fakeServices.Values) }
                if ($Filter -match "^Name='([^']*)'$" -and $script:fakeServices.ContainsKey($Matches[1])) { return $script:fakeServices[$Matches[1]] } }
            function Test-CanControlService { param([string]$Name) $script:svcCalls += "rights $Name"; return $true }
            function Stop-Service { param([string]$Name, [switch]$Force, $ErrorAction) $script:svcCalls += "stop $Name"; if (-not $script:stuck) { $script:fakeServices[$Name].State = 'Stopped' } }
            function Start-Service { param([string]$Name) $script:svcCalls += "start $Name"; $script:fakeServices[$Name].State = 'Running' }
            function Get-Service { param([string]$Name, $ErrorAction)
                $o = [pscustomobject]@{ Status = $script:fakeServices[$Name].State }
                $o | Add-Member -MemberType ScriptMethod -Name WaitForStatus -Value { param($s, $t) } -PassThru }
            function sc.exe { $script:svcCalls += "sc.exe $($args -join ' ')"; $global:LASTEXITCODE = 0 }

            # The stand-ins must be what runs, or nothing below may run at all.
            sc.exe probe
            Get-CimInstance -ClassName probe
            $standIn = ($script:svcCalls -join '|') -ceq 'sc.exe probe|cim probe'
            Check 'services: the self-test''s stand-ins for Windows are in place' $standIn
            if (-not $standIn) { return }
            $script:svcCalls = @()

            Check 'services: names by role, and a recorded name wins' (((Get-InstallServiceName $prodInstall) -ceq 'ClarityServer') -and ((Get-InstallServiceName $devInstall) -ceq 'ClarityServer-dev') -and ((Get-DefaultServiceName 'test') -ceq 'ClarityServer-test'))

            $script:InstallPath = $devInstall
            $mine = Get-ServicesForInstall
            Check 'services: dev finds its own service, and only it' (($mine.Count -eq 1) -and ($mine[0].Name -ceq 'ClarityServer-dev'))
            Check 'services: dev''s service files are named for its service' ((((Get-ServiceFiles) -join ',') -ceq 'ClarityServer-dev.exe,ClarityServer-dev.xml') -and ((Get-InstallRole -Path $devInstall) -eq 'dev') -and ((Get-DeclaredPort).Port -eq 3008))
            Assert-CanControlServices
            $names = Get-RunningClarityServices
            Stop-Services -Names $names
            foreach ($n in $names) { Restore-RecoveryRestart $n }
            Start-Services -Names $names
            $script:fakeServices['ClarityServer-dev'].State = 'Running'
            $script:stuck = $true
            try { Stop-Services -Names @('ClarityServer-dev') } catch { }
            $script:stuck = $false
            $touched = @($script:svcCalls | ForEach-Object { ($_ -split ' ')[1] } | Where-Object { $_ -ne 'failure' })
            $scNames = @($script:svcCalls | Where-Object { $_ -like 'sc.exe *' } | ForEach-Object { ($_ -split ' ')[2] })
            Check 'services: updating dev stops, starts and tells Windows about dev''s service only' ((@($touched | Where-Object { $_ -cne 'ClarityServer-dev' }).Count -eq 0) -and (@($scNames | Where-Object { $_ -cne 'ClarityServer-dev' }).Count -eq 0) -and ($script:svcCalls -contains 'stop ClarityServer-dev') -and ($script:svcCalls -contains 'start ClarityServer-dev') -and ($script:svcCalls -contains 'sc.exe failure ClarityServer-dev reset= 3600 actions= restart/10000') -and ($script:svcCalls -contains 'sc.exe failure ClarityServer-dev reset= 0 actions= ""'))
            Check 'services: production''s service is never touched while dev updates' (($script:fakeServices['ClarityServer'].State -eq 'Running') -and -not ($script:svcCalls -match 'ClarityServer( |$)'))

            $script:InstallPath = $prodInstall
            $mine = Get-ServicesForInstall
            Check 'services: an install from before the name was recorded is production''s ClarityServer' (($mine.Count -eq 1) -and ($mine[0].Name -ceq 'ClarityServer'))

            # Dev's .env naming production's service: production's is never acted on;
            # dev's own, found by what it runs, is the one.
            [IO.File]::WriteAllText((Join-Path $devInstall '.env'), "SERVER_PORT=3008`r`nCLARITY_ROLE=dev`r`nCLARITY_SERVICE_NAME=ClarityServer`r`n")
            $script:InstallPath = $devInstall
            $script:svcCalls = @()
            $script:fakeServices['ClarityServer-dev'].State = 'Running'
            Assert-CanControlServices
            $mine = Get-ServicesForInstall
            Check 'services: a recorded name that is another install''s service is never acted on: the install''s own is found by what it runs' (($mine.Count -eq 1) -and ($mine[0].Name -ceq 'ClarityServer-dev') -and (((Get-RunningClarityServices) -join ',') -ceq 'ClarityServer-dev') -and (($script:svcCalls -join '|') -ceq 'rights ClarityServer-dev') -and ($script:fakeServices['ClarityServer'].State -eq 'Running'))

            # REVIEW H4: a dev-role install whose service an older build named
            # ClarityServer. Found by what it runs, stopped, and its own files carried.
            [IO.File]::WriteAllText((Join-Path $devInstall '.env'), "SERVER_PORT=3008`r`nCLARITY_ROLE=dev`r`n")
            $script:InstallPath = $devInstall
            $script:fakeServices = @{ 'ClarityServer' = [pscustomobject]@{ Name = 'ClarityServer'; PathName = "`"$devInstall\ClarityServer.exe`""; State = 'Running'; ProcessId = 0 }
                                      'ClarityServer-test' = [pscustomobject]@{ Name = 'ClarityServer-test'; PathName = "`"$prodInstall-test\ClarityServer-test.exe`""; State = 'Running'; ProcessId = 0 } }
            $script:svcCalls = @()
            $mine = Get-ServicesForInstall
            $names = Get-RunningClarityServices
            Stop-Services -Names $names
            Check 'services: a dev install whose service is still named ClarityServer is found and stopped, and its files are named for it' (($mine.Count -eq 1) -and ($mine[0].Name -ceq 'ClarityServer') -and ((@($names) -join ',') -ceq 'ClarityServer') -and ($script:svcCalls -contains 'stop ClarityServer') -and (((Get-ServiceFiles) -join ',') -ceq 'ClarityServer.exe,ClarityServer.xml') -and -not ($script:svcCalls -match 'ClarityServer-test') -and ($script:fakeServices['ClarityServer-test'].State -eq 'Running'))

            # Two services run from this install and neither is the one it names: refused.
            $script:fakeServices['ClarityServer-dev2'] = [pscustomobject]@{ Name = 'ClarityServer-dev2'; PathName = "`"$devInstall\ClarityServer-dev2.exe`""; State = 'Running'; ProcessId = 0 }
            [IO.File]::WriteAllText((Join-Path $devInstall '.env'), "SERVER_PORT=3008`r`nCLARITY_ROLE=dev`r`nCLARITY_SERVICE_NAME=ClarityServer-dev`r`n")
            $script:svcCalls = @()
            $refusal = ''; try { Assert-CanControlServices } catch { $refusal = $_.Exception.Message }
            Check 'services: two services from this install, neither the one it names, are refused before anything is asked' (($refusal -like "More than one Windows service runs from $devInstall (*), and none is the one its .env names (ClarityServer-dev). Nothing was stopped, started or changed.*") -and ($script:svcCalls.Count -eq 0))
            [IO.File]::WriteAllText((Join-Path $devInstall '.env'), "SERVER_PORT=3008`r`nCLARITY_ROLE=dev`r`nCLARITY_SERVICE_NAME=ClarityServer-dev2`r`n")
            Check 'services: of two from this install, the one it names is the one' ((@(Get-ServicesForInstall) | ForEach-Object { $_.Name }) -join ',' -ceq 'ClarityServer-dev2')
            [IO.File]::WriteAllText((Join-Path $devInstall '.env'), "CLARITY_SERVICE_NAME=x' OR Name='ClarityServer`r`n")
            $refusal = ''; try { $null = Get-ServicesForInstall } catch { $refusal = $_.Exception.Message }
            Check 'services: a recorded name that is not a service name is refused' (($refusal -like '*is not a service name*') -and ($script:svcCalls.Count -eq 0))

            # 1b3. THE PORT (2026-12-06: a laptop's production, SERVER_PORT=3001 in its
            # .env and none in its service definition, was refused "Pass -Port" while
            # answering on 3001 - nothing was observed, and -Port never arrived).
            # Observing, with the process tree and the port list stood in for: an
            # agent's own clarity-server, in this install's tree on a lower port,
            # is not taken for this install's when its own port is known.
            $script:InstallPath = $prodInstall
            $script:fakeServices = @{ 'ClarityServer' = [pscustomobject]@{ Name = 'ClarityServer'; PathName = "`"$prodInstall\ClarityServer.exe`""; State = 'Running'; ProcessId = 4242 } }
            & {
                function Get-DescendantPids { param([int]$RootPid) return , @($RootPid, 4343) }
                function Get-NetTCPConnection { @([pscustomobject]@{ LocalPort = 3000; OwningProcess = 4343 }, [pscustomobject]@{ LocalPort = 3001; OwningProcess = 4242 }) }
                function Test-IsClarityPort { param([int]$Port) $true }
                Check 'port: observed, the known port in the tree is the one - not a lower clarity-server of an agent''s' (((Get-ObservedPort -Expect 3001) -eq 3001) -and ((Get-ObservedPort) -eq 3000))
            }

            # From here what is observed is stood in for.
            $script:observed = $null
            function Get-ObservedPort { return $script:observed }
            $script:InstallPath = $prodInstall
            $script:fakeServices = @{ 'ClarityServer' = [pscustomobject]@{ Name = 'ClarityServer'; PathName = "`"$prodInstall\ClarityServer.exe`""; State = 'Running'; ProcessId = 0 } }
            $portOf = { param($given) $Port = $given; $err = ''; $got = $null; try { $got = Resolve-Port } catch { $err = $_.Exception.Message }; @{ Port = $got; Err = $err } }
            [IO.File]::WriteAllText((Join-Path $prodInstall '.env'), "SERVER_PORT=3001`r`n")
            $r = & $portOf 0
            Check 'port: SERVER_PORT in the .env, none in the definition, nothing observed - the .env''s port' (($r.Port -eq 3001) -and -not $r.Err) $r.Err
            [IO.File]::WriteAllText((Join-Path $prodInstall '.env'), "SERVER_PORT=`"3005`"`r`n")
            Check 'port: the .env''s value is read with its quotes stripped' (((& $portOf 0).Port) -eq 3005)
            [IO.File]::WriteAllText((Join-Path $prodInstall 'ClarityServer.xml'), '<service><env name="SERVER_PORT" value="3007"/></service>')
            $r = & $portOf 0
            Check 'port: the service definition''s port is the one - the launcher reads it first' (($r.Port -eq 3007) -and -not $r.Err) $r.Err
            Remove-Item -LiteralPath (Join-Path $prodInstall 'ClarityServer.xml') -Force
            [IO.File]::WriteAllText((Join-Path $prodInstall '.env'), "CLARITY_ROLE=prod`r`n")
            $r = & $portOf 3001
            Check 'port: given on the command line, nothing declared or observed - the one given' (($r.Port -eq 3001) -and -not $r.Err) $r.Err
            $r = & $portOf 0
            Check 'port: nothing given, declared or observed - refused' (($null -eq $r.Port) -and ($r.Err -like 'Cannot tell which port this install owns*Refusing to guess.'))
            $script:observed = 3001
            Check 'port: nothing declared, the running server observed - its port' (((& $portOf 0).Port) -eq 3001)
            [IO.File]::WriteAllText((Join-Path $prodInstall '.env'), "SERVER_PORT=3001`r`n")
            $r = & $portOf 3001
            Check 'port: given, declared and observed agree - that port' (($r.Port -eq 3001) -and -not $r.Err) $r.Err
            $r = & $portOf 3008
            Check 'port: given one port, the install declares another - refused, naming both' (($null -eq $r.Port) -and ($r.Err -like '*3008 (given on the command line)*3001 (SERVER_PORT in this install''s .env)*Nothing was stopped*'))
            $script:observed = 3002
            $r = & $portOf 0
            Check 'port: declared one port, answering on another - refused' (($null -eq $r.Port) -and ($r.Err -like '*3001 (SERVER_PORT*3002 (observed*'))
            $script:observed = $null
            [IO.File]::WriteAllText((Join-Path $prodInstall '.env'), "SERVER_PORT=abc`r`n")
            $r = & $portOf 0
            Check 'port: a SERVER_PORT that is not a port is refused' ($r.Err -like '*is not a port*')
        }
    } finally {
        foreach ($k in $svSaved.Keys) { Set-Variable -Scope Script -Name $k -Value $svSaved[$k] }
        Remove-Item -LiteralPath $sv -Recurse -Force -ErrorAction SilentlyContinue
    }

    # 1b4. AN INSTALL WITH NO SERVICE: the installer's default, its server
    # started by install.ps1 as cmd.exe /d /c node "<root>\current\...\server.js".
    # Real version folders and a real junction in a scratch root; each version's
    # scripts\server-ports.ps1 is the real one with its port list, process lookup
    # and stop stood in for after it, so its real ownership rule decides. The WMI
    # start, the health check and the service list are stood in for here.
    $pl = Join-Path ([IO.Path]::GetTempPath()) ('swap-plain-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $plSaved = @{ InstallPath = $script:InstallPath; CurrentLink = $script:CurrentLink; VersionsPath = $script:VersionsPath; WorkPath = $script:WorkPath
                  StagedRecord = $script:StagedRecord; ResultFile = $script:ResultFile; LogFile = $script:LogFile; StagingPath = $script:StagingPath }
    try {
        $R = Join-Path $pl 'Clarity'
        $pv1 = Join-Path $R 'versions\1.0.0'; $pv2 = Join-Path $R 'versions\1.0.1'
        $standIns = @'

function Get-PortListener { param([int]$Port) if ($Port -eq 0) { return -7 }; @($script:fakeProcs.Values | Where-Object { $_.Port -eq $Port } | ForEach-Object { [int]$_.ProcessId }) }
function Get-ProcessById { param([int]$Id) if ($Id -eq 0) { return [pscustomobject]@{ Name = 'stand-in' } }; $script:fakeProcs["$Id"] }
function Stop-ListenerProcess { param([int]$Id) $script:plainCalls += "stop $Id$(if ($Id) { '@' + (Split-Path -Leaf (Get-CurrentTree)) })"; $script:fakeProcs.Remove("$Id") }
'@
        foreach ($v in $pv1, $pv2) {
            New-Item -ItemType Directory -Path (Join-Path $v 'clarity-server\lib'), (Join-Path $v 'scripts') -Force | Out-Null
            [IO.File]::WriteAllText((Join-Path $v $JunctionProbe), ('{"version":"' + (Split-Path -Leaf $v) + '"}'))
            [IO.File]::WriteAllText((Join-Path $v 'start-servers.bat'), "if not defined SERVER_PORT set SERVER_PORT=3001`r`n")
            [IO.File]::WriteAllText((Join-Path $v 'scripts\server-ports.ps1'), ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'server-ports.ps1')) + $standIns))
        }
        New-Item -ItemType Junction -Path (Join-Path $R 'current') -Target $pv1 | Out-Null
        $plPort = 39411
        [IO.File]::WriteAllText((Join-Path $R '.env'), "SERVER_PORT=$plPort`r`n")
        Set-InstallPaths -Root $R
        $script:LogFile = Join-Path $pl 'selftest.log'
        $script:StagingPath = $pv2
        $script:plainPort = $plPort
        $ownScript = "$R\current\clarity-server\lib\server.js"
        $installerLine = "cmd.exe /d /c node `"$ownScript`" > `"$R\logs\first-run.log`" 2>&1"
        $proc = { param($id, $name, $cmd, $port, $parent) [pscustomobject]@{ ProcessId = $id; Name = $name; ExecutablePath = "C:\stand-in\$name"; CommandLine = $cmd; Port = $port; ParentProcessId = $parent } }
        # As install.ps1 left it: its cmd wrapper (4099) and the node under it (4100) on the port.
        $installed = { @{ '4099' = (& $proc 4099 'cmd.exe' $installerLine 0 1); '4100' = (& $proc 4100 'node.exe' "node  `"$ownScript`"" $plPort 4099) } }
        & {
            $Port = $plPort
            $script:plainCalls = @(); $script:plainStarts = @(); $script:nextId = 4200; $script:healthy = @()
            function Get-CimInstance { param([string]$ClassName, [string]$Filter, $ErrorAction) }
            function Get-ObservedPort { return $null }
            function Send-Progress { }
            function Invoke-AgentStep { param([string]$Mode) $script:plainCalls += "agents $Mode" }
            function Wait-ForHealth { param([int]$Port, [string]$ExpectedVersion, [int]$TimeoutSeconds = 90) $script:plainCalls += "health $Port $ExpectedVersion"; return ($script:healthy -contains $ExpectedVersion) }
            function Invoke-CimMethod { param([string]$ClassName, [string]$MethodName, [hashtable]$Arguments)
                if ($ClassName -eq 'probe') { $script:plainCalls += 'wmi probe'; return }
                $script:plainCalls += "start@$(Split-Path -Leaf (Get-CurrentTree))"
                $script:plainStarts += "$($Arguments.CommandLine) in $($Arguments.CurrentDirectory) shown $($Arguments.ProcessStartupInformation.ShowWindow)"
                $c = $script:nextId; $script:nextId += 2
                $script:fakeProcs["$c"] = [pscustomobject]@{ ProcessId = $c; Name = 'cmd.exe'; ExecutablePath = 'C:\stand-in\cmd.exe'; CommandLine = $Arguments.CommandLine; Port = 0; ParentProcessId = 1 }
                $script:fakeProcs["$($c + 1)"] = [pscustomobject]@{ ProcessId = $c + 1; Name = 'node.exe'; ExecutablePath = 'C:\stand-in\node.exe'; CommandLine = "node  `"$CurrentLink\clarity-server\lib\server.js`""; Port = $script:plainPort; ParentProcessId = $c }
                return [pscustomobject]@{ ReturnValue = 0; ProcessId = $c } }

            # The stand-ins must be what runs, or nothing below may run at all.
            $script:fakeProcs = @{}
            $seen = & { . (Join-Path $pv2 'scripts\server-ports.ps1'); Stop-ListenerProcess -Id 0; try { Invoke-CimMethod -ClassName probe -MethodName probe } catch { }; $null = Wait-ForHealth -Port 0 -ExpectedVersion probe -TimeoutSeconds 0; @{ Ports = "$(Get-PortListener -Port 0)"; Proc = (Get-ProcessById -Id 0).Name } }
            $standIn = (($script:plainCalls -join '|') -ceq 'stop 0|wmi probe|health 0 probe') -and ($seen.Ports -ceq '-7') -and ($seen.Proc -ceq 'stand-in')
            Check 'plain: the self-test''s stand-ins for Windows are in place' $standIn ($script:plainCalls -join '|')
            if (-not $standIn) { return }

            # (a) This install's own server: stopped by id, node then its wrapper, on the
            # old version; started the installer's way, hidden, on the new; checked on its port.
            $script:plainCalls = @(); $script:fakeProcs = & $installed; $script:healthy = @('1.0.1')
            $rolled = Invoke-Swap -FromVersion '1.0.0' -ToVersion '1.0.1'
            $calls = $script:plainCalls -join '|'
            Check 'plain: an install''s own server with no service is stopped by id, started again on the new version and health-checked on its port' ((-not $rolled) -and ($calls -ceq "stop 4100@1.0.0|stop 4099@1.0.0|start@1.0.1|health $plPort 1.0.1") -and ((Get-CurrentTree) -ieq $pv2)) $calls
            Check 'plain: it is started as the installer starts it, in clarity-server, hidden, with its log folder made' ((($script:plainStarts -join '|') -ceq "$installerLine in $R\current\clarity-server shown 0") -and (Test-Path -LiteralPath (Join-Path $R 'logs'))) ($script:plainStarts -join '|')

            # (b) The port held by a server that is not this install's: nothing stopped or started.
            Set-Junction -Path $CurrentLink -Target $pv1
            $script:plainCalls = @(); $script:plainStarts = @()
            $script:fakeProcs = @{ '5100' = (& $proc 5100 'node.exe' 'node "C:\Other\Clarity\clarity-server\lib\server.js"' $plPort 5099); '5099' = (& $proc 5099 'cmd.exe' 'cmd.exe /d /c node "C:\Other\Clarity\clarity-server\lib\server.js"' 0 1) }
            $rolled = Invoke-Swap -FromVersion '1.0.0' -ToVersion '1.0.1'
            Check 'plain: a server on the port that is not this install''s is never stopped, and nothing is started' ((-not $rolled) -and ($script:plainCalls.Count -eq 0) -and ($script:fakeProcs.ContainsKey('5100')) -and ($script:fakeProcs.ContainsKey('5099'))) ($script:plainCalls -join '|')

            # (c) The new version never answers: it is stopped, current points back, and
            # the old version is started again and checked.
            Set-Junction -Path $CurrentLink -Target $pv1
            $script:plainCalls = @(); $script:fakeProcs = & $installed; $script:healthy = @('1.0.0'); $script:nextId = 4200
            $rolled = Invoke-Swap -FromVersion '1.0.0' -ToVersion '1.0.1'
            $calls = $script:plainCalls -join '|'
            Check 'plain: a failed health check rolls back - the new server stopped, the old version started again and checked' ($rolled -and ($calls -ceq "stop 4100@1.0.0|stop 4099@1.0.0|start@1.0.1|health $plPort 1.0.1|stop 4201@1.0.1|stop 4200@1.0.1|start@1.0.0|health $plPort 1.0.0") -and ((Get-CurrentTree) -ieq $pv1)) $calls

            # Agents only: the same server stopped and started again on the same version.
            $script:plainCalls = @(); $script:fakeProcs = & $installed; $script:healthy = @('1.0.0')
            $back = Invoke-AgentsOnly -Version '1.0.0'
            $calls = $script:plainCalls -join '|'
            Check 'plain: agents only stops this install''s server and starts the same version again' ($back -and ($calls -ceq "agents prefetch|stop 4100@1.0.0|stop 4099@1.0.0|agents apply|start@1.0.0|health $plPort 1.0.0")) $calls
        }
    } finally {
        foreach ($k in $plSaved.Keys) { Set-Variable -Scope Script -Name $k -Value $plSaved[$k] }
        foreach ($j in @(Get-ChildItem -LiteralPath $pl -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue)) { try { [IO.Directory]::Delete($j.FullName, $false) } catch { } }
        $null = Invoke-Native { & cmd.exe /c rmdir /s /q $pl }
    }

    # 1c. A staged server left on the verify port is ended and the port
    # freed; a listener that is not a staged Clarity server is left alone; a
    # Clarity server port is refused.
    $stRoot = Join-Path $env:TEMP 'clarity-selftest-staged'
    # A port nothing holds now, asked of Windows: a fixed one may be taken on
    # another machine or a CI runner.
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $probe.Start()
    $stPort = ([Net.IPEndPoint]$probe.LocalEndpoint).Port; $probe.Stop()
    New-Item -ItemType Directory -Path (Join-Path $stRoot 'lib') -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $stRoot 'lib\server.js'), "require('http').createServer((q, r) => r.end('staged')).listen($stPort, '127.0.0.1')")
    $listening = { param($port) for ($i = 0; $i -lt 120; $i++) { if (@(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue).Count -gt 0) { return $true }; Start-Sleep -Milliseconds 250 }; return $false }
    $leak = Start-Process -FilePath 'node' -ArgumentList 'lib/server.js' -WorkingDirectory $stRoot -PassThru -WindowStyle Hidden
    $leakUp = & $listening $stPort
    $clearErr = ''
    try { Clear-StaleVerifyPort -Port $stPort } catch { $clearErr = $_.Exception.Message }
    $leakGone = -not (Get-Process -Id $leak.Id -ErrorAction SilentlyContinue)
    Check 'a staged server left on the verify port is ended, and the port is free' ($leakUp -and $leakGone -and -not $clearErr) "listening=$leakUp gone=$leakGone err=$clearErr"
    $other = Start-Process -FilePath 'node' -ArgumentList '-e', "require('http').createServer((q,r)=>r.end('x')).listen($stPort,'127.0.0.1')" -PassThru -WindowStyle Hidden
    [void](& $listening $stPort)
    $leftErr = ''
    try { Clear-StaleVerifyPort -Port $stPort } catch { $leftErr = $_.Exception.Message }
    $otherAlive = [bool](Get-Process -Id $other.Id -ErrorAction SilentlyContinue)
    try { Stop-Process -Id $other.Id -Force -ErrorAction SilentlyContinue } catch { }
    Check 'a listener that is not a staged Clarity server is left alone, and named' ($otherAlive -and $leftErr -match 'not a staged Clarity server') "alive=$otherAlive err=$leftErr"
    $prodErr = ''
    try { Clear-StaleVerifyPort -Port 3001 } catch { $prodErr = $_.Exception.Message }
    Check 'a Clarity server port is refused as a verify port' ($prodErr -match 'not a verify port') $prodErr
    Remove-Item -LiteralPath $stRoot -Recurse -Force -ErrorAction SilentlyContinue

    # 2. Service command lines.
    Check 'quoted exe' ((Get-ExeFromCommandLine '"C:\Clarity\ClarityServer.exe"') -eq 'C:\Clarity\ClarityServer.exe')
    Check 'quoted exe with spaces and args' ((Get-ExeFromCommandLine '"C:\Program Files\X\a.exe" -k run') -eq 'C:\Program Files\X\a.exe')
    Check 'unquoted exe with args' ((Get-ExeFromCommandLine 'C:\x\y.exe --flag') -eq 'C:\x\y.exe')
    Check 'empty command line' ((Get-ExeFromCommandLine '') -eq '')

    # 3. Role parsing - must agree with dotenv, which strips quotes.
    Check 'plain role' ((ConvertTo-Role 'test') -eq 'test')
    Check 'double-quoted role' ((ConvertTo-Role '"test"') -eq 'test')
    Check 'single-quoted role' ((ConvertTo-Role "'dev'") -eq 'dev')
    Check 'role with spaces and caps' ((ConvertTo-Role '  TEST ') -eq 'test')
    Check 'spelled-out role' ((ConvertTo-Role 'production') -eq 'prod')
    Check 'nonsense role is prod' ((ConvertTo-Role 'banana') -eq 'prod')
    Check 'empty role is prod' ((ConvertTo-Role '') -eq 'prod')

    # 4. Role precedence on disk: service definition, then .env, then prod.
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('swap-selftest-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    try {
        Check 'no .env and no service definition is prod' ((Get-InstallRole -Path $tmp) -eq 'prod')

        [IO.File]::WriteAllText((Join-Path $tmp '.env'), "PROJECTS_ROOT=C:\x`r`nCLARITY_ROLE=`"test`"`r`n")
        Check '.env role is read, quotes stripped' ((Get-InstallRole -Path $tmp) -eq 'test')

        # The install's own service definition: named for its service (ClarityServer-test for a test install).
        [IO.File]::WriteAllText((Join-Path $tmp 'ClarityServer-test.xml'),
            '<service><env name="CLARITY_ROLE" value="dev" /></service>')
        Check 'service definition wins over .env' ((Get-InstallRole -Path $tmp) -eq 'dev')

        [IO.File]::WriteAllText((Join-Path $tmp 'ClarityServer-test.xml'), '<service><env name="SERVER_PORT" value="3005" /></service>')
        Check 'service definition without a role falls through to .env' ((Get-InstallRole -Path $tmp) -eq 'test')

        # 5. Fallback folder names never collide, even back to back.
        $a = New-UniqueVersionName -Version '0.7.28-beta'
        $b = New-UniqueVersionName -Version '0.7.28-beta'
        Check 'two unique names in a row differ' ($a -ne $b) "$a vs $b"
        Check 'unique name keeps the version' ($a -like '0.7.28-beta-*')
        New-Item -ItemType Directory -Path (Join-Path $tmp $a) -Force | Out-Null
        $c = New-UniqueVersionName -Version '0.7.28-beta'
        Check 'a new unique name does not exist yet even after one was used' (-not (Test-Path (Join-Path $tmp $c)))
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    # 5b. JUNCTIONS, on real ones in a scratch folder.
    $jt = Join-Path ([IO.Path]::GetTempPath()) ('swap-junction-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $v1 = Join-Path $jt 'Clarity-0.7.27-beta'
    $v2 = Join-Path $jt 'Clarity-0.7.28-beta'
    $link = Join-Path $jt 'Clarity'
    New-Item -ItemType Directory -Path $v1, $v2 -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $v1 'marker.txt'), 'v1')
    [IO.File]::WriteAllText((Join-Path $v2 'marker.txt'), 'v2')
    # What Repair-Junction reads through the link, as a real version folder has.
    foreach ($v in $v1, $v2) { New-Item -ItemType Directory -Path (Join-Path $v 'clarity-server') -Force | Out-Null; [IO.File]::WriteAllText((Join-Path $v $JunctionProbe), '{}') }
    $holder = $null
    try {
        Check 'a real folder is not a junction' (-not (Test-IsJunction $v1))
        Set-Junction -Path $link -Target $v1
        Check 'a junction is recognised as one' (Test-IsJunction $link)
        Check 'the junction points where it was told' ((Get-JunctionTarget $link) -ieq $v1)

        # THE TRAP: removing a junction must never delete what it points at.
        Remove-Junction $link
        Check 'removing a junction leaves the folder it pointed at intact' ((Test-Path (Join-Path $v1 'marker.txt')) -and -not (Test-Path $link))
        $refused = $false
        try { Remove-Junction $v1 } catch { $refused = $true }
        Check 'Remove-Junction refuses a real folder' ($refused -and (Test-Path (Join-Path $v1 'marker.txt')))

        # THE POINT: a process sitting inside the install cannot block a switch.
        Set-Junction -Path $link -Target $v1
        $holder = Start-Process powershell -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 30' -WorkingDirectory $link -PassThru -WindowStyle Hidden
        Start-Sleep -Milliseconds 800
        $switched = $true
        try { Set-Junction -Path $link -Target $v2 } catch { $switched = $false }
        Check 'switching versions succeeds while a process sits inside the install' ($switched -and ([IO.File]::ReadAllText((Join-Path $link 'marker.txt')) -eq 'v2'))
        Check 'the process inside the old version is left running' (-not $holder.HasExited)

        $refused = $false
        try { Set-Junction -Path $v1 -Target $v2 } catch { $refused = $true }
        Check 'Set-Junction refuses to replace a real folder' ($refused -and (Test-Path (Join-Path $v1 'marker.txt')))

        # A tree containing a junction is deleted WITHOUT following it.
        $doomed = Join-Path $jt 'Clarity-0.7.20-beta'
        New-Item -ItemType Directory -Path (Join-Path $doomed 'node_modules') -Force | Out-Null
        New-Item -ItemType Junction -Path (Join-Path $doomed 'node_modules\linked') -Target $v2 | Out-Null
        Remove-TreeSafely $doomed
        Check 'deleting an old version does not follow a junction inside it' ((-not (Test-Path $doomed)) -and (Test-Path (Join-Path $v2 'marker.txt')))
        $refused = $false
        try { Remove-TreeSafely $link } catch { $refused = $true }
        Check 'Remove-TreeSafely refuses to delete through a junction' ($refused -and (Test-Path (Join-Path $v2 'marker.txt')))

        # A LINK THAT READS (Server-B, 2026-10-31): a healthy one is left alone;
        # one naming a folder with no install in it is reported, not rebuilt.
        $before = Get-JunctionTarget $link
        Repair-Junction $link
        Check 'a junction that reads through is left as it is' ((Test-IsJunction $link) -and ((Get-JunctionTarget $link) -ieq $before) -and (Test-JunctionReadable $link))
        $empty = Join-Path $jt 'Clarity-0.7.19-beta'
        New-Item -ItemType Directory -Path $empty -Force | Out-Null
        $emptyLink = Join-Path $jt 'ClarityEmpty'
        New-Item -ItemType Junction -Path $emptyLink -Target $empty | Out-Null
        $refused = $false
        try { Repair-Junction $emptyLink } catch { $refused = $true }
        Check 'a junction to a folder with no install is reported, and left in place' ($refused -and (Test-IsJunction $emptyLink))
        Remove-Junction $emptyLink

    } finally {
        if ($holder -and -not $holder.HasExited) { Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue }
        if (Test-IsJunction $link) { Remove-Junction $link }
        foreach ($d in @(Get-ChildItem -LiteralPath $jt -Directory -Force -ErrorAction SilentlyContinue)) {
            if (Test-IsJunction $d.FullName) { Remove-Junction $d.FullName }
        }
        $null = Invoke-Native { & cmd.exe /c rmdir /s /q $jt }
    }

    # 5c. Which old versions are cleaned up (from <root>\versions) - never the current.
    $now = Get-Date
    $folders = @(
        [pscustomobject]@{ Name = '0.7.26-beta'; FullName = 'C:\Clarity\versions\0.7.26-beta'; LastWriteTime = $now.AddDays(-3) },
        [pscustomobject]@{ Name = '0.7.27-beta'; FullName = 'C:\Clarity\versions\0.7.27-beta'; LastWriteTime = $now.AddDays(-2) },
        [pscustomobject]@{ Name = '0.7.28-beta'; FullName = 'C:\Clarity\versions\0.7.28-beta'; LastWriteTime = $now.AddDays(-1) }
    )
    $doom = @(Select-VersionFoldersToRemove -Folders $folders -Current 'C:\Clarity\versions\0.7.28-beta' -Keep 1 | ForEach-Object Name)
    Check 'cleanup removes only versions beyond the one kept' (($doom -join ',') -eq '0.7.26-beta') ($doom -join ',')
    Check 'cleanup never removes the current version' ($doom -notcontains '0.7.28-beta')
    $doom = @(Select-VersionFoldersToRemove -Folders $folders -Current 'C:\Clarity\versions\0.7.26-beta' -Keep 1 | ForEach-Object Name)
    Check 'cleanup keeps the current version even when it is not the newest' (($doom -join ',') -eq '0.7.27-beta') ($doom -join ',')

    # 6. Port selection - the decoy on a LOWER port must not win.
    $probe = { param($p) $p -eq 3005 }
    Check 'picks the port that answers as clarity-server, not the lowest' ((Select-ClarityPort -Candidates 3000, 3005, 3405 -Probe $probe) -eq 3005)
    Check 'order of candidates does not matter' ((Select-ClarityPort -Candidates 3405, 3005, 3000 -Probe $probe) -eq 3005)
    Check 'nothing answering means no port' ($null -eq (Select-ClarityPort -Candidates 3000, 4000 -Probe { param($p) $false }))

    # 6a. A service that will not stop: the recovery settings to put back
    # afterwards are read from the service definition, exactly.
    Check 'durations: seconds, hours, milliseconds' (((ConvertTo-Milliseconds '5 sec') -eq 5000) -and ((ConvertTo-Milliseconds '1 hour') -eq 3600000) -and ((ConvertTo-Milliseconds '500 ms') -eq 500))
    $rec = Get-RecoveryActions '<service><onfailure action="restart" delay="10 sec"/><onfailure action="restart" delay="1 min"/><onfailure action="restart" delay="5 min"/><resetfailure>1 hour</resetfailure></service>'
    Check 'recovery settings: the template''s three restarts and its reset' (($rec.actions -eq 'restart/10000/restart/60000/restart/300000') -and ($rec.reset -eq 3600)) "$($rec.actions) $($rec.reset)"

    # 6a2. The restart policy of an existing install: a generated service
    # definition as setup-service.bat writes it - an account, a PATH and
    # settings with (made-up) secrets - gets the template's policy, and
    # nothing else in it changes.
    $nl = "`r`n"
    $policyTemplate = "<service>$nl  <id>ClarityServer</id>$nl  <executable>{{INSTALL_PATH}}\start-servers.bat</executable>$nl  <!-- Restart after a crash -->$nl  <onfailure action=`"restart`" delay=`"10 sec`"/>$nl  <onfailure action=`"restart`" delay=`"1 min`"/>$nl  <onfailure action=`"restart`" delay=`"5 min`"/>$nl  <resetfailure>1 hour</resetfailure>$nl</service>$nl"
    $generatedHead = "<service>$nl  <id>ClarityServer</id>$nl  <executable>C:\Clarity\current\start-servers.bat</executable>$nl  <serviceaccount>$nl    <domain>.\</domain>$nl    <user>example-user</user>$nl    <password>made-up-Pa55word!&amp;%</password>$nl  </serviceaccount>$nl  <env name=`"EXAMPLE_SECRET`" value=`"made-up-secret-0123456789abcdefghijklmnopqrstuvw`"/>$nl  <env name=`"GH_TOKEN`" value=`"made_up_token_`$1_{{NOT_A_PLACEHOLDER}}`"/>$nl  <env name=`"PATH`" value=`"C:\Program Files\nodejs;C:\Users\example-user\AppData\Roaming\npm`"/>$nl  <!-- Auto-restart on failure -->$nl"
    $generatedTail = "$nl  <stoptimeout>15 sec</stoptimeout>$nl  <startmode>Automatic</startmode>$nl</service>$nl"
    $oldPolicy = "  <onfailure action=`"restart`" delay=`"5 sec`"/>$nl  <onfailure action=`"restart`" delay=`"10 sec`"/>$nl  <onfailure action=`"restart`" delay=`"30 sec`"/>$nl  <resetfailure>1 hour</resetfailure>"
    $newPolicy = "  <onfailure action=`"restart`" delay=`"10 sec`"/>$nl  <onfailure action=`"restart`" delay=`"1 min`"/>$nl  <onfailure action=`"restart`" delay=`"5 min`"/>$nl  <resetfailure>1 hour</resetfailure>"
    $generated = $generatedHead + $oldPolicy + $generatedTail
    $edited = Set-RestartPolicyText -XmlText $generated -TemplateText $policyTemplate
    Check 'restart policy: only the onfailure and resetfailure lines of a generated file change' ($edited -ceq ($generatedHead + $newPolicy + $generatedTail)) "$edited"
    Check 'restart policy: the secrets, account and PATH in the file are as they were' (($edited -split "`n" | Where-Object { $_ -notmatch 'onfailure|resetfailure' }) -join "`n" | ForEach-Object { $_ -ceq (($generated -split "`n" | Where-Object { $_ -notmatch 'onfailure|resetfailure' }) -join "`n") })
    $after = Get-RecoveryActions $edited
    Check 'restart policy: Windows is then told 10 seconds, 1 minute, 5 minutes, reset after an hour' (($after.actions -eq 'restart/10000/restart/60000/restart/300000') -and ($after.reset -eq 3600)) "$($after.actions) $($after.reset)"
    Check 'restart policy: a file already on this policy comes back the same' ((Set-RestartPolicyText -XmlText $edited -TemplateText $policyTemplate) -ceq $edited)
    Check 'restart policy: a file with no restart lines is left alone' ($null -eq (Set-RestartPolicyText -XmlText ($generatedHead + $generatedTail) -TemplateText $policyTemplate))
    Check 'restart policy: restart lines not on lines of their own are left alone' ($null -eq (Set-RestartPolicyText -XmlText ($generatedHead + '  <onfailure action="restart" delay="5 sec"/><resetfailure>1 hour</resetfailure>' + $generatedTail) -TemplateText $policyTemplate))
    Check 'restart policy: a template with no restart lines changes nothing' ($null -eq (Set-RestartPolicyText -XmlText $generated -TemplateText '<service><id>x</id></service>'))
    $lfOnly = $generated -replace "`r`n", "`n"
    Check 'restart policy: a file with plain line ends keeps them' ((Set-RestartPolicyText -XmlText $lfOnly -TemplateText $policyTemplate) -ceq (($generatedHead + $newPolicy + $generatedTail) -replace "`r`n", "`n"))
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("clarity-policy-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    try {
        $xmlFile = Join-Path $tmp 'ClarityServer.xml'
        $templateFile = Join-Path $tmp 'ClarityServer.xml.template'
        # As setup writes it: UTF-8 with a byte-order mark - and a name that is not ASCII.
        $withName = $generated -replace 'example-user', ('example-us' + [char]0xE9 + 'r')
        [IO.File]::WriteAllText($xmlFile, $withName, (New-Object Text.UTF8Encoding $true))
        [IO.File]::WriteAllText($templateFile, $policyTemplate, (New-Object Text.UTF8Encoding $false))
        $before = [IO.File]::ReadAllBytes($xmlFile)
        Update-RestartPolicy -XmlPath $xmlFile -TemplatePath $templateFile
        $expected = (New-Object Text.UTF8Encoding $true).GetPreamble() + (New-Object Text.UTF8Encoding $false).GetBytes(($withName.Replace($oldPolicy, $newPolicy)))
        $now = [IO.File]::ReadAllBytes($xmlFile)
        Check 'restart policy: on the file, every byte outside the policy lines is kept (byte-order mark and a non-ASCII name too)' (([Convert]::ToBase64String($now) -ceq [Convert]::ToBase64String($expected)) -and ([Convert]::ToBase64String($now) -cne [Convert]::ToBase64String($before)))
        Update-RestartPolicy -XmlPath $xmlFile -TemplatePath $templateFile
        Check 'restart policy: a second update changes nothing in the file' ([Convert]::ToBase64String([IO.File]::ReadAllBytes($xmlFile)) -ceq [Convert]::ToBase64String($expected))
        [IO.File]::WriteAllText($xmlFile, ($generatedHead + $generatedTail), (New-Object Text.UTF8Encoding $true))
        $odd = [IO.File]::ReadAllBytes($xmlFile)
        Update-RestartPolicy -XmlPath $xmlFile -TemplatePath $templateFile
        Check 'restart policy: a file it cannot change safely is not written at all' ([Convert]::ToBase64String([IO.File]::ReadAllBytes($xmlFile)) -ceq [Convert]::ToBase64String($odd))
    } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    Check 'recovery settings: none asked for, none put back' ($null -eq (Get-RecoveryActions '<service><id>x</id></service>'))
    Check 'a run id is made up when none is given' ($RunId -match '^[0-9a-f]{12}$')

    # 6b. The agents step is called with what it needs, and only that.
    $a = Get-AgentStepArgs -Mode 'apply' -Script 'C:\w\update-agents.ps1' -Work 'C:\w\agents' -EnvFile 'C:\Clarity\.env' -Xml 'C:\Clarity\versions\0.7.47-beta\ClarityServer.xml' -Service 'ClarityServer'
    Check 'agents: apply, with the work folder, .env, service definition and service' ((($a -join ' ') -like '*-Mode apply -WorkPath C:\w\agents -EnvFile C:\Clarity\.env -ServiceXml C:\Clarity\versions\0.7.47-beta\ClarityServer.xml -ServiceName ClarityServer') -and ($a -notcontains '-Install'))
    $a = Get-AgentStepArgs -Mode 'prefetch' -Script 'x.ps1' -Work 'w' -EnvFile 'e' -Install 'codex-acp,gh'
    Check 'agents: -InstallAgents is passed on as -Install' ((($a -join ' ') -like '*-Install codex-acp,gh*') -and ($a -notcontains '-ServiceXml'))

    # 6c. The package's fingerprint, through New-StagedTree itself, on
    # file:// URLs and local files: checked before anything is unpacked, and a
    # refusal deletes the downloaded zip and leaves the install as it was.
    $fp = Join-Path $env:TEMP ('clarity-selftest-fp-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $saved = @{ InstallPath = $script:InstallPath; WorkPath = $script:WorkPath; StagingPath = $script:StagingPath; LogFile = $script:LogFile
                CurrentLink = $script:CurrentLink; VersionsPath = $script:VersionsPath; StagedRecord = $script:StagedRecord; ResultFile = $script:ResultFile
                ChannelBaseUrl = $script:ChannelBaseUrl; PackagePath = $script:PackagePath; PackageSha256 = $script:PackageSha256 }
    try {
        $pub = Join-Path $fp 'published'; $content = Join-Path $fp 'content'
        New-Item -ItemType Directory -Path $pub, $content -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $content 'x.txt'), 'a package')
        $zip = Join-Path $pub 'clarity-server.zip'
        Compress-Archive -Path (Join-Path $content 'x.txt') -DestinationPath $zip
        $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
        $badSum = ('0' * 64)
        $script:InstallPath = Join-Path $fp 'Clarity'
        New-Item -ItemType Directory -Path $script:InstallPath -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $script:InstallPath '.env'), 'KEEP=1')
        Set-InstallPaths -Root $script:InstallPath
        New-Item -ItemType Directory -Path $script:WorkPath -Force | Out-Null
        $script:LogFile = Join-Path $script:WorkPath 'selftest.log'
        $script:StagingPath = Join-Path $script:VersionsPath '9.9.9'
        $script:ChannelBaseUrl = ([Uri]$pub).AbsoluteUri
        $workZip = Join-Path $script:WorkPath 'clarity-server.zip'
        $unchanged = { ([IO.File]::ReadAllText((Join-Path $script:InstallPath '.env')) -eq 'KEEP=1') -and (@(Get-ChildItem -LiteralPath $script:InstallPath -Force | Where-Object { $_.Name -notin 'update', 'versions' }).Count -eq 1) -and -not (Test-Path -LiteralPath $script:StagingPath) }
        $stage = {
            if (Test-Path -LiteralPath $script:StagingPath) { Remove-Item -LiteralPath $script:StagingPath -Recurse -Force }
            try { New-StagedTree -TargetVersion '9.9.9'; return '' } catch { return $_.Exception.Message }
        }
        # Past the check, the test package has no server in it: reaching that
        # complaint, with the package unpacked, is "installed".
        $unpacked = { param($e) ($e -like '*has no clarity-server\lib\server.js*') -and (Test-Path -LiteralPath (Join-Path $script:StagingPath 'x.txt')) }
        $mismatch = 'The download does not match its published fingerprint, so it was not installed.'

        [IO.File]::WriteAllText("$zip.sha256", "$hash  clarity-server.zip`n")
        $e = & $stage
        Check 'fingerprint: a download that matches its published fingerprint is installed' (& $unpacked $e) $e
        [IO.File]::WriteAllText("$zip.sha256", "$badSum  clarity-server.zip`n")
        $e = & $stage
        Check 'fingerprint: a mismatch refuses, deletes the zip and leaves the install untouched' (($e -eq $mismatch) -and -not (Test-Path -LiteralPath $workZip) -and (& $unchanged)) $e
        Remove-Item -LiteralPath "$zip.sha256"
        $e = & $stage
        Check 'fingerprint: a download with no published fingerprint is refused and deleted' (($e -eq 'No fingerprint was published for this download, so it was not installed.') -and -not (Test-Path -LiteralPath $workZip) -and (& $unchanged)) $e

        $script:PackagePath = $zip
        $script:PackageSha256 = $badSum
        $e = & $stage
        Check 'fingerprint: a local package with a wrong -PackageSha256 is refused' (($e -eq $mismatch) -and -not (Test-Path -LiteralPath $workZip) -and (Test-Path -LiteralPath $zip) -and (& $unchanged)) $e
        $script:PackageSha256 = $hash.ToUpper()
        $e = & $stage
        Check 'fingerprint: a local package with the right -PackageSha256 is installed (case ignored)' (& $unpacked $e) $e
        $script:PackageSha256 = ''
        $e = & $stage
        Check 'fingerprint: a local package with no -PackageSha256 is installed as given' (& $unpacked $e) $e

        # 6d. A DROPPED CONNECTION, from a server on this computer's
        # loopback that drops part-way (download-testserver.ps1): the package is
        # carried on from where it stopped (HTTP Range), checked and unpacked -
        # and kept, so the next run downloads only its fingerprint.
        . (Join-Path $PSScriptRoot 'download-testserver.ps1')
        $script:PackagePath = ''; $script:PackageSha256 = ''
        Remove-Item -LiteralPath $workZip -Force -ErrorAction SilentlyContinue
        [IO.File]::WriteAllText("$zip.sha256", "$hash  clarity-server.zip`n")
        $srv = Start-DownloadTestServer -Routes @{
            '/clarity-server.zip' = @{ File = $zip; Drops = 1; Range = $true }
            '/clarity-server.zip.sha256' = @{ File = "$zip.sha256"; Drops = 0; Range = $true }
        }
        try {
            $script:ChannelBaseUrl = $srv.Url
            $half = [Math]::Floor((Get-Item -LiteralPath $zip).Length / 2)
            $e = & $stage
            Check 'download: a package whose connection dropped is carried on from where it stopped, checked and unpacked' ((& $unpacked $e) -and (($srv.Log -join '|') -eq "/clarity-server.zip.sha256|/clarity-server.zip|/clarity-server.zip $half")) "$e | $($srv.Log -join '|')"
            $srv.Log.Clear()
            $e = & $stage
            Check 'download: the package is kept, so the next run downloads only its fingerprint' ((& $unpacked $e) -and (($srv.Log -join '|') -eq '/clarity-server.zip.sha256')) "$e | $($srv.Log -join '|')"
        } finally {
            Stop-DownloadTestServer $srv
        }
    } finally {
        foreach ($k in $saved.Keys) { Set-Variable -Scope Script -Name $k -Value $saved[$k] }
        Remove-Item -LiteralPath $fp -Recurse -Force -ErrorAction SilentlyContinue
    }

    # 6e. AN UPDATE KEEPS THE KOKORO VOICE: the
    # new folder asks for it when the old install had it, and only then.
    $kt = Join-Path $env:TEMP ('clarity-selftest-kokoro-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    try {
        $kokoroCase = {
            param([string]$Name, [switch]$Record, [switch]$Addon, [switch]$Pending)
            $old = Join-Path $kt "$Name-old"; $new = Join-Path $kt "$Name-new"
            New-Item -ItemType Directory -Path (Join-Path $old 'clarity-server'), (Join-Path $new 'clarity-server') -Force | Out-Null
            if ($Record) { [IO.File]::WriteAllText((Join-Path $old 'clarity-server\kokoro-addon.json'), '{}') }
            if ($Addon) { New-Item -ItemType Directory -Path (Join-Path $old 'addons\kokoro') -Force | Out-Null; [IO.File]::WriteAllText((Join-Path $old 'addons\kokoro\manifest.json'), '{}') }
            if ($Pending) { New-Item -ItemType Directory -Path (Join-Path $old 'addons') -Force | Out-Null; [IO.File]::WriteAllText((Join-Path $old 'addons\kokoro.wanted'), '') }
            try { $null = Copy-KokoroRequest -From $old -To $new } catch { }
            return (Test-Path -LiteralPath (Join-Path $new 'addons\kokoro.wanted'))
        }
        Check 'kokoro: an update from an install with the add-on asks the new version for it' (& $kokoroCase 'addon' -Record -Addon)
        Check 'kokoro: an update from an install with a request pending carries the request' (& $kokoroCase 'pending' -Record -Pending)
        Check 'kokoro: an update from a version with Kokoro built in asks the new version for it' (& $kokoroCase 'builtin')
        Check 'kokoro: an update from an install with neither asks for nothing' (-not (& $kokoroCase 'neither' -Record))
        Check 'kokoro: decided while the new folder is built, from the install being updated' ((Get-Command New-StagedTree).Definition -match [regex]::Escape('Copy-KokoroRequest -From (Get-CurrentTree) -To $StagingPath'))
    } finally {
        Remove-Item -LiteralPath $kt -Recurse -Force -ErrorAction SilentlyContinue
    }

    # 7. The real probe, against real listeners the caller provides.
    if ($SelfTestProbePorts) {
        $ports = @($SelfTestProbePorts -split '[,; ]+' | Where-Object { $_ } | ForEach-Object { [int]$_ })
        $picked = Select-ClarityPort -Candidates $ports
        Write-Host "SELECTED $picked"
    }

    if ($script:failures -eq 0) { Write-Host 'SELFTEST PASS'; return 0 }
    Write-Host "SELFTEST FAIL ($($script:failures) failed)"
    return 1
}

# --- main -------------------------------------------------------------------

if ($SelfTest) {
    exit (Invoke-SelfTest)
}

# NOT THIS LAYOUT, OR NO INSTALL: one line, and nothing is written - no work
# folder, no result, no log.
if ($LayoutRefusal) { Write-Host $LayoutRefusal; exit 1 }
# A link that names a whole folder but reads empty is rebuilt before anything
# reads the install through it (Repair-Junction, Server-B).
try { Repair-Junction $CurrentLink } catch { }
if (-not (Test-JunctionReadable $CurrentLink)) { Write-Host "No Clarity install at $InstallPath. Nothing was changed."; exit 1 }

if (-not (Test-Path -LiteralPath $WorkPath)) { New-Item -ItemType Directory -Path $WorkPath -Force | Out-Null }

# A result from the first moment: this run, running. Every way the run ends
# replaces it (Write-Result); a run that dies part-way leaves it, saying so.
try {
    $running = [ordered]@{ runId = $RunId; ok = $null; phase = 'running'; message = 'The update is running; this is replaced by its result when it ends.'; log = $LogFile; startedAt = (Get-Date).ToString('o') }
    [IO.File]::WriteAllText($ResultFile, ($running | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
} catch { }

$fromVersion = ''
$target = ''
try {
    $installRole = Get-InstallRole -Path $InstallPath
    Write-Log "This install declares itself: $installRole"
    if ($RoleFromInstall) {
        if ($Role -and $Role -ne $installRole) {
            Write-Log "REFUSED: -RoleFromInstall with -Role $Role, but the install is '$installRole'." 'ERROR'
            Write-Result -Ok $false -Phase 'refused' -Message "Install is '$installRole'; caller passed -Role '$Role'"
            exit 1
        }
        Write-Log "Accepting the role the install declares ('$installRole') - the caller asked for this install by path"
        $Role = $installRole
    }
    if ($Role -ne $installRole) {
        $said = if ($Role) { "you said -Role $Role" } else { 'you did not say' }
        Write-Log "REFUSED: this is a '$installRole' install and $said." 'ERROR'
        if ($installRole -eq 'prod') {
            Write-Log "Updating production stops the server and kills every running session. Pass -Role prod to mean it." 'ERROR'
        }
        Write-Result -Ok $false -Phase 'refused' -Message "Install is '$installRole'; caller passed -Role '$Role'"
        exit 1
    }

    $fromVersion = Get-InstalledVersion -Path $CurrentLink
    if ($AgentsOnly) {
        Write-Log "Updating the agents only; Clarity stays on $fromVersion"
        $back = Invoke-AgentsOnly -Version $fromVersion
        $msg = if ($back) { "Agents updated; Clarity still on $fromVersion" } else { "Clarity did not come back on $fromVersion after the agents were updated" }
        Write-Result -Ok $back -Phase 'agents' -Message $msg -FromVersion $fromVersion -ToVersion $fromVersion -Agents $script:AgentResults
        if ($back) { exit 0 } else { exit 1 }
    }
    if ($SwapOnly) {
        # A retry swaps the tree an earlier run built and proved; its version is
        # whatever that tree holds, not whatever the channel says today.
        if (-not (Test-Path -LiteralPath $StagedRecord)) { throw "No record of a staged tree in $WorkPath - stage first" }
        $StagingPath = ([IO.File]::ReadAllText($StagedRecord)).Trim()
        $target = Get-InstalledVersion -Path $StagingPath
    } elseif ($PackagePath) {
        # Trust the package, not the channel: a local build may be any version,
        # and the folder it is built in is named for what it really contains.
        if (-not (Test-Path -LiteralPath $PackagePath)) { throw "No package at $PackagePath" }
        $target = Get-PackageVersion $PackagePath
        if (-not $target) { throw "The package at $PackagePath has no clarity-server/package.json version" }
    } else {
        $target = if ($Version) { $Version } else { Get-ChannelVersion }
    }
    Write-Log "Install $InstallPath is $fromVersion (current -> versions\$(Split-Path -Leaf (Get-CurrentTree))); target is $target ($Channel channel)"

    if ($SwapOnly) {
        Write-Log "Retrying the swap of $StagingPath ($target)"
    } else {
        if ($fromVersion -eq $target -and -not $PackagePath -and $UpdateAgents) {
            Write-Log "Already on $target - updating the agents only"
            $back = Invoke-AgentsOnly -Version $fromVersion
            $msg = if ($back) { "Already on $target; agents updated" } else { "Clarity did not come back on $target after the agents were updated" }
            Write-Result -Ok $back -Phase 'agents' -Message $msg -FromVersion $fromVersion -ToVersion $target -Agents $script:AgentResults
            if ($back) { exit 0 } else { exit 1 }
        }
        if ($fromVersion -eq $target -and -not $PackagePath) {
            Write-Log "Already on $target. Nothing to do."
            Write-Result -Ok $true -Phase 'none' -Message "Already on $target" -FromVersion $fromVersion -ToVersion $target
            exit 0
        }
        if (-not $StageOnly) { Assert-CanControlServices }
        $StagingPath = Resolve-StagingPath -Version $target
        New-StagedTree -TargetVersion $target
        Send-Progress -Phase 'verifying' -Message "Checking $target works before switching" -To $target
        Test-StagedTree -ExpectedVersion $target
        # While Clarity still runs: fetch what the agents' update will need, so
        # the stopped window is spent installing, not downloading.
        if ($UpdateAgents -and -not $StageOnly) { Invoke-AgentStep -Mode prefetch -ServiceXml (Join-Path $InstallPath (Get-ServiceXmlName)) }
    }

    if ($StageOnly) {
        Write-Log "Staged and verified at $StagingPath. Not swapping (-StageOnly)."
        Send-Progress -Phase 'staged' -Message "$target is built and checked; not switching yet" -To $target
        Write-Result -Ok $true -Phase 'staged' -Message "Staged and verified; swap not attempted" -FromVersion $fromVersion -ToVersion $target
        exit 0
    }

    if (-not (Test-Path -LiteralPath $StagingPath)) {
        throw "No staging tree at $StagingPath to swap in"
    }
    Assert-StagingUsable

    $rolledBack = Invoke-Swap -FromVersion $fromVersion -ToVersion $target
    if ($rolledBack) {
        Write-Result -Ok $false -Phase 'swap' -Message "New version did not come up; rolled back to $fromVersion" -FromVersion $fromVersion -ToVersion $target -RolledBack $true -Agents $script:AgentResults
        exit 1
    }

    Write-Log "Update complete: $fromVersion -> $target"
    $done = "Updated to $target"
    if ($script:StopForced) { $done += '. The old service would not stop on its own, so its processes were ended: its sessions ended then, and resume after the restart' }
    # The result FIRST, the moment the new version answers - cleaning up old
    # versions can take half a minute (whole node_modules trees), and a caller
    # reading the result then got the run's "running" (2026-10-28).
    Write-Result -Ok $true -Phase 'swap' -Message $done -FromVersion $fromVersion -ToVersion $target -Agents $script:AgentResults
    try { Remove-OldTrees } catch { Write-Log "Could not clean up old versions: $_" 'WARN' }
    exit 0

} catch {
    $msg = $_.Exception.Message
    Write-Log $msg 'ERROR'
    # A staged tree that never went live is disposable. Never the live tree,
    # never through a junction - and never with Remove-Item -Recurse.
    if (-not $SwapOnly -and $StagingPath -and (Test-Path -LiteralPath $StagingPath) -and
        -not (Test-IsJunction $StagingPath) -and ($StagingPath -ine (Get-CurrentTree))) {
        try { Remove-TreeSafely $StagingPath; Write-Log "Removed the staging tree" } catch { }
    }
    Write-Result -Ok $false -Phase 'failed' -Message $msg -FromVersion $fromVersion -ToVersion $target
    # If the server is still running (the update stopped before the switch),
    # this tells every client the update failed and nothing changed.
    Send-Progress -Phase 'failed' -Message $msg -To $target
    exit 1
}

<#
.SYNOPSIS
    Set up a Clarity install as its own Windows service (WinSW).

.DESCRIPTION
    ONE SERVICE PER INSTALL (2026-11-21). A machine runs a production Clarity and
    a dev Clarity side by side, each its own Windows service, set up and updated
    the same way. The service's name is the install's own:

        -ServiceName, else CLARITY_SERVICE_NAME in the install's .env, else the
        default for the install's role: ClarityServer (prod), ClarityServer-dev,
        ClarityServer-test.

    Everything is named after it: <name>.exe (WinSW) and <name>.xml (the service
    definition) in the install ROOT, beside its .env, and WinSW's logs
    <name>.*.log in <root>\logs. The service runs <root>\current\start-servers.bat,
    so an update (which points current at a new version) changes nothing here.
    The name is written to the root's .env, so the updater (scripts\update-swap.ps1)
    and start-servers.bat act on this install's service and no other.

    -InstallPath is the root, or <root>\current, or <root>\versions\<version>;
    by default the root of the version this script is in.

    A service of that name that runs from ANOTHER install is never stopped,
    replaced or removed: this refuses and changes nothing.

    Run from an administrator terminal: setup-service.bat (which runs this), or
        powershell -ExecutionPolicy Bypass -File scripts\setup-service.ps1 -ServiceName ClarityServer-dev

.NOTES
    -SelfTest checks this script's logic in a scratch folder, with WinSW and the
    Windows service list stood in for: nothing is registered, started or stopped.
#>
param(
    [string]$InstallPath = '',
    [string]$ServiceName = '',
    # The account the service runs as, and its profile (where the server keeps
    # its access file and certificates). Default: the account running this. The
    # installer passes a moved server's own account (install.ps1 Get-ServerAccount).
    [string]$UserName = '',
    [string]$UserProfile = '',
    [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'
if (-not $InstallPath) { $InstallPath = Split-Path -Parent $PSScriptRoot }

# WinSW is downloaded on demand, not shipped: the package stays ~5 MB smaller,
# and most people never run Clarity as a service. It is kept as bin\ClarityServer.exe
# in the version folder and copied to <root>\<name>.exe for the service. The download carries on
# after a dropped connection, and is checked against its SHA-256 (Save-Download).
$WinSWUrl = 'https://github.com/winsw/winsw/releases/download/v3.0.0-alpha.11/WinSW-x64.exe'
# SHA-256 of that file (18,286,774 bytes). The release publishes no digest; this
# is from two downloads (release URL and API asset) that matched, whose embedded
# build commit is the tag's. A download that does not match is refused, and a
# copy already in bin\ is checked before it is used.
$WinSWSha256 = 'A2DAA6A33A9C2B791AE31D9092E7935C339D1E03E89BFB747618CE2F4E819E20'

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


# --- the install's service name -----------------------------------------------
#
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

function Test-ServiceName {
    param([string]$Name)
    return ($Name -cmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$')
}

# The executable from a service's PathName (quoted or not, maybe with arguments).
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

# Is the file inside the install folder? (The separator matters: C:\Clarity
# is a prefix of C:\Clarity-dev.)
function Test-PathInInstall {
    param([string]$ExePath, [string]$Root)
    if (-not $ExePath -or -not $Root) { return $false }
    $sep = [IO.Path]::DirectorySeparatorChar
    return $ExePath.StartsWith($Root.TrimEnd($sep) + $sep, [StringComparison]::OrdinalIgnoreCase)
}

# The registered Windows service of that name, or $null.
function Get-ServiceByName {
    param([string]$Name)
    return (Get-CimInstance Win32_Service -Filter "Name='$Name'" -ErrorAction SilentlyContinue | Select-Object -First 1)
}

# WinSW, run on one of its verbs (install, uninstall, start, stop). Its exit code.
function Invoke-WinSW {
    param([string]$Exe, [string]$Verb)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $Exe $Verb 2>&1 | ForEach-Object { Write-Host "  $_" } } finally { $ErrorActionPreference = $prev }
    return $LASTEXITCODE
}

# One setting in an .env: its line replaced, or added. Every other line as it was.
function Set-EnvSetting {
    param([string]$File, [string]$Name, [string]$Value)
    $lines = if (Test-Path -LiteralPath $File) { @(Get-Content -LiteralPath $File) } else { @() }
    $found = $false
    $out = foreach ($line in $lines) {
        if ($line -match "^\s*$([regex]::Escape($Name))\s*=") { if (-not $found) { "$Name=$Value" }; $found = $true } else { $line }
    }
    if (-not $found) { $out = @($out) + "$Name=$Value" }
    [IO.File]::WriteAllText($File, ((@($out) -join "`r`n") + "`r`n"), (New-Object Text.UTF8Encoding $false))
}

# The service definition, from the template. Values are XML-escaped: a PATH with
# an & in it made a definition WinSW could not read.
function New-ServiceDefinition {
    param([string]$TemplateText, [string]$Name, [string]$Install, [hashtable]$Account)
    $display = if ($Name -eq 'ClarityServer') { 'Clarity Server' } else { "Clarity Server ($Name)" }
    $values = @{
        SERVICE_NAME = $Name; DISPLAY_NAME = $display; INSTALL_PATH = $Install
        USERNAME = $Account.UserName; USERPROFILE = $Account.UserProfile; APPDATA = $Account.AppData
        LOCALAPPDATA = $Account.LocalAppData; PATH = $Account.Path
    }
    $t = $TemplateText
    foreach ($k in $values.Keys) { $t = $t.Replace("{{$k}}", [Security.SecurityElement]::Escape("$($values[$k])")) }
    return $t
}

# --- set up -------------------------------------------------------------------

# The account a service definition names: this account's, or the one given -
# whose AppData folders are then the ones in its profile.
function Get-ServiceAccount {
    param([string]$UserName, [string]$UserProfile)
    if (-not $UserProfile -or $UserProfile -ieq $env:USERPROFILE) {
        return @{ UserName = $(if ($UserName) { $UserName } else { $env:USERNAME }); UserProfile = $env:USERPROFILE; AppData = $env:APPDATA; LocalAppData = $env:LOCALAPPDATA; Path = $env:PATH }
    }
    return @{ UserName = $UserName; UserProfile = $UserProfile; AppData = (Join-Path $UserProfile 'AppData\Roaming'); LocalAppData = (Join-Path $UserProfile 'AppData\Local'); Path = $env:PATH }
}

function Install-ClarityService {
    param([string]$Install, [string]$Name, [hashtable]$Account = (Get-ServiceAccount))
    $Install = Resolve-InstallRoot $Install
    $code = Join-Path $Install 'current'
    if (-not (Test-Path -LiteralPath (Join-Path $code 'clarity-server'))) { throw "No Clarity install at $Install" }
    if (-not $Name) { $Name = Get-InstallServiceName $Install }
    if (-not (Test-ServiceName $Name)) { throw "-ServiceName must be letters, digits, - or _ (up to 80), such as ClarityServer-dev" }
    $exe = Join-Path $Install "$Name.exe"

    # NEVER ANOTHER INSTALL'S SERVICE. Checked before anything is written or run.
    $existing = Get-ServiceByName $Name
    if ($existing) {
        $runs = Get-ExeFromCommandLine $existing.PathName
        if (-not (Test-PathInInstall -ExePath $runs -Root $Install)) {
            throw "The Windows service $Name belongs to another install: it runs $runs. Nothing was changed. Give this install its own name, for example: setup-service.bat -ServiceName $Name-2"
        }
    }

    $template = Join-Path $code 'bin\ClarityServer.xml.template'
    if (-not (Test-Path -LiteralPath $template)) { throw "bin\ClarityServer.xml.template is missing: this install is not complete" }

    Write-Host "Setting up $Install as the Windows service $Name"
    $winsw = Join-Path $code 'bin\ClarityServer.exe'
    if (-not (Test-Path -LiteralPath $winsw)) { Write-Host "  Downloading the service wrapper (WinSW, 18 MB)..." }
    Save-Download -Url $WinSWUrl -Path $winsw -Sha256 $WinSWSha256

    if (-not $Account.UserName) { throw "-UserProfile was given without -UserName: name the account the service runs as" }
    $xml = New-ServiceDefinition -TemplateText ([IO.File]::ReadAllText($template)) -Name $Name -Install $Install -Account $Account
    $xmlFile = Join-Path $Install "$Name.xml"

    # This install's own service, already there: stopped and removed, then set up again.
    if ($existing) {
        # A reinstall keeps the registration but not its files, and WinSW cannot
        # stop or remove a service without them (review M7): put back first.
        if (-not (Test-Path -LiteralPath $exe)) {
            Copy-Item -LiteralPath $winsw -Destination $exe -Force
            [IO.File]::WriteAllText($xmlFile, $xml, (New-Object Text.UTF8Encoding $false))
        }
        if ($existing.State -ne 'Stopped') {
            Write-Host "  Stopping $Name to update its files..."
            [void](Invoke-WinSW -Exe $exe -Verb 'stop')
            for ($i = 0; $i -lt 30 -and (Get-ServiceByName $Name).State -ne 'Stopped'; $i++) { Start-Sleep -Seconds 1 }
        }
        [void](Invoke-WinSW -Exe $exe -Verb 'uninstall')
        Write-Host "  [OK] The earlier $Name service was removed"
    }

    Copy-Item -LiteralPath $winsw -Destination $exe -Force
    [IO.File]::WriteAllText($xmlFile, $xml, (New-Object Text.UTF8Encoding $false))
    Set-EnvSetting -File (Join-Path $Install '.env') -Name 'CLARITY_SERVICE_NAME' -Value $Name
    New-Item -ItemType Directory -Path (Join-Path $Install 'logs') -Force | Out-Null
    Write-Host "  [OK] $Name.exe and $Name.xml written; the install's .env names $Name as its service"

    if ((Invoke-WinSW -Exe $exe -Verb 'install') -ne 0) { throw "Windows did not register the service $Name. Run this from an administrator terminal." }
    Write-Host "  [OK] Service $Name registered, to run as $($Account.UserName)"
    Write-Host "  $(Set-DelayedStart $Name)"
    if ((Invoke-WinSW -Exe $exe -Verb 'start') -ne 0) {
        Write-Host "  [WARN] $Name is registered but did not start. Its logs: $(Join-Path $Install "logs\$Name.*.log")" -ForegroundColor Yellow
        return $false
    }
    Write-Host "  [OK] Service $Name started"
    return $true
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

# --- self-test ----------------------------------------------------------------

function Invoke-SetupSelfTest {
    $script:fails = 0
    function Check { param([string]$Name, [bool]$Ok) if ($Ok) { Write-Host "PASS  $Name" } else { Write-Host "FAIL  $Name"; $script:fails++ } }

    # Stand-ins for Windows' service list and for WinSW, by name, in this scope:
    # nothing here can reach a real service.
    $script:services = @{}
    $script:calls = @()
    # Windows' record of how each service starts: a stand-in, so no real service's start is read or changed.
    $script:startTypes = @{}
    $script:scCalls = @()
    function Get-ItemProperty {
        param([string]$LiteralPath, $ErrorAction)
        $n = Split-Path -Leaf $LiteralPath
        if ($script:startTypes.ContainsKey($n)) { return $script:startTypes[$n] }
        if ($script:services.ContainsKey($n)) { return [pscustomobject]@{ Start = 2 } }
    }
    function sc.exe { $script:scCalls += "$($args -join ' ')"; $global:LASTEXITCODE = $script:scExit }
    $script:scExit = 0
    function Get-CimInstance {
        param([string]$ClassName, [string]$Filter, $ErrorAction)
        if ($Filter -match "^Name='([^']*)'$") { if ($script:services.ContainsKey($Matches[1])) { return $script:services[$Matches[1]] } }
    }
    function Invoke-WinSW {
        param([string]$Exe, [string]$Verb)
        if (-not (Test-Path -LiteralPath $Exe)) { throw "The term '$Exe' is not recognized as the name of a cmdlet, function, script file, or operable program." }
        $script:calls += "$Verb $Exe"
        $n = [IO.Path]::GetFileNameWithoutExtension($Exe)
        switch ($Verb) {
            'install' { $script:services[$n] = [pscustomobject]@{ Name = $n; PathName = "`"$Exe`""; State = 'Stopped' } }
            'start' { $script:services[$n].State = 'Running' }
            'stop' { $script:services[$n].State = 'Stopped' }
            'uninstall' { $script:services.Remove($n) }
        }
        return 0
    }
    function Write-Host { param($Object, $ForegroundColor) if ("$Object" -match '^(PASS|FAIL|SELFTEST)') { Microsoft.PowerShell.Utility\Write-Host $Object } }

    Check 'names: prod is ClarityServer, dev ClarityServer-dev, test ClarityServer-test, none ClarityServer' (((Get-DefaultServiceName 'prod') -ceq 'ClarityServer') -and ((Get-DefaultServiceName 'dev') -ceq 'ClarityServer-dev') -and ((Get-DefaultServiceName '"test"') -ceq 'ClarityServer-test') -and ((Get-DefaultServiceName '') -ceq 'ClarityServer'))
    Check 'names: a name that could reach another command is refused' ((Test-ServiceName 'ClarityServer-dev') -and -not (Test-ServiceName "x' OR Name='ClarityServer") -and -not (Test-ServiceName ''))

    Check 'wrapper: the download is pinned to a SHA-256' ($WinSWSha256 -match '^[0-9A-F]{64}$')

    # DELAYED AUTOMATIC START: only a service that starts automatically is changed, once; a failure is a [WARN] with the command.
    $script:startTypes = @{ 'Auto' = [pscustomobject]@{ Start = 2 }; 'Delayed' = [pscustomobject]@{ Start = 2; DelayedAutostart = 1 }; 'Manual' = [pscustomobject]@{ Start = 3 } }
    $said = @((Set-DelayedStart 'Gone'), (Set-DelayedStart 'Manual'), (Set-DelayedStart 'Delayed'))
    Check 'start: a service that is not there, starts by hand, or is already delayed is left as it is' ((($script:scCalls).Count -eq 0) -and ($said[0] -ceq 'No service Gone, so its start was not changed') -and ($said[1] -ceq 'Manual does not start automatically, so its start was left as it is') -and ($said[2] -ceq 'Delayed already starts after Windows has settled (delayed automatic start)'))
    # Strict, as update-swap.ps1 runs it: a value that is not there throws (issue #139).
    $said = & { Set-StrictMode -Version Latest; Set-DelayedStart 'Auto' }
    Check 'start: a service that starts automatically is set to delayed automatic start' ((($script:scCalls -join '|') -ceq 'config Auto start= delayed-auto') -and ($said -ceq 'Auto now starts after Windows has settled (delayed automatic start)'))
    $script:scExit = 5; $said = Set-DelayedStart 'Auto'; $script:scExit = 0
    Check 'start: when Windows refuses, it says so, with the command to run' ($said -ceq '[WARN] Auto was not set to delayed automatic start (sc.exe exit 5). In an administrator terminal: sc.exe config Auto start= delayed-auto')
    $script:startTypes = @{}; $script:scCalls = @()

    $t = Join-Path ([IO.Path]::GetTempPath()) ('setup-service-selftest-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $realTemplate = Join-Path (Split-Path -Parent $PSScriptRoot) 'bin\ClarityServer.xml.template'
    $pinned = $WinSWSha256
    # An install root in the new layout: <root>\versions\0.8.22-beta and <root>\current naming it.
    function New-TestRoot {
        param([string]$Root, [switch]$Wrapper)
        $v = Join-Path $Root 'versions\0.8.22-beta'
        New-Item -ItemType Directory -Path (Join-Path $v 'clarity-server'), (Join-Path $v 'bin') -Force | Out-Null
        Copy-Item -LiteralPath $realTemplate -Destination (Join-Path $v 'bin\ClarityServer.xml.template')
        if ($Wrapper) { [IO.File]::WriteAllText((Join-Path $v 'bin\ClarityServer.exe'), 'winsw') }
        New-Item -ItemType Junction -Path (Join-Path $Root 'current') -Target $v | Out-Null
    }
    try {
        $prod = Join-Path $t 'Clarity'; $dev = Join-Path $t 'Clarity-dev'
        foreach ($i in $prod, $dev) { New-TestRoot $i -Wrapper }
        # The stand-in wrapper is the pinned one here, so nothing is downloaded.
        $script:WinSWSha256 = (Get-FileHash -LiteralPath (Join-Path $prod 'current\bin\ClarityServer.exe') -Algorithm SHA256).Hash

        # THE ROOT: found from current or a version folder; an old-layout install is refused.
        $r1 = Resolve-InstallRoot "$dev\current"; $r2 = Resolve-InstallRoot "$dev\versions\0.8.22-beta\"; $r3 = Resolve-InstallRoot $dev
        Check 'root: <root>, <root>\current and <root>\versions\<version> all give the root' (($r1 -eq $dev) -and ($r2 -eq $dev) -and ($r3 -eq $dev))
        $oldReal = Join-Path $t 'Old'; New-Item -ItemType Directory -Path (Join-Path $oldReal 'clarity-server') -Force | Out-Null
        $oldTarget = Join-Path $t 'Older-0.8.21-beta'; New-Item -ItemType Directory -Path (Join-Path $oldTarget 'clarity-server') -Force | Out-Null
        $oldLink = Join-Path $t 'Older'; New-Item -ItemType Junction -Path $oldLink -Target $oldTarget | Out-Null
        $said = foreach ($p in $oldReal, $oldLink) { try { Resolve-InstallRoot $p } catch { $_.Exception.Message } }
        Check 'root: an install in the old layout (a real folder, or a junction) is refused with the one line' ((@($said).Count -eq 2) -and ($said[0] -ceq "$oldReal is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.") -and ($said[1] -ceq "$oldLink is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed."))
        $err = ''; try { $null = Install-ClarityService -Install $oldReal -Name '' } catch { $err = $_.Exception.Message }
        Check 'root: setting up an old-layout install writes nothing' (($err -like '*is in the old layout*') -and -not (Test-Path (Join-Path $oldReal 'ClarityServer.exe')) -and -not (Test-Path (Join-Path $oldReal '.env')))
        [IO.Directory]::Delete($oldLink, $false)
        [IO.File]::WriteAllText((Join-Path $prod '.env'), "SERVER_PORT=3001`r`n")
        [IO.File]::WriteAllText((Join-Path $dev '.env'), "SERVER_PORT=3008`r`nCLARITY_ROLE=dev`r`nCLARITY_SERVER_ID=workstation-dev-ab2c`r`n")
        Check 'names: an install that names none is its role''s (prod for one from before)' (((Get-InstallServiceName $prod) -ceq 'ClarityServer') -and ((Get-InstallServiceName $dev) -ceq 'ClarityServer-dev'))

        # Production's service, as a machine has it today.
        $script:services['ClarityServer'] = [pscustomobject]@{ Name = 'ClarityServer'; PathName = "`"$prod\ClarityServer.exe`""; State = 'Running' }

        $ok = Install-ClarityService -Install $dev -Name ''
        $xml = [IO.File]::ReadAllText((Join-Path $dev 'ClarityServer-dev.xml'))
        Check 'dev: set up as ClarityServer-dev, its files named for it, at the root and not in the version' ($ok -and (Test-Path (Join-Path $dev 'ClarityServer-dev.exe')) -and -not (Test-Path (Join-Path $dev 'ClarityServer.exe')) -and -not (Test-Path (Join-Path $dev 'ClarityServer.xml')) -and -not (Test-Path (Join-Path $dev 'current\ClarityServer-dev.exe')) -and -not (Test-Path (Join-Path $dev 'current\ClarityServer-dev.xml')))
        Check 'dev: the definition names the service, runs <root>\current and logs to <root>\logs' (($xml -match '<id>ClarityServer-dev</id>') -and ($xml -match '<name>Clarity Server \(ClarityServer-dev\)</name>') -and $xml.Contains("<executable>$dev\current\start-servers.bat</executable>") -and $xml.Contains("<workingdirectory>$dev\current</workingdirectory>") -and $xml.Contains("<logpath>$dev\logs</logpath>") -and (Test-Path (Join-Path $dev 'logs')) -and -not ($xml -match '\{\{'))
        $envAfter = @(Get-Content -LiteralPath (Join-Path $dev '.env'))
        Check 'dev: the .env records the service name and keeps every other line' ((($envAfter -join '|') -ceq 'SERVER_PORT=3008|CLARITY_ROLE=dev|CLARITY_SERVER_ID=workstation-dev-ab2c|CLARITY_SERVICE_NAME=ClarityServer-dev') -and ((Get-InstallServiceName $dev) -ceq 'ClarityServer-dev'))
        Check 'dev: WinSW is run only on the dev install''s own file' ((($script:calls -join '|') -ceq "install $dev\ClarityServer-dev.exe|start $dev\ClarityServer-dev.exe") -and ($script:services['ClarityServer'].State -eq 'Running'))
        Check 'start: the new service starts after Windows has settled (delayed automatic start)' ((($script:scCalls -join '|') -ceq 'config ClarityServer-dev start= delayed-auto'))

        $script:calls = @()
        $ok = Install-ClarityService -Install $dev -Name ''
        Check 'dev again: its own running service is stopped, removed and set up again, and production is untouched' ($ok -and (($script:calls -join '|') -ceq "stop $dev\ClarityServer-dev.exe|uninstall $dev\ClarityServer-dev.exe|install $dev\ClarityServer-dev.exe|start $dev\ClarityServer-dev.exe") -and ($script:services['ClarityServer'].State -eq 'Running'))

        # A reinstall: the registration is there, its files are not (review M7).
        Remove-Item -LiteralPath (Join-Path $dev 'ClarityServer-dev.exe'), (Join-Path $dev 'ClarityServer-dev.xml')
        $script:calls = @()
        $ok = Install-ClarityService -Install $dev -Name ''
        Check 'after a reinstall: its registration is stopped, removed and set up again, though its files had gone' ($ok -and (($script:calls -join '|') -ceq "stop $dev\ClarityServer-dev.exe|uninstall $dev\ClarityServer-dev.exe|install $dev\ClarityServer-dev.exe|start $dev\ClarityServer-dev.exe") -and (Test-Path (Join-Path $dev 'ClarityServer-dev.xml')) -and ($script:services['ClarityServer'].State -eq 'Running'))

        # A moved server's own account (install.ps1 passes it): the definition runs
        # the service with that account's profile, where its access file is.
        $ok = Install-ClarityService -Install $dev -Name '' -Account (Get-ServiceAccount -UserName 'example-user' -UserProfile 'C:\Users\example-user')
        $xml = [IO.File]::ReadAllText((Join-Path $dev 'ClarityServer-dev.xml'))
        Check 'account: a service set up for another account runs with that account''s profile' ($ok -and $xml.Contains('<user>example-user</user>') -and $xml.Contains('<env name="USERPROFILE" value="C:\Users\example-user"/>') -and $xml.Contains('<env name="APPDATA" value="C:\Users\example-user\AppData\Roaming"/>') -and $xml.Contains('<env name="LOCALAPPDATA" value="C:\Users\example-user\AppData\Local"/>'))
        $mine = Get-ServiceAccount
        Check 'account: by default, the account running the setup' (($mine.UserName -eq $env:USERNAME) -and ($mine.UserProfile -eq $env:USERPROFILE) -and ($mine.AppData -eq $env:APPDATA))

        # Asked to take production's name: refused before anything is written or run.
        $script:calls = @()
        $before = [IO.File]::ReadAllText((Join-Path $dev '.env'))
        $err = ''; try { $null = Install-ClarityService -Install $dev -Name 'ClarityServer' } catch { $err = $_.Exception.Message }
        Check 'refused: a service of that name that runs from another install is never stopped, removed or replaced' (($err -like "The Windows service ClarityServer belongs to another install: it runs $prod\ClarityServer.exe*") -and ($script:calls.Count -eq 0) -and ($script:services['ClarityServer'].State -eq 'Running') -and ($script:services['ClarityServer'].PathName -eq "`"$prod\ClarityServer.exe`""))
        Check 'refused: nothing in the install was written' ((-not (Test-Path (Join-Path $dev 'ClarityServer.exe'))) -and (-not (Test-Path (Join-Path $dev 'ClarityServer.xml'))) -and ([IO.File]::ReadAllText((Join-Path $dev '.env')) -ceq $before))

        $err = ''; try { $null = Install-ClarityService -Install $dev -Name 'bad name' } catch { $err = $_.Exception.Message }
        Check 'refused: a -ServiceName Windows would not take' (($err -like '-ServiceName must be*') -and ($script:calls.Count -eq 0))

        # THE SERVICE WRAPPER'S DOWNLOAD (a laptop over a train's connection):
        # from a server on this computer's loopback (download-testserver.ps1) that
        # drops part-way, it carries on from where it stopped and the setup goes on;
        # one that is not there, or does not match the pinned SHA-256, stops the
        # setup before anything is registered.
        . (Join-Path $PSScriptRoot 'download-testserver.ps1')
        $wrapper = Join-Path $t 'WinSW-x64.exe'
        $blob = New-Object byte[] 200000; (New-Object Random 290).NextBytes($blob); [IO.File]::WriteAllBytes($wrapper, $blob)
        $srv = Start-DownloadTestServer -Routes @{ '/WinSW-x64.exe' = @{ File = $wrapper; Drops = 1; Range = $true } }
        $savedUrl = $WinSWUrl; $savedSum = $WinSWSha256
        try {
            $fresh = Join-Path $t 'Clarity-fresh'
            New-TestRoot $fresh
            [IO.File]::WriteAllText((Join-Path $fresh '.env'), "SERVER_PORT=3018`r`nCLARITY_ROLE=test`r`n")
            $script:WinSWUrl = "$($srv.Url)/WinSW-x64.exe"
            $script:WinSWSha256 = (Get-FileHash -LiteralPath $wrapper -Algorithm SHA256).Hash
            $script:calls = @()
            $ok = Install-ClarityService -Install $fresh -Name ''
            Check 'wrapper: a download whose connection dropped carries on from where it stopped, and the setup goes on' ($ok -and (($srv.Log -join '|') -eq '/WinSW-x64.exe|/WinSW-x64.exe 100000') -and ((Get-FileHash -LiteralPath (Join-Path $fresh 'ClarityServer-test.exe') -Algorithm SHA256).Hash -eq $script:WinSWSha256) -and (($script:calls -join '|') -ceq "install $fresh\ClarityServer-test.exe|start $fresh\ClarityServer-test.exe"))

            $other = Join-Path $t 'Clarity-other'
            New-TestRoot $other
            [IO.File]::WriteAllText((Join-Path $other '.env'), "SERVER_PORT=3019`r`nCLARITY_ROLE=dev`r`nCLARITY_SERVICE_NAME=ClarityServer-other`r`n")
            $script:WinSWSha256 = ('0' * 64)
            $script:calls = @()
            $err = ''; try { $null = Install-ClarityService -Install $other -Name '' } catch { $err = $_.Exception.Message }
            Check 'wrapper: a download that does not match the pinned SHA-256 is refused, and nothing is registered' (($err -eq 'The download does not match its published fingerprint, so it was not installed.') -and ($script:calls.Count -eq 0) -and -not (Test-Path (Join-Path $other 'current\bin\ClarityServer.exe')) -and -not (Test-Path (Join-Path $other 'ClarityServer-other.exe')))
            $script:WinSWUrl = "$($srv.Url)/no-such-file.exe"; $script:WinSWSha256 = ''
            $srv.Log.Clear()
            $err = ''; try { $null = Install-ClarityService -Install $other -Name '' } catch { $err = $_.Exception.Message }
            Check 'wrapper: one that is not there stops the setup at once, and nothing is registered' (($err -like '*no-such-file.exe answered HTTP 404') -and ($srv.Log.Count -eq 1) -and ($script:calls.Count -eq 0))
        } finally {
            $script:WinSWUrl = $savedUrl; $script:WinSWSha256 = $savedSum
            Stop-DownloadTestServer $srv
        }

        $amp = New-ServiceDefinition -TemplateText '<env name="PATH" value="{{PATH}}"/><id>{{SERVICE_NAME}}</id><name>{{DISPLAY_NAME}}</name>' -Name 'ClarityServer' -Install 'C:\x' -Account @{ Path = 'C:\a&b;C:\c' }
        Check 'definition: production keeps its name, and a PATH with & in it stays readable XML' ($amp -ceq '<env name="PATH" value="C:\a&amp;b;C:\c"/><id>ClarityServer</id><name>Clarity Server</name>')

        # THE PORTS A SERVICE STARTS ON, AND WHAT IT MAY STOP (2026-11-21: a dev
        # service started on 3001 and killed production). start-servers.bat
        # decides both through scripts\server-ports.ps1, checked here with the
        # port list and the process stop stood in for.
        . (Join-Path $PSScriptRoot 'server-ports.ps1')
        $script:listeners = @{}; $script:procs = @{}; $script:stopped = @()
        function Get-PortListener { param([int]$Port) if ($Port -eq -1) { return @('stand-in') }; if ($script:listeners.ContainsKey($Port)) { return @($script:listeners[$Port]) }; return @() }
        function Get-ProcessById { param([int]$Id) if ($Id -eq -1) { return 'stand-in' }; return $script:procs[$Id] }
        function Stop-ListenerProcess { param([int]$Id) $script:stopped += $Id }
        Stop-ListenerProcess -Id -1
        $standIn = ((@(Get-PortListener -Port -1) -join '') -ceq 'stand-in') -and ((Get-ProcessById -Id -1) -ceq 'stand-in') -and (($script:stopped -join ',') -ceq '-1')
        Check 'ports: the stand-ins for the port list and for stopping a process are in place' $standIn
        if ($standIn) {
            $script:stopped = @()
            $p = Get-StartPorts -Install $dev -EnvServerPort '' -EnvHttpsPort '' -EnvRole ''
            Check 'ports: a dev install whose .env says 3008 starts on 3008' (($p.Server -eq 3008) -and ($p.Https -eq 3408) -and -not $p.Refusal)
            $noPort = Join-Path $t 'Clarity-noport'; New-Item -ItemType Directory -Path $noPort -Force | Out-Null
            [IO.File]::WriteAllText((Join-Path $noPort '.env'), "CLARITY_ROLE=dev`r`n")
            $byRole = Get-StartPorts -Install $noPort -EnvServerPort '' -EnvHttpsPort '' -EnvRole 'dev'
            [IO.File]::WriteAllText((Join-Path $noPort '.env'), "CLARITY_SERVICE_NAME=ClarityServer-dev`r`n")
            $byName = Get-StartPorts -Install $noPort -EnvServerPort '' -EnvHttpsPort '' -EnvRole 'prod'
            Check 'ports: a dev install with no port of its own refuses, by its role or its service''s name, and never takes 3001' (($byRole.Server -eq 0) -and ($byRole.Refusal -like 'This install is not production (its role is dev)*') -and ($byName.Server -eq 0) -and ($byName.Refusal -like 'This install is not production (its service is ClarityServer-dev)*'))
            [IO.File]::WriteAllText((Join-Path $prod '.env'), "PROJECTS_ROOT=C:\p`r`n")
            $p = Get-StartPorts -Install $prod -EnvServerPort '' -EnvHttpsPort '' -EnvRole 'prod'
            $given = Get-StartPorts -Install $noPort -EnvServerPort '3005' -EnvHttpsPort '' -EnvRole 'dev'
            Check 'ports: production with no port starts on 3001/3401; a port in the environment wins' (($p.Server -eq 3001) -and ($p.Https -eq 3401) -and -not $p.Refusal -and ($given.Server -eq 3005) -and ($given.Https -eq 3405))

            # Production's server listening on dev's port, and dev's on production's:
            # neither is the other's to stop (C:\...\Clarity is a prefix of Clarity-dev).
            $script:listeners = @{ 3008 = 500; 3001 = 700 }
            $script:procs = @{
                500 = [pscustomobject]@{ Name = 'node.exe'; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = "node `"$prod\clarity-server\lib\server.js`"" }
                700 = [pscustomobject]@{ Name = 'node.exe'; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = "node `"$dev\clarity-server\lib\server.js`"" }
            }
            $foreign = Clear-StartPorts -Ports @(3008, 3408) -Install $dev
            $foreignProd = Clear-StartPorts -Ports @(3001, 3401) -Install $prod
            Check 'ports: a listener from another install''s folder is named, refused and never stopped' (($foreign -like "Port 3008 is in use by node.exe (process 500): node `"$prod\clarity-server\lib\server.js`" - not this install's server*") -and ($foreignProd -like 'Port 3001 is in use by node.exe (process 700)*') -and ($script:stopped.Count -eq 0))
            $script:listeners = @{ 3408 = 800 }; $script:procs = @{}
            $unknown = Clear-StartPorts -Ports @(3008, 3408) -Install $dev
            Check 'ports: a listener whose process cannot be seen is refused and never stopped' (($unknown -like 'Port 3408 is in use by process 800 - not this install''s server*') -and ($script:stopped.Count -eq 0))
            $script:listeners = @{ 3008 = 600; 3408 = 600 }
            $script:procs = @{ 600 = [pscustomobject]@{ Name = 'node.exe'; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = "node `"$dev\clarity-server\lib\server.js`"" } }
            $freed = Clear-StartPorts -Ports @(3008, 3408) -Install $dev
            Check 'ports: this install''s own earlier server is stopped, so a crashed service recovers' (($freed -eq '') -and (($script:stopped -join ',') -ceq '600'))

            # stop-clarity.bat (issue #57): this install's own server is stopped; anything else is named and left running.
            $script:stopped = @(); $script:listeners = @{ 3008 = 600; 3408 = 600 }
            $said = Stop-OwnServer -Ports @(3008, 3408) -Install $dev
            Check 'stop: this install''s own server is stopped, once, and that is said' ((($said -join '|') -ceq 'Clarity on port 3008 was stopped.') -and (($script:stopped -join ',') -ceq '600'))
            $script:stopped = @(); $script:listeners = @{ 3008 = 500 }
            $script:procs = @{ 500 = [pscustomobject]@{ Name = 'node.exe'; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = "node `"$prod\clarity-server\lib\server.js`"" } }
            $said = Stop-OwnServer -Ports @(3008, 3408) -Install $dev
            Check 'stop: another install''s server on the port is named and never stopped' ((($said -join '|') -ceq 'Clarity is not running on port 3008.|Port 3008 is used by node.exe (process 500), not this install''s Clarity, so it was left running.') -and ($script:stopped.Count -eq 0))
            $script:listeners = @{}
            Check 'stop: nothing running says so, and stops nothing' ((((Stop-OwnServer -Ports @(3008, 3408) -Install $dev) -join '|') -ceq 'Clarity is not running on port 3008.') -and ($script:stopped.Count -eq 0))
        }
    } finally {
        $script:WinSWSha256 = $pinned
        if (Test-Path -LiteralPath $t) { $null = & cmd.exe /c rmdir /s /q $t }
    }

    # start-servers.bat stops a process only through scripts\server-ports.ps1 (or
    # the frontend it recorded, by its PID and command line): never by port.
    $bat = @(Get-Content -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) 'start-servers.bat'))
    Check 'ports: start-servers.bat kills nothing by port' ((@($bat | Where-Object { $_ -match '(?i)netstat|Get-NetTCPConnection' }).Count -eq 0) -and (@($bat | Where-Object { $_ -match '(?i)taskkill' -and $_ -notmatch 'CommandLine -like' }).Count -eq 0) -and (@($bat | Where-Object { $_ -match 'server-ports\.ps1' -and $_ -match '^\s*for /f' }).Count -eq 1))

    if ($script:fails -eq 0) { Write-Host 'SELFTEST PASS'; return 0 }
    Write-Host "SELFTEST FAIL ($($script:fails) failed)"
    return 1
}

if ($SelfTest) { exit (Invoke-SetupSelfTest) }

try {
    if (-not (Install-ClarityService -Install $InstallPath -Name $ServiceName -Account (Get-ServiceAccount -UserName $UserName -UserProfile $UserProfile))) { exit 1 }
    $name = Get-InstallServiceName (Resolve-InstallRoot $InstallPath)
    Write-Host ""
    Write-Host "Clarity runs as the Windows service $name, and starts when this computer starts." -ForegroundColor Green
    Write-Host "  start-servers.bat service --status   Is it running?"
    Write-Host "  start-servers.bat service --stop     Stop it"
    Write-Host "  start-servers.bat service --start    Start it"
    exit 0
} catch {
    Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

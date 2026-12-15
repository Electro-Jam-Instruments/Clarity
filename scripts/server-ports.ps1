<#
.SYNOPSIS
    The ports a Clarity start uses, and what may be freed for it.

.DESCRIPTION
    start-servers.bat runs this before every server start (service, local, dev
    and test), and only through it does the launcher learn its ports or stop a
    process. On success it prints "<http port> <https port>" and nothing else on
    standard output; otherwise it says why on standard error and exits 1.

    THE PORTS. Taken from, in order: the environment (a service definition's
    <env>, or the launcher's own mode), the install's .env (-EnvFile: the
    install root's, <root>\.env; by default <Install>\.env), and only then the
    production default 3001/3401. An install that is not production - its role
    (CLARITY_ROLE) or its service name (CLARITY_SERVICE_NAME) says dev, test or
    anything but prod - never takes the production default: with no port of its
    own it refuses to start. (2026-11-21: a ClarityServer-dev service, whose
    definition names no port, started on 3001 and killed production.)

    WHAT MAY BE STOPPED. Nothing kills a listener it cannot prove is its own
    (2026-10-18: an install's start-servers.bat killed production on 3001). A
    process listening on one of the ports is stopped only when its executable is
    inside this install, or its command line runs this install's
    clarity-server\lib\server.js - an earlier run of this same install, left
    behind by a crash. Anything else holding a port is named, nothing is
    stopped, and the start is refused.

    -Stop (start-servers.bat stop, stop-clarity.bat): stops this install's own
    server on its ports, by the same rule, and says what it did. A process that
    is not this install's server is named and left running.

    Dot-sourced with no -Install, it only defines its functions (the setup
    self-test, scripts\setup-service.ps1 -SelfTest, checks them with stand-ins
    for the port list and for stopping a process).
#>
param([string]$Install = '', [string]$EnvFile = '', [switch]$Stop)

# One setting's value from an .env file, or ''.
function Get-EnvFileValue {
    param([string]$File, [string]$Name)
    if (-not (Test-Path -LiteralPath $File)) { return '' }
    foreach ($line in Get-Content -LiteralPath $File) {
        if ($line -match "^\s*$([regex]::Escape($Name))\s*=\s*(.*?)\s*$") { return $Matches[1].Trim('"', "'") }
    }
    return ''
}

# Is this install production? Its role says so (or says nothing), and its
# service, if it names one, is production's ClarityServer.
function Test-ProductionInstall {
    param([string]$Role, [string]$ServiceName)
    $r = "$Role".Trim().Trim('"', "'").ToLower()
    return (($r -in @('', 'prod', 'production')) -and ("$ServiceName" -in @('', 'ClarityServer')))
}

# The ports this start uses: @{ Server; Https; Refusal }. Refusal is '' or the
# line to say instead of starting.
function Get-StartPorts {
    param([string]$Install, [string]$EnvServerPort, [string]$EnvHttpsPort, [string]$EnvRole, [string]$EnvFile = '')
    $envFile = if ($EnvFile) { $EnvFile } else { Join-Path $Install '.env' }
    $server = if ($EnvServerPort) { $EnvServerPort } else { Get-EnvFileValue $envFile 'SERVER_PORT' }
    $https = if ($EnvHttpsPort) { $EnvHttpsPort } else { Get-EnvFileValue $envFile 'HTTPS_PORT' }
    if (-not $server) {
        $role = if ($EnvRole) { $EnvRole } else { Get-EnvFileValue $envFile 'CLARITY_ROLE' }
        $service = Get-EnvFileValue $envFile 'CLARITY_SERVICE_NAME'
        if (-not (Test-ProductionInstall -Role $role -ServiceName $service)) {
            $what = if ($service -and $service -ne 'ClarityServer') { "its service is $service" } else { "its role is $role" }
            return @{ Server = 0; Https = 0; Refusal = "This install is not production ($what), and its .env names no SERVER_PORT, so it was not started: 3001 is production's port. Add SERVER_PORT=<port> (and HTTPS_PORT) to $envFile." }
        }
        $server = '3001'
        if (-not $https) { $https = '3401' }
    }
    if ("$server" -notmatch '^\d{1,5}$') { return @{ Server = 0; Https = 0; Refusal = "SERVER_PORT is not a port ('$server'), so Clarity was not started." } }
    if (-not $https) { $https = "$([int]$server + 400)" }
    if ("$https" -notmatch '^\d{1,5}$') { return @{ Server = 0; Https = 0; Refusal = "HTTPS_PORT is not a port ('$https'), so Clarity was not started." } }
    return @{ Server = [int]$server; Https = [int]$https; Refusal = '' }
}

# Is the file inside the install folder? (The separator matters: C:\Clarity
# is a prefix of C:\Clarity-dev.)
function Test-PathInInstall {
    param([string]$ExePath, [string]$Root)
    if (-not $ExePath -or -not $Root) { return $false }
    $sep = [IO.Path]::DirectorySeparatorChar
    return $ExePath.StartsWith($Root.TrimEnd($sep) + $sep, [StringComparison]::OrdinalIgnoreCase)
}

# Is this process this install's own server? Its executable is in the install,
# or its command line runs the install's clarity-server\lib\server.js (which is
# how start-servers.bat starts it). Unknown - no process, or a command line
# Windows will not show - is never "own".
function Test-OwnServerProcess {
    param($Process, [string]$Install)
    if (-not $Process) { return $false }
    if (Test-PathInInstall -ExePath "$($Process.ExecutablePath)" -Root $Install) { return $true }
    $script = [regex]::Escape((Join-Path $Install.TrimEnd('\') 'clarity-server\lib\server.js'))
    return ("$($Process.CommandLine)" -match "(?i)(^|[\s`"])$script(`"|\s|$)")
}

# The processes listening on a TCP port, by id.
function Get-PortListener {
    param([int]$Port)
    return @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)
}

function Get-ProcessById {
    param([int]$Id)
    return (Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -ErrorAction SilentlyContinue | Select-Object -First 1)
}

function Stop-ListenerProcess {
    param([int]$Id)
    $null = & taskkill.exe /pid $Id /f 2>&1
}

# Free the ports for this install: '' when they are free (this install's own
# earlier server stopped), else the refusal - and then nothing was stopped.
function Clear-StartPorts {
    param([int[]]$Ports, [string]$Install)
    $own = [ordered]@{}
    foreach ($port in $Ports) {
        foreach ($id in (Get-PortListener -Port $port)) {
            $p = Get-ProcessById -Id $id
            if (Test-OwnServerProcess -Process $p -Install $Install) { $own["$id"] = @($own["$id"] | Where-Object { $_ }) + $port; continue }
            $what = if ($p) { "$($p.Name) (process $id): $(if ($p.CommandLine) { $p.CommandLine } else { $p.ExecutablePath })" } else { "process $id" }
            return "Port $port is in use by $what - not this install's server, so it was left running and Clarity was not started. Free the port, or give this install another one (SERVER_PORT in its .env)."
        }
    }
    foreach ($id in $own.Keys) {
        [Console]::Error.WriteLine("Stopping this install's earlier server on $(if (@($own[$id]).Count -gt 1) { 'ports' } else { 'port' }) $($own[$id] -join ' and ') (process $id)")
        Stop-ListenerProcess -Id ([int]$id)
    }
    return ''
}

# Stop this install's own server on its ports: the lines that say what was
# done. Only a listener proven to be this install's server is stopped.
function Stop-OwnServer {
    param([int[]]$Ports, [string]$Install)
    $own = [ordered]@{}; $lines = @()
    foreach ($port in $Ports) {
        foreach ($id in (Get-PortListener -Port $port)) {
            $p = Get-ProcessById -Id $id
            if (Test-OwnServerProcess -Process $p -Install $Install) { $own["$id"] = $true; continue }
            $what = if ($p) { "$($p.Name) (process $id)" } else { "process $id" }
            $lines += "Port $port is used by $what, not this install's Clarity, so it was left running."
        }
    }
    foreach ($id in $own.Keys) { Stop-ListenerProcess -Id ([int]$id) }
    $first = if ($own.Count) { "Clarity on port $($Ports[0]) was stopped." } else { "Clarity is not running on port $($Ports[0])." }
    return , (@($first) + $lines)
}

if ($Install) {
    $Install = $Install.TrimEnd('\')
    $ports = Get-StartPorts -Install $Install -EnvFile $EnvFile -EnvServerPort $env:SERVER_PORT -EnvHttpsPort $env:HTTPS_PORT -EnvRole $env:CLARITY_ROLE
    if ($ports.Refusal) { [Console]::Error.WriteLine("[ERROR] $($ports.Refusal)"); exit 1 }
    if ($Stop) {
        foreach ($line in (Stop-OwnServer -Ports @($ports.Server, $ports.Https) -Install $Install)) { Write-Output $line }
        exit 0
    }
    $refusal = Clear-StartPorts -Ports @($ports.Server, $ports.Https) -Install $Install
    if ($refusal) { [Console]::Error.WriteLine("[ERROR] $refusal"); exit 1 }
    Write-Output "$($ports.Server) $($ports.Https)"
    exit 0
}

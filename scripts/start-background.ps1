<#
.SYNOPSIS
    Starts Clarity in the background, for start-servers.bat's default mode.

.DESCRIPTION
    Started from a person's window (start-clarity.bat), Clarity runs in the
    background: hidden, its output in the log folder. This waits until its own
    /health answers on its port (or it exits), says one line, and returns, so
    the window is the person's again. Everything else - its ports, its .env,
    its role - start-servers.bat has already set in the environment.

    By its full path (node "<install>\clarity-server\lib\server.js"), so
    scripts\server-ports.ps1 can tell it is this install's own server.
#>
param(
    [Parameter(Mandatory)][string]$Install,
    [Parameter(Mandatory)][int]$Port,
    [Parameter(Mandatory)][string]$LogDir
)

$server = Join-Path $Install 'clarity-server\lib\server.js'
# How to stop it: the install's stop-clarity.bat when there is one (<root>\current
# is where an install runs from), else this folder's start-servers.bat stop.
$rootStop = Join-Path (Split-Path -Parent $Install) 'stop-clarity.bat'
$stopCommand = if ((Split-Path -Leaf $Install) -eq 'current' -and (Test-Path -LiteralPath $rootStop)) { $rootStop } else { "`"$(Join-Path $Install 'start-servers.bat')`" stop" }
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$log = Join-Path $LogDir 'clarity-start.log'
# Through cmd, so its output goes to the log by cmd's own redirection, and the
# server holds none of this window's handles.
$proc = Start-Process -FilePath 'cmd.exe' -ArgumentList "/d /c node `"$server`" > `"$log`" 2>&1" -WorkingDirectory (Join-Path $Install 'clarity-server') -WindowStyle Hidden -PassThru

# Up when its own /health answers; the process ending first means it failed.
$health = $null
for ($i = 0; $i -lt 120 -and -not $health -and -not $proc.HasExited; $i++) {
    try {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2
        if ($h.service -eq 'clarity-server') { $health = $h }
    } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $health) {
    $last = if (Test-Path -LiteralPath $log) { @(Get-Content -LiteralPath $log -Tail 3) -join "`n" } else { '' }
    [Console]::Error.WriteLine("[ERROR] Clarity did not start. See $log`n$last")
    exit 1
}
Write-Output "Clarity $($health.version) is running in the background on http://localhost:$Port. To stop it, run: $stopCommand"
exit 0

<#
.SYNOPSIS
    Writes start-clarity.bat and stop-clarity.bat at the top of an install.

.DESCRIPTION
    So a person never goes into <root>\current: the two run current's
    start-servers.bat, which starts Clarity in the background or stops it.
    Through current, so they never change from version to version. Written by
    the installer and by each update (scripts\update-swap.ps1).
#>
param([Parameter(Mandatory)][string]$Root)

$files = [ordered]@{
    'start-clarity.bat' = "@echo off`r`nREM Starts Clarity in the background: the version <root>\current names.`r`ncall `"%~dp0current\start-servers.bat`" %*`r`n"
    'stop-clarity.bat'  = "@echo off`r`nREM Stops this install's Clarity.`r`ncall `"%~dp0current\start-servers.bat`" stop`r`n"
}
foreach ($name in $files.Keys) {
    [IO.File]::WriteAllText((Join-Path $Root $name), $files[$name], (New-Object Text.ASCIIEncoding))
}

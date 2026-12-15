<#
.SYNOPSIS
    TEST ONLY: a loopback web server for the download self-tests.

.DESCRIPTION
    The installer, the service setup and the updater download through Save-Download,
    which carries on after a dropped connection. Their self-tests (-SelfTest) prove
    it here, with no real network: a server on 127.0.0.1, on a port Windows picks
    (never one a Clarity server uses), that serves local files and can drop the
    connection part-way.

        . scripts\download-testserver.ps1
        $site = Start-DownloadTestServer -Routes @{ '/winsw.exe' = @{ File = 'C:\x\winsw.exe'; Drops = 1; Range = $true } }
        Save-Download -Url "$($site.Url)/winsw.exe" ...
        $site.Log        # each request: '<path> <first byte asked for, or nothing>'
        Stop-DownloadTestServer $site

    A route: File (what it serves), Drops (how many of its first answers end
    half-way through, with the connection closed), Range (does it honour HTTP
    Range; without it every answer is the whole file). Any other path answers 404.
#>

function Start-DownloadTestServer {
    param([hashtable]$Routes)
    $listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $site = [pscustomobject]@{
        Url      = "http://127.0.0.1:$(([Net.IPEndPoint]$listener.LocalEndpoint).Port)"
        Routes   = [hashtable]::Synchronized(@{})
        Log      = [Collections.ArrayList]::Synchronized((New-Object Collections.ArrayList))
        Listener = $listener
        Shell    = $null
        Handle   = $null
    }
    foreach ($k in $Routes.Keys) {
        $r = $Routes[$k]
        $site.Routes[$k] = [pscustomobject]@{ File = $r.File; Drops = [int]$r.Drops; Range = [bool]$r.Range; Served = 0 }
    }
    $serve = {
        param($listener, $routes, $log)
        while ($true) {
            try { $client = $listener.AcceptTcpClient() } catch { break }   # stopped
            try {
                $stream = $client.GetStream()
                $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::ASCII)
                $first = $reader.ReadLine()
                $from = $null
                while ($line = $reader.ReadLine()) { if ($line -match '^Range:\s*bytes=(\d+)-') { $from = [long]$Matches[1] } }
                $path = @("$first" -split ' ')[1]
                [void]$log.Add(("$path $from").Trim())
                $route = $routes[$path]
                if (-not $route) {
                    $head = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 404 Not Found`r`nContent-Length: 0`r`nConnection: close`r`n`r`n")
                    $stream.Write($head, 0, $head.Length)
                    continue
                }
                $bytes = [IO.File]::ReadAllBytes($route.File)
                $route.Served++
                $start = 0L; $status = '200 OK'; $extra = ''
                if ($route.Range -and $null -ne $from) {
                    if ($from -ge $bytes.Length) {
                        $head = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 416 Range Not Satisfiable`r`nContent-Range: bytes */$($bytes.Length)`r`nContent-Length: 0`r`nConnection: close`r`n`r`n")
                        $stream.Write($head, 0, $head.Length)
                        continue
                    }
                    $start = $from; $status = '206 Partial Content'
                    $extra = "Content-Range: bytes $from-$($bytes.Length - 1)/$($bytes.Length)`r`n"
                }
                $length = $bytes.Length - $start
                $accept = if ($route.Range) { "Accept-Ranges: bytes`r`n" } else { '' }
                $head = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 $status`r`nContent-Type: application/octet-stream`r`nContent-Length: $length`r`n$accept$extra" + "Connection: close`r`n`r`n")
                $stream.Write($head, 0, $head.Length)
                # A dropped connection: half of what was promised, then closed.
                $send = if ($route.Served -le $route.Drops) { [long][Math]::Floor($length / 2) } else { $length }
                $stream.Write($bytes, [int]$start, [int]$send)
                $stream.Flush()
            } catch {
            } finally {
                $client.Close()
            }
        }
    }
    $site.Shell = [PowerShell]::Create()
    [void]$site.Shell.AddScript($serve).AddArgument($listener).AddArgument($site.Routes).AddArgument($site.Log)
    $site.Handle = $site.Shell.BeginInvoke()
    return $site
}

function Stop-DownloadTestServer {
    param($Site)
    if (-not $Site) { return }
    try { $Site.Listener.Stop() } catch { }
    try { [void]$Site.Shell.EndInvoke($Site.Handle) } catch { }
    $Site.Shell.Dispose()
}

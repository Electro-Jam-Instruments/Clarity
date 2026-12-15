# scripts/c2c-spike/tree-scan.ps1 - every process under -Root: does it hold a pipe whose data starts with -Prefix, and is the handle inheritable? Also times the process snapshot (D6).
param([int]$Root, [string]$Prefix = 'CLARITY-PASS1:')
Add-Type -Path (Join-Path $PSScriptRoot 'TreeScan.cs')
$sw = [Diagnostics.Stopwatch]::StartNew(); $d = [TreeScan]::Snapshot(); $snapMs = $sw.Elapsed.TotalMilliseconds
$t = [TreeScan]::Tree($d, [uint32]$Root); $treeMs = $sw.Elapsed.TotalMilliseconds - $snapMs
"snapshot_ms={0:N2} tree_ms={1:N2} procs_total={2} in_tree={3}" -f $snapMs, $treeMs, $d.Count, $t.Count
foreach ($p in $t) { "  pid={0} parent={1} exe={2} pass_handle={3}" -f $p, $d[$p].Key, $d[$p].Value, [TreeScan]::Holds($p, $Prefix) }

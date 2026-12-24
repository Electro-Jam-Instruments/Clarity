<#
.SYNOPSIS
    Bring the agents Clarity runs up to date, for the account Clarity runs as.

.DESCRIPTION
    THE AGENTS CLARITY SUPPORTS (Brett + the admin agent brief, 2026-10-28). When Clarity
    comes back from an update, every agent it runs should be current. This is the
    one list of those agents - how to find each, read its version, update it and
    install it - and the one place that does it. Deciding WHEN stays outside:
    update-swap.ps1 runs this while Clarity is stopped (-Mode apply), after
    fetching the downloads while it still runs (-Mode prefetch); schedules and
    "is it quiet?" belong to whoever calls it (the admin agent's machine kit).

    The rules it keeps:
      - ONLY WHILE CLARITY IS STOPPED for -Mode apply: a running agent's program
        is locked, and no session can start in that window.
      - FOR THE ACCOUNT CLARITY RUNS AS. Per-user agents (npm globals, native
        Claude, Grok, a gh or az unpacked into the profile) are updated only when
        this runs as the service's own account; run as anyone else it says so and
        leaves them alone. Machine-wide installs (an MSI under Program Files) need
        admin; without it the result says "needs admin".
      - THE VERSION IS READ FROM THE PROGRAM CLARITY RUNS, in Clarity's own search
        order - never taken from an updater's message. Known traps, found on Server-A:
          * Clarity runs codex-acp, which carries ITS OWN codex inside its package;
            updating the global @openai/codex changes nothing a session uses.
          * Grok's npm package copies its program into ~\.grok\bin with an install
            script; when that copy does not happen the package says 1.0.62 while
            Clarity still runs 1.0.50. The copy is checked and redone, with GROK_HOME
            set to this account's own .grok - and Grok's own updater is never used.
          * gh can be installed twice (a zip in the profile, an MSI); the one first
            on Clarity's PATH is the one that counts.
      - DOWNLOADS ONLY FROM THE OFFICIAL SOURCES: npm, and GitHub releases whose
        SHA-256 digest is checked; an MSI must also carry a valid signature.
        No winget: it may not work under a service or S4U account.
      - NEVER TOUCHES CREDENTIALS: no API keys, sign-ins or tokens - updates only.
      - FULLY HEADLESS: no prompts, no windows.
      - AN AGENT THAT FAILS IS REPORTED, never fatal: the caller carries on.
      - NEVER UPDATE A PROGRAM THAT IS RUNNING. If any process is running from an
        agent's files, that agent is skipped and the process named. An updater
        handed a running program renames it aside (2026-10-28: Claude's did, and
        the path Clarity starts sessions from was left empty).

    Output: progress lines, then ONE parseable line
        AGENTS [{"name":"claude","label":"Claude Code","state":"updated","from":"2.1.302","to":"2.1.310","ok":true,...}, ...]
    and the same JSON in -ResultFile when given.

.PARAMETER Mode
    check     report installed and latest versions; change nothing (safe any time)
    prefetch  download what an update will need, while Clarity still runs
    apply     update (and install, with -Install) - only while Clarity is stopped

.PARAMETER Install
    Comma-separated agent names to add if missing, e.g. "codex-acp,gh".

.PARAMETER Only
    Comma-separated agent names: only these are installed, updated or checked;
    every other agent is left as it is (state "kept"). The installer passes the
    agents someone chose, one question each.
#>

[CmdletBinding()]
param(
    [ValidateSet('check', 'prefetch', 'apply')]
    [string]$Mode = 'check',
    [string]$Install = '',
    [string]$Only = '',
    [string]$WorkPath = '',
    # The service definition whose PATH must reach the agents (refreshed in apply).
    [string]$ServiceXml = '',
    # The install's .env, for CLAUDE_CMD_PATH (Clarity's first place to look).
    [string]$EnvFile = '',
    [string]$ServiceName = 'ClarityServer',
    # What the running server launches for each agent (agents-in-use-<port>.json,
    # written by the server at start - lib/agents/inUse.js). When given, those are
    # the copies updated and checked: the copies sessions really run.
    [string]$InUseFile = '',
    [string]$ResultFile = '',
    # The longest any one step may take (an npm install, a download, an MSI).
    [int]$StepTimeoutSec = 900,
    [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

# THE LIST. A new agent Clarity supports is added here, and nowhere else.
#   kind 'npm'      - an npm global package, in this account's npm prefix
#   kind 'claude'   - Claude Code: native installer or npm, whichever is installed
#   kind 'grok'     - npm package that copies its program into ~\.grok\bin
#   kind 'release'  - a GitHub release: zip in the profile, or MSI machine-wide
$Agents = @(
    [ordered]@{ name = 'claude';    label = 'Claude Code';            kind = 'claude';  npm = '@anthropic-ai/claude-code' }
    [ordered]@{ name = 'codex-acp'; label = 'Codex (Clarity bridge)'; kind = 'npm';     npm = '@agentclientprotocol/codex-acp'; command = 'codex-acp' }
    [ordered]@{ name = 'codex';     label = 'Codex CLI';              kind = 'npm';     npm = '@openai/codex'; command = 'codex' }
    [ordered]@{ name = 'copilot';   label = 'GitHub Copilot CLI';     kind = 'npm';     npm = '@github/copilot'; command = 'copilot' }
    [ordered]@{ name = 'grok';      label = 'Grok';                   kind = 'grok';    npm = '@xai-official/grok' }
    [ordered]@{ name = 'gh';        label = 'GitHub CLI';             kind = 'release'; repo = 'cli/cli'; command = 'gh.exe';
                zip = 'gh_{0}_windows_{arch}.zip'; msi = 'gh_{0}_windows_{arch}.msi'; tag = 'v{0}'; profileDir = 'bin' }
    [ordered]@{ name = 'az';        label = 'Azure CLI';              kind = 'release'; repo = 'Azure/azure-cli'; command = 'az.cmd';
                zip = 'azure-cli-{0}-x64.zip'; msi = 'azure-cli-{0}-x64.msi'; tag = 'azure-cli-{0}'; profileDir = 'AppData\Local\Programs\AzureCLI' }
)

# --- pure helpers (checked by -SelfTest) -------------------------------------

# Agent names from a list: commas, semicolons or spaces, any case.
function Get-AgentNames {
    param([string]$Text)
    return , @("$Text" -split '[,; ]+' | Where-Object { $_ } | ForEach-Object { $_.ToLowerInvariant() })
}

# Is this agent one to act on? Every agent when -Only names none.
function Test-AgentChosen {
    param([string]$Name, [string[]]$Only)
    return (@($Only).Count -eq 0) -or (@($Only) -contains $Name.ToLowerInvariant())
}

# The version in a program's own words: "2.1.302 (Claude Code)", "grok 1.0.50 (c58f)",
# "GitHub Copilot CLI 1.0.98.", "gh version 2.100.0 (2026-09-03)", "codex-cli 0.163.0".
function Get-VersionText {
    param([string]$Text)
    if ($Text -and $Text -match '(\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z\.\-]*)?)') { return $Matches[1] }
    return $null
}

# Is Latest newer than Current? Compared by number; a pre-release tag is ignored.
function Test-Newer {
    param([string]$Latest, [string]$Current)
    if (-not $Latest) { return $false }
    if (-not $Current) { return $true }
    try { return ([version]($Latest -replace '[-+].*$', '')) -gt ([version]($Current -replace '[-+].*$', '')) }
    catch { return $Latest -ne $Current }
}

# One spelling for an account: ".\ClarityService", "Server-A\ClarityService" and
# "clarityservice@server-a" are all "clarityservice"; LocalSystem is "system".
function ConvertTo-AccountName {
    param([string]$Name)
    if (-not $Name) { return '' }
    $n = $Name.Trim()
    if ($n -match '^(LocalSystem|NT AUTHORITY\\SYSTEM)$') { return 'system' }
    if ($n.Contains('\')) { $n = $n.Substring($n.LastIndexOf('\') + 1) }
    if ($n.Contains('@')) { $n = $n.Substring(0, $n.IndexOf('@')) }
    return $n.ToLowerInvariant()
}

# Where Clarity looks for Claude, in its order (findClaudeCli, clarity-server/plugins/claude/cli.js).
function Get-ClaudeCandidates {
    param([string]$CmdPath, [string]$UserProfile, [string]$LocalAppData, [string]$AppData)
    $list = @()
    if ($CmdPath) { $list += $CmdPath }
    if ($UserProfile) { $list += (Join-Path $UserProfile '.local\bin\claude.exe') }
    if ($LocalAppData) { $list += (Join-Path $LocalAppData 'bin\claude.exe') }
    if ($AppData) { $list += (Join-Path $AppData 'npm\claude.cmd') }
    return , $list
}

# How that Claude was installed, so it is updated the same way.
#
# NATIVE ONLY WHERE THE NATIVE INSTALLER PUTS IT (~\.local\bin, %LOCALAPPDATA%\bin).
# The npm package ships a claude.exe too (node_modules\@anthropic-ai\claude-code\
# bin\claude.exe, which is what CLAUDE_CMD_PATH points at on Server-A) - and taking
# that for native ran Claude's own updater on it (2026-10-28): it renamed the
# program aside and installed a native copy somewhere else, leaving the path
# Clarity starts sessions from empty. That copy is npm's, updated through npm.
# Anything else is "other": reported, never updated.
function Get-ClaudeKind {
    param([string]$Path, [string]$NpmPrefix, [string[]]$NativePaths = @())
    if (-not $Path) { return 'none' }
    if ($Path -match '\\node_modules\\@anthropic-ai\\claude-code\\') { return 'npm' }
    if ($NpmPrefix -and $Path.StartsWith($NpmPrefix.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { return 'npm' }
    foreach ($n in $NativePaths) { if ($n -and ($Path -ieq $n)) { return 'native' } }
    return 'other'
}

# A release install is machine-wide when it lives under Program Files.
function Get-ReleaseKind {
    param([string]$Path)
    foreach ($root in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432)) {
        if ($root -and $Path -and $Path.StartsWith($root.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { return 'msi' }
    }
    return 'zip'
}

# What the service definition sets for the environment Clarity runs in - the
# profile folders and PATH. Pure (text in, values out) so it can be checked.
function Read-ServiceEnvironment {
    param([string]$XmlText)
    $found = @{}
    if (-not $XmlText) { return $found }
    $doc = New-Object Xml.XmlDocument
    try { $doc.LoadXml($XmlText) } catch { return $found }
    foreach ($n in @($doc.SelectNodes('/service/env'))) {
        $name = $n.GetAttribute('name')
        # CLAUDE_CMD_PATH too (2026-10-29, Server-C): the service sets it, and it wins
        # over .env - the copy it names is the one every session runs.
        if (@('USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATH', 'CLAUDE_CMD_PATH') -contains $name.ToUpperInvariant()) { $found[$name.ToUpperInvariant()] = $n.GetAttribute('value') }
    }
    return $found
}

# The service definition's PATH with these folders added (once, case-insensitively).
# Returns the new value, or $null when nothing needs adding.
function Add-PathEntries {
    param([string]$Current, [string[]]$Dirs)
    $parts = @($Current -split ';' | Where-Object { $_ })
    $have = @{}
    foreach ($p in $parts) { $have[$p.TrimEnd('\').ToLowerInvariant()] = $true }
    $added = $false
    foreach ($d in $Dirs) {
        if (-not $d) { continue }
        $k = $d.TrimEnd('\').ToLowerInvariant()
        if (-not $have.ContainsKey($k)) { $parts += $d.TrimEnd('\'); $have[$k] = $true; $added = $true }
    }
    if (-not $added) { return $null }
    return ($parts -join ';')
}

# "sha256:<hex>" from GitHub, against the file on disk.
function Test-Digest {
    param([string]$File, [string]$Digest)
    if (-not $Digest -or $Digest -notmatch '^sha256:([0-9a-fA-F]{64})$') { return $false }
    $want = $Matches[1].ToLowerInvariant()
    $have = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
    return $have -eq $want
}

# Is this program path inside one of these files or folders?
function Test-PathUnder {
    param([string]$Path, [string[]]$Roots)
    if (-not $Path) { return $false }
    foreach ($r in $Roots) {
        if (-not $r) { continue }
        if ($Path -ieq $r) { return $true }
        if ($Path.StartsWith($r.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

# The npm package a program sits in, when it is inside one: its folder and
# version (node_modules\@anthropic-ai\claude-code\bin\claude.exe -> that package).
function Get-OwnNpmPackage {
    param([string]$Path)
    if (-not $Path -or $Path -notmatch '^(.*\\node_modules\\@anthropic-ai\\claude-code)\\') { return $null }
    $dir = $Matches[1]
    $pj = Join-Path $dir 'package.json'
    $version = $null
    if (Test-Path -LiteralPath $pj) { try { $version = (Get-Content -LiteralPath $pj -Raw | ConvertFrom-Json).version } catch { } }
    return @{ dir = $dir; version = $version }
}

# Grok's copy into .grok\bin did not happen when the program Clarity runs is not
# the version the package holds.
function Test-GrokCopyNeeded {
    param([string]$RunsVersion, [string]$PackageVersion)
    if (-not $PackageVersion) { return $false }
    return $RunsVersion -ne $PackageVersion
}

# --- running things ------------------------------------------------------------

function Write-Log { param([string]$Message) Write-Host "[agents] $Message" }

function ConvertTo-Arg {
    param([string]$A)
    if ($A -match '[\s"]') { return '"' + ($A -replace '"', '\"') + '"' }
    return $A
}

# Run a program hidden, wait at most $Timeout seconds, return code and output.
# A .cmd (npm, the npm shims) runs through cmd.exe.
function Invoke-Tool {
    param([string]$File, [string[]]$Arguments = @(), [int]$Timeout = 120, [hashtable]$Env = @{})
    $psi = New-Object Diagnostics.ProcessStartInfo
    $argText = (@($Arguments) | ForEach-Object { ConvertTo-Arg $_ }) -join ' '
    if ($File -match '\.(cmd|bat)$') {
        $psi.FileName = $env:ComSpec
        $psi.Arguments = '/d /s /c "' + (ConvertTo-Arg $File) + ' ' + $argText + '"'
    } else {
        $psi.FileName = $File
        $psi.Arguments = $argText
    }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.EnvironmentVariables['npm_config_update_notifier'] = 'false'
    $psi.EnvironmentVariables['npm_config_fund'] = 'false'
    $psi.EnvironmentVariables['npm_config_audit'] = 'false'
    foreach ($k in $Env.Keys) { $psi.EnvironmentVariables[$k] = [string]$Env[$k] }
    try { $p = [Diagnostics.Process]::Start($psi) } catch { return @{ code = -2; out = $_.Exception.Message; timedOut = $false } }
    $o = $p.StandardOutput.ReadToEndAsync()
    $e = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($Timeout * 1000)) {
        try { & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null } catch { }
        return @{ code = -1; out = "timed out after $Timeout s"; timedOut = $true }
    }
    $p.WaitForExit()
    return @{ code = $p.ExitCode; out = ($o.Result + $e.Result).Trim(); stdout = $o.Result.Trim(); timedOut = $false }
}

function Get-VersionOf {
    param([string]$Path, [string[]]$VersionArgs = @('--version'))
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $null }
    $r = Invoke-Tool -File $Path -Arguments $VersionArgs -Timeout 60
    if ($r.code -ne 0) { return $null }
    return Get-VersionText $r.out
}

function Get-Command1 {
    param([string]$Name)
    $c = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return $c.Source }
    return $null
}

# Every running process with the program it runs - read once per run.
$script:Running = $null
function Get-RunningPrograms {
    if ($null -eq $script:Running) {
        $script:Running = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
            Where-Object { $_.ExecutablePath } | ForEach-Object { @{ pid = $_.ProcessId; name = $_.Name; path = $_.ExecutablePath } })
    }
    return , $script:Running
}

# A process running from this agent's files, or $null.
function Get-ProgramInUse {
    param([string[]]$Roots)
    foreach ($p in (Get-RunningPrograms)) {
        if (Test-PathUnder -Path $p.path -Roots $Roots) { return $p }
    }
    return $null
}

function Test-IsAdmin {
    try { return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
    catch { return $false }
}

$script:NpmCmd = $null
$script:NpmPrefix = $null
function Initialize-Npm {
    $script:NpmCmd = Get-Command1 'npm.cmd'
    if (-not $script:NpmCmd) { return }
    $r = Invoke-Tool -File $script:NpmCmd -Arguments @('prefix', '-g') -Timeout 60
    # What npm said on its standard output only: its warnings (npm warn Unknown
    # user config ...) go to the error output, and read as the prefix they were
    # "Illegal characters in path" for every npm agent (a work computer, 0.9.10).
    if ($r.code -eq 0) { $script:NpmPrefix = Get-NpmPrefixFrom $r.stdout }
}

# The folder npm names, or $null: the last line that is a full path.
function Get-NpmPrefixFrom {
    param([string]$Text)
    $line = @("$Text" -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -and ($_ -notmatch '["<>|*?]') -and [IO.Path]::IsPathRooted($_) }) | Select-Object -Last 1
    if ($line) { return $line }
    return $null
}

function Get-NpmPackageVersion {
    param([string]$Package, [string]$Under = '')
    if (-not $script:NpmPrefix) { return $null }
    $root = if ($Under) { $Under } else { Join-Path $script:NpmPrefix 'node_modules' }
    $pj = Join-Path $root (Join-Path $Package 'package.json')
    if (-not (Test-Path -LiteralPath $pj)) { return $null }
    try { return (Get-Content -LiteralPath $pj -Raw | ConvertFrom-Json).version } catch { return $null }
}

function Get-NpmLatest {
    param([string]$Package)
    if (-not $script:NpmCmd) { return $null }
    $r = Invoke-Tool -File $script:NpmCmd -Arguments @('view', $Package, 'version') -Timeout 60
    if ($r.code -ne 0) { return $null }
    return Get-VersionText $r.out
}

function Install-NpmPackage {
    param([string]$Package, [string]$Version, [hashtable]$Env = @{})
    $r = Invoke-Tool -File $script:NpmCmd -Arguments @('install', '-g', '--prefer-offline', '--no-fund', '--no-audit', '--loglevel=error', "$Package@$Version") -Timeout $StepTimeoutSec -Env $Env
    if ($r.code -ne 0) { throw "npm install $Package@$Version failed: $(($r.out -split "`r?`n" | Select-Object -Last 3) -join ' ')" }
}

# The latest GitHub release of a repo: version (from the tag) and its assets.
$script:Releases = @{}
function Get-Release {
    param($Agent)
    if ($script:Releases.ContainsKey($Agent.repo)) { return $script:Releases[$Agent.repo] }
    $rel = $null
    try {
        $j = Invoke-RestMethod -Uri "https://api.github.com/repos/$($Agent.repo)/releases/latest" -Headers @{ 'User-Agent' = 'clarity-update-agents' } -TimeoutSec 60
        $tagPattern = '^' + [regex]::Escape($Agent.tag).Replace('\{0}', '(.+)') + '$'
        $version = if ($j.tag_name -match $tagPattern) { $Matches[1] } else { $j.tag_name -replace '^v', '' }
        $rel = @{ version = $version; assets = @($j.assets) }
    } catch {
        Write-Log "Could not read the latest $($Agent.label) release: $($_.Exception.Message)"
    }
    $script:Releases[$Agent.repo] = $rel
    return $rel
}

function Get-Arch {
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { return 'arm64' }
    return 'amd64'
}

# Download one release asset into the work folder, checked against GitHub's digest
# (and, for an MSI, its signature). Reuses a file already fetched and checked.
function Get-ReleaseAsset {
    param($Agent, $Release, [string]$Pattern)
    # {arch} first: -f would read it as a format item and fail.
    $name = $Pattern.Replace('{arch}', (Get-Arch)).Replace('{0}', $Release.version)
    $asset = @($Release.assets | Where-Object { $_.name -eq $name }) | Select-Object -First 1
    if (-not $asset) { throw "the release has no $name" }
    $digest = if ($asset.PSObject.Properties['digest']) { [string]$asset.digest } else { '' }
    $dir = Join-Path $WorkPath 'downloads'
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    $file = Join-Path $dir $name
    if (-not ((Test-Path -LiteralPath $file) -and (Test-Digest -File $file -Digest $digest))) {
        Invoke-WebRequest -UseBasicParsing -Uri $asset.browser_download_url -OutFile $file -TimeoutSec $StepTimeoutSec -Headers @{ 'User-Agent' = 'clarity-update-agents' }
        if (-not (Test-Digest -File $file -Digest $digest)) {
            Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
            throw "$name did not match GitHub's SHA-256 digest - not used"
        }
    }
    if ($name -like '*.msi') {
        $sig = Get-AuthenticodeSignature -LiteralPath $file
        if ($sig.Status -ne 'Valid') { throw "$name is not validly signed ($($sig.Status)) - not used" }
    }
    return $file
}

# --- each agent -------------------------------------------------------------------

# Folders a fresh install put an agent in: on this run's PATH at once (so the
# check finds it) and on the service's PATH (so Clarity does).
$script:AddedDirs = @()
function Add-ToPath {
    param([string]$Dir)
    if (-not $Dir -or -not (Test-Path -LiteralPath $Dir)) { return }
    $have = @($env:PATH -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ieq $Dir.TrimEnd('\')) })
    if (-not $have.Count) { $env:PATH = "$env:PATH;$Dir" }
    $script:AddedDirs += $Dir
}

$script:ServiceAccount = ''
$script:SameAccount = $true
$script:IsAdmin = $false

# CLAUDE_CMD_PATH as the running server has it: the service's environment
# first (dotenv never overrides it), then .env.
function Get-EnvFileClaudeCmdPath {
    if ($EnvFile -and (Test-Path -LiteralPath $EnvFile)) {
        foreach ($line in (Get-Content -LiteralPath $EnvFile)) {
            if ($line -match '^\s*CLAUDE_CMD_PATH\s*=\s*(.+?)\s*$') { return $Matches[1].Trim('"').Trim("'") }
        }
    }
    return ''
}
function Get-ClaudeCmdPath {
    if ($env:CLAUDE_CMD_PATH) { return $env:CLAUDE_CMD_PATH }
    return Get-EnvFileClaudeCmdPath
}

# The running server's own word on what it launches: { name: path }.
$script:InUse = @{}
function Read-InUse {
    if (-not $InUseFile -or -not (Test-Path -LiteralPath $InUseFile)) { return }
    try {
        foreach ($a in @(([IO.File]::ReadAllText($InUseFile) | ConvertFrom-Json).agents)) {
            if ($a.name -and $a.path -and (Test-Path -LiteralPath $a.path)) { $script:InUse[$a.name] = [string]$a.path }
        }
        Write-Log "Using what the running server launches ($InUseFile)"
    } catch { Write-Log "Could not read $InUseFile ($($_.Exception.Message))" }
}

# What is installed: the copy Clarity runs, how it was installed, its version.
function Get-AgentState {
    param($Agent)
    # files: where this agent's programs live - nothing may be running from there.
    $s = @{ path = $null; kind = 'none'; version = $null; package = $null; files = @(); foreign = $false }
    switch ($Agent.kind) {
        'claude' {
            $c = Get-ClaudeCandidates -CmdPath (Get-ClaudeCmdPath) -UserProfile $env:USERPROFILE -LocalAppData $env:LOCALAPPDATA -AppData $env:APPDATA
            $s.path = if ($script:InUse['claude']) { $script:InUse['claude'] } else { @($c | Where-Object { Test-Path -LiteralPath $_ }) | Select-Object -First 1 }
            if ($s.path) {
                $native = @((Join-Path $env:USERPROFILE '.local\bin\claude.exe'), (Join-Path $env:LOCALAPPDATA 'bin\claude.exe'))
                $s.kind = Get-ClaudeKind -Path $s.path -NpmPrefix $script:NpmPrefix -NativePaths $native
                $s.version = Get-VersionOf $s.path
                if ($s.kind -eq 'npm') {
                    # THE COPY IN USE'S OWN PACKAGE (2026-10-29): the version that
                    # counts is the one beside the program Clarity runs - not
                    # whatever this account's npm folder holds, which may be
                    # another copy. If the copy in use is not in that folder,
                    # npm here would update a different copy: said, not done.
                    $own = Get-OwnNpmPackage -Path $s.path
                    $prefixPkg = if ($script:NpmPrefix) { Join-Path $script:NpmPrefix "node_modules\$($Agent.npm)" } else { $null }
                    if ($own) {
                        $s.package = $own.version
                        $s.files = @($s.path, $own.dir)
                        if (-not $prefixPkg -or ($own.dir.TrimEnd('\') -ine $prefixPkg.TrimEnd('\'))) { $s.foreign = $true }
                    } else {
                        $s.package = Get-NpmPackageVersion $Agent.npm
                        $s.files = @($s.path, $prefixPkg)
                    }
                } else { $s.files = @($s.path) }
            }
        }
        'npm' {
            $s.package = Get-NpmPackageVersion $Agent.npm
            $s.path = Get-Command1 "$($Agent.command).cmd"
            if ($s.package) { $s.kind = 'npm'; $s.version = $s.package; $s.files = @(Join-Path $script:NpmPrefix "node_modules\$($Agent.npm)") }
            if ($Agent.name -eq 'codex-acp' -and $s.package) {
                # What a Codex session really runs: the bridge's own codex.
                $inner = Get-NpmPackageVersion '@openai/codex' -Under (Join-Path $script:NpmPrefix "node_modules\$($Agent.npm)\node_modules")
                if ($inner) { $s.version = "$($s.package) (Codex $inner)" }
            } elseif ($s.path) {
                $v = Get-VersionOf $s.path
                if ($v) { $s.version = $v }
            }
        }
        'grok' {
            # Clarity's order (grokCommand.js): ~\.grok\bin, then AppData\Local\grok\bin, then PATH.
            $c = @((Join-Path $env:USERPROFILE '.grok\bin\grok.exe'), (Join-Path $env:USERPROFILE 'AppData\Local\grok\bin\grok.exe'))
            $s.path = if ($script:InUse['grok']) { $script:InUse['grok'] } else { @($c | Where-Object { Test-Path -LiteralPath $_ }) | Select-Object -First 1 }
            if (-not $s.path) { $s.path = Get-Command1 'grok.exe' }
            $s.package = Get-NpmPackageVersion $Agent.npm
            if ($s.path) { $s.version = Get-VersionOf $s.path }
            if ($s.path -or $s.package) { $s.kind = 'grok' }
            $s.files = @((Join-Path $env:USERPROFILE '.grok\bin'), $(if ($script:NpmPrefix) { Join-Path $script:NpmPrefix "node_modules\$($Agent.npm)" }))
        }
        'release' {
            $s.path = if ($script:InUse[$Agent.name]) { $script:InUse[$Agent.name] } else { Get-Command1 $Agent.command }
            if ($s.path) {
                $s.kind = Get-ReleaseKind $s.path
                # az runs Python from its own tree: the folder above wbin\az.cmd.
                $s.files = if ($Agent.name -eq 'az') { @(Split-Path -Parent (Split-Path -Parent $s.path)) } else { @($s.path) }
                $s.version = if ($Agent.name -eq 'az') {
                    $r = Invoke-Tool -File $s.path -Arguments @('version', '--output', 'json') -Timeout 120
                    if ($r.code -eq 0) { try { ($r.out | ConvertFrom-Json).'azure-cli' } catch { Get-VersionText $r.out } } else { $null }
                } else { Get-VersionOf $s.path }
            }
        }
    }
    return $s
}

function Get-AgentLatest {
    param($Agent)
    if ($Agent.kind -eq 'release') {
        $rel = Get-Release $Agent
        if ($rel) { return $rel.version }
        return $null
    }
    return Get-NpmLatest $Agent.npm
}

# Why this agent is left alone here, or $null.
function Get-SkipReason {
    param($Agent, $State)
    $perUser = $Agent.kind -ne 'release' -or $State.kind -eq 'zip'
    if ($perUser -and -not $script:SameAccount) {
        return "this runs as $([Environment]::UserName), but Clarity runs as $($script:ServiceAccount) - its copy is left alone (run the update from the app, or as $($script:ServiceAccount))"
    }
    if (-not $perUser -and $State.kind -eq 'msi' -and -not $script:IsAdmin) { return 'needs admin (installed for all users)' }
    if ($Agent.kind -ne 'release' -and -not $script:NpmCmd -and $State.kind -ne 'native') { return 'npm was not found' }
    if ($Agent.kind -eq 'claude' -and $State.kind -eq 'other') { return "Clarity runs Claude from $($State.path), installed by some other method - not updated" }
    if ($Agent.kind -eq 'claude' -and $State.ContainsKey('foreign') -and $State.foreign) { return "Clarity runs Claude from $($State.path), which is not in this account's npm folder ($($script:NpmPrefix)) - npm here would update another copy" }
    return $null
}

function Update-Grok {
    param($Agent, [string]$Version)
    $grokHome = Join-Path $env:USERPROFILE '.grok'
    Install-NpmPackage -Package $Agent.npm -Version $Version -Env @{ GROK_HOME = $grokHome }
    $runs = Get-VersionOf (Join-Path $grokHome 'bin\grok.exe')
    $pkg = Get-NpmPackageVersion $Agent.npm
    if (Test-GrokCopyNeeded -RunsVersion $runs -PackageVersion $pkg) {
        Write-Log "Grok's own copy into $grokHome\bin did not happen ($runs, package $pkg) - doing it"
        $post = Join-Path $script:NpmPrefix "node_modules\$($Agent.npm)\bin\postinstall.js"
        $node = Get-Command1 'node.exe'
        if (-not $node -or -not (Test-Path -LiteralPath $post)) { throw "cannot redo Grok's copy (node or postinstall.js missing)" }
        $r = Invoke-Tool -File $node -Arguments @($post) -Timeout $StepTimeoutSec -Env @{ GROK_HOME = $grokHome }
        if ($r.code -ne 0) { throw "Grok's copy failed: $(($r.out -split "`r?`n" | Select-Object -Last 2) -join ' ')" }
    }
}

function Update-Release {
    param($Agent, $State, [string]$Version, [bool]$Fresh)
    $rel = Get-Release $Agent
    if (-not $rel) { throw 'the latest release could not be read' }
    if ($Fresh -and $script:IsAdmin -and $Agent.name -eq 'az') { $kind = 'msi' }
    elseif ($Fresh) { $kind = 'zip' }
    else { $kind = $State.kind }
    if ($kind -eq 'msi') {
        $msi = Get-ReleaseAsset -Agent $Agent -Release $rel -Pattern $Agent.msi
        $log = Join-Path $WorkPath "$($Agent.name)-msi.log"
        $r = Invoke-Tool -File "$env:SystemRoot\System32\msiexec.exe" -Arguments @('/i', $msi, '/qn', '/norestart', '/l*v', $log) -Timeout $StepTimeoutSec
        if ($r.code -ne 0 -and $r.code -ne 3010) { throw "msiexec exited $($r.code) (log: $log)" }
        # Where each MSI puts its program (it adds that to the machine PATH, which
        # this run and the service definition do not see yet).
        if ($Fresh) {
            if ($Agent.name -eq 'gh') { Add-ToPath (Join-Path $env:ProgramFiles 'GitHub CLI') }
            if ($Agent.name -eq 'az') { Add-ToPath (Join-Path $env:ProgramFiles 'Microsoft SDKs\Azure\CLI2\wbin') }
        }
        return
    }
    # A zip, unpacked into this account's profile: replace the copy Clarity runs.
    $zip = Get-ReleaseAsset -Agent $Agent -Release $rel -Pattern $Agent.zip
    $out = Join-Path $WorkPath "$($Agent.name)-unpacked"
    if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }
    Expand-Archive -LiteralPath $zip -DestinationPath $out -Force
    $newExe = Get-ChildItem -LiteralPath $out -Recurse -File -Filter $Agent.command | Select-Object -First 1
    if (-not $newExe) { throw "no $($Agent.command) in $(Split-Path -Leaf $zip)" }
    if ($Agent.name -eq 'gh') {
        $target = if ($State.path) { $State.path } else { Join-Path $env:USERPROFILE "$($Agent.profileDir)\gh.exe" }
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Copy-Item -LiteralPath $newExe.FullName -Destination $target -Force
        if ($Fresh) { Add-ToPath (Split-Path -Parent $target) }
        return
    }
    # az: the whole tree (Python and all). The folder holding bin\az.cmd is the root.
    $newRoot = Split-Path -Parent (Split-Path -Parent $newExe.FullName)
    $root = if ($State.path) { Split-Path -Parent (Split-Path -Parent $State.path) } else { Join-Path $env:USERPROFILE $Agent.profileDir }
    $old = "$root.old"
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
    if (Test-Path -LiteralPath $root) { Rename-Item -LiteralPath $root -NewName (Split-Path -Leaf $old) }
    try { Move-Item -LiteralPath $newRoot -Destination $root }
    catch { if (Test-Path -LiteralPath $old) { Rename-Item -LiteralPath $old -NewName (Split-Path -Leaf $root) }; throw }
    Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
    if ($Fresh) { Add-ToPath (Join-Path $root 'bin') }
}

function Install-Claude {
    # The native installer, as this account: it puts claude.exe in ~\.local\bin.
    $r = Invoke-Tool -File "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Timeout $StepTimeoutSec -Arguments @(
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', "irm 'https://claude.ai/install.ps1' | iex")
    if ($r.code -ne 0) { throw "the Claude Code installer exited $($r.code): $(($r.out -split "`r?`n" | Select-Object -Last 2) -join ' ')" }
}

function Invoke-AgentApply {
    param($Agent, $State, [string]$Latest, [bool]$Fresh)
    switch ($Agent.kind) {
        'claude' {
            if ($Fresh) { Install-Claude }
            elseif ($State.kind -eq 'native') {
                $r = Invoke-Tool -File $State.path -Arguments @('update') -Timeout $StepTimeoutSec
                if ($r.code -ne 0) { throw "claude update exited $($r.code): $(($r.out -split "`r?`n" | Select-Object -Last 2) -join ' ')" }
            } else { Install-NpmPackage -Package $Agent.npm -Version $Latest }
        }
        'npm' { Install-NpmPackage -Package $Agent.npm -Version $Latest }
        'grok' { Update-Grok -Agent $Agent -Version $Latest }
        'release' { Update-Release -Agent $Agent -State $State -Version $Latest -Fresh $Fresh }
    }
}

# Folders the service's PATH must hold for the agents found or installed.
function Get-AgentDirs {
    $dirs = @()
    if ($script:NpmPrefix) { $dirs += $script:NpmPrefix }
    foreach ($a in $Agents) {
        if ($a.kind -ne 'release' -and $a.kind -ne 'claude') { continue }
        $s = Get-AgentState $a
        if ($s.path) { $dirs += (Split-Path -Parent $s.path) }
    }
    return $dirs
}

function Update-ServicePath {
    if (-not $ServiceXml -or -not (Test-Path -LiteralPath $ServiceXml)) { return }
    $doc = New-Object Xml.XmlDocument
    $doc.PreserveWhitespace = $true
    $doc.Load($ServiceXml)
    $node = $doc.SelectSingleNode("/service/env[@name='PATH']")
    if (-not $node) { Write-Log "The service definition sets no PATH; it uses the machine's"; return }
    $next = Add-PathEntries -Current $node.GetAttribute('value') -Dirs (@(Get-AgentDirs) + $script:AddedDirs)
    if (-not $next) { return }
    $node.SetAttribute('value', $next)
    $doc.Save($ServiceXml)
    Write-Log "Added the agents' folders to the service's PATH ($ServiceXml)"
}

# --- self-test ---------------------------------------------------------------------

function Invoke-SelfTest {
    $script:failures = 0
    function Check([string]$What, [bool]$Ok, [string]$Got = '') {
        if ($Ok) { Write-Host "ok   $What" } else { $script:failures++; Write-Host "FAIL $What $Got" }
    }
    # Versions in each program's own words (all seen on Server-A, 2026-10-28).
    Check 'claude' ((Get-VersionText '2.1.302 (Claude Code)') -eq '2.1.302')
    Check 'grok' ((Get-VersionText 'grok 1.0.50 (c58f321264ba)') -eq '1.0.50')
    Check 'copilot: the full stop is not part of it' ((Get-VersionText 'GitHub Copilot CLI 1.0.98.') -eq '1.0.98')
    Check 'gh: the date is not taken' ((Get-VersionText 'gh version 2.100.0 (2026-09-03)') -eq '2.100.0')
    Check 'codex' ((Get-VersionText 'codex-cli 0.163.0') -eq '0.163.0')
    Check 'a pre-release keeps its tag' ((Get-VersionText 'v1.2.3-beta.4 x') -eq '1.2.3-beta.4')
    Check 'no version in it' ($null -eq (Get-VersionText 'command not found'))

    # More than one agent picked (a work computer, 0.9.10): each one is chosen.
    Check 'agents: a list of names is each of them' ((((Get-AgentNames 'claude,copilot') -join '|') -eq 'claude|copilot') -and (Test-AgentChosen -Name 'copilot' -Only (Get-AgentNames 'Claude copilot')))
    Check 'agents: the main run never writes over its own parameters' (-not ([IO.File]::ReadAllText($PSCommandPath) -match '(?im)^\$(only|install|mode|workpath|envfile)\s*='))
    # npm's prefix with its warnings beside it (a work computer, 0.9.10: "Illegal
    # characters in path" for every npm agent): the folder, never a warning.
    $warn = 'npm warn Unknown user config "email". This will stop working in the next major version of npm.'
    Check 'npm prefix: a warning after it is not taken as the folder' ((Get-NpmPrefixFrom "C:\Users\example\AppData\Roaming\npm`n$warn") -eq 'C:\Users\example\AppData\Roaming\npm')
    Check 'npm prefix: no folder in what it said gives none' ($null -eq (Get-NpmPrefixFrom $warn))
    $fakeNpm = Join-Path ([IO.Path]::GetTempPath()) ('fake-npm-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.cmd')
    [IO.File]::WriteAllText($fakeNpm, "@echo off`r`necho C:\example\npm`r`necho $warn 1>&2`r`n")
    try { $r = Invoke-Tool -File $fakeNpm -Arguments @('prefix', '-g') -Timeout 30 } finally { Remove-Item -LiteralPath $fakeNpm -Force -ErrorAction SilentlyContinue }
    Check 'npm prefix: a real run keeps npm''s warnings out of what it said' (($r.code -eq 0) -and ((Get-NpmPrefixFrom $r.stdout) -eq 'C:\example\npm')) "$($r.stdout)"

    Check 'newer by number, not by text' (Test-Newer '2.1.310' '2.1.302')
    Check 'the same is not newer' (-not (Test-Newer '1.0.62' '1.0.62'))
    Check 'older is not newer' (-not (Test-Newer '2.100.0' '2.102.0'))
    Check 'nothing installed: anything is newer' (Test-Newer '1.0.0' $null)
    Check 'no latest known: never newer' (-not (Test-Newer $null '1.0.0'))

    Check 'accounts: .\ and DOMAIN\ are the same account' ((ConvertTo-AccountName '.\ClarityService') -eq (ConvertTo-AccountName 'Server-A\ClarityService'))
    Check 'accounts: user@host' ((ConvertTo-AccountName 'ClarityService@server-a') -eq 'clarityservice')
    Check 'accounts: LocalSystem' ((ConvertTo-AccountName 'LocalSystem') -eq 'system')

    $c = Get-ClaudeCandidates -CmdPath 'D:\x\claude.exe' -UserProfile 'C:\Users\S' -LocalAppData 'C:\Users\S\AppData\Local' -AppData 'C:\Users\S\AppData\Roaming'
    Check 'claude: CLAUDE_CMD_PATH first, then Clarity''s order' (($c -join '|') -eq 'D:\x\claude.exe|C:\Users\S\.local\bin\claude.exe|C:\Users\S\AppData\Local\bin\claude.exe|C:\Users\S\AppData\Roaming\npm\claude.cmd') ($c -join '|')
    Check 'claude: an npm shim is updated through npm' ((Get-ClaudeKind 'C:\Users\S\AppData\Roaming\npm\claude.cmd' 'C:\Users\S\AppData\Roaming\npm') -eq 'npm')
    $nat = @('C:\Users\S\.local\bin\claude.exe', 'C:\Users\S\AppData\Local\bin\claude.exe')
    Check 'claude: the native exe is updated by itself' ((Get-ClaudeKind 'C:\Users\S\.local\bin\claude.exe' 'C:\Users\S\AppData\Roaming\npm' $nat) -eq 'native')
    Check 'claude: a prefix is a folder, not a string start' ((Get-ClaudeKind 'C:\Users\S\AppData\Roaming\npm-old\claude.cmd' 'C:\Users\S\AppData\Roaming\npm' $nat) -eq 'other')
    # THE TRAP (2026-10-28): the npm package's own claude.exe is npm's, even where
    # the npm prefix is somewhere else - never handed to Claude's own updater.
    Check 'claude: the exe inside the npm package is npm, not native' ((Get-ClaudeKind 'C:\Users\S\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe' 'D:\elsewhere' $nat) -eq 'npm')
    Check 'claude: an exe anywhere else is not updated' ((Get-ClaudeKind 'D:\tools\claude.exe' 'C:\Users\S\AppData\Roaming\npm' $nat) -eq 'other')
    Check 'release asset names: arch and version filled in' (('gh_{0}_windows_{arch}.zip'.Replace('{arch}', 'amd64').Replace('{0}', '2.103.3')) -eq 'gh_2.103.3_windows_amd64.zip')

    Check 'gh under Program Files is machine-wide' ((Get-ReleaseKind (Join-Path $env:ProgramFiles 'GitHub CLI\gh.exe')) -eq 'msi')
    Check 'gh in the profile is a zip copy' ((Get-ReleaseKind 'C:\Users\S\bin\gh.exe') -eq 'zip')

    Check 'PATH: missing folders added once' ((Add-PathEntries 'C:\a;C:\b' @('C:\c', 'c:\A\', 'C:\c')) -eq 'C:\a;C:\b;C:\c')
    Check 'PATH: nothing to add is nothing' ($null -eq (Add-PathEntries 'C:\a;C:\b\' @('c:\b')))
    $envs = Read-ServiceEnvironment '<service><env name="USERPROFILE" value="C:\Users\S"/><env name="PATH" value="C:\n;C:\npm"/><env name="CLARITY_ROLE" value="prod"/></service>'
    Check 'service environment: the profile and PATH Clarity runs with, nothing else' (($envs.USERPROFILE -eq 'C:\Users\S') -and ($envs.PATH -eq 'C:\n;C:\npm') -and -not $envs.ContainsKey('CLARITY_ROLE'))
    $envs2 = Read-ServiceEnvironment '<service><env name="CLAUDE_CMD_PATH" value="C:\npm\claude.exe"/></service>'
    Check 'service environment: CLAUDE_CMD_PATH - the service''s, which wins over .env' ($envs2.CLAUDE_CMD_PATH -eq 'C:\npm\claude.exe')
    Check 'service environment: none from a broken file' ((Read-ServiceEnvironment 'not xml').Count -eq 0)

    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('agents-selftest-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.bin')
    [IO.File]::WriteAllText($tmp, 'clarity')
    try {
        $h = (Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash.ToLowerInvariant()
        Check 'digest: a matching file passes' (Test-Digest $tmp "sha256:$h")
        Check 'digest: a different file fails' (-not (Test-Digest $tmp ('sha256:' + ('0' * 64))))
        Check 'digest: no digest is never a pass' (-not (Test-Digest $tmp ''))
    } finally { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }

    Check 'in use: a program inside an agent''s folder' (Test-PathUnder 'C:\p\npm\node_modules\@openai\codex\bin\codex.exe' @('C:\p\npm\node_modules\@openai\codex'))
    Check 'in use: the program itself' (Test-PathUnder 'C:\Users\S\bin\gh.exe' @('c:\users\s\bin\gh.exe'))
    Check 'in use: a sibling folder is not inside' (-not (Test-PathUnder 'C:\p\npm\node_modules\@openai\codex-x\a.exe' @('C:\p\npm\node_modules\@openai\codex')))
    $own = Get-OwnNpmPackage 'C:\x\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe'
    Check 'claude: the copy in use is checked against its own package' ($own.dir -eq 'C:\x\npm\node_modules\@anthropic-ai\claude-code')
    Check 'claude: a native exe has no npm package' ($null -eq (Get-OwnNpmPackage 'C:\Users\S\.local\bin\claude.exe'))
    Check 'grok: package 1.0.62 but Clarity runs 1.0.50 - copy needed' (Test-GrokCopyNeeded '1.0.50' '1.0.62')
    Check 'grok: the same - no copy' (-not (Test-GrokCopyNeeded '1.0.62' '1.0.62'))

    # The list itself: every agent named once, each with what its kind needs.
    $names = @($Agents | ForEach-Object { $_.name })
    Check '-Only: with no list every agent is acted on; with one, only those' ((Test-AgentChosen 'grok' @()) -and (Test-AgentChosen 'Codex-ACP' @('codex-acp', 'codex')) -and -not (Test-AgentChosen 'grok' @('codex-acp')))
    Check 'every agent is named once' ($names.Count -eq @($names | Select-Object -Unique).Count)
    Check 'the agents Clarity supports are all on the list' (@(@('claude', 'codex-acp', 'codex', 'copilot', 'grok', 'gh', 'az') | Where-Object { $names -notcontains $_ }).Count -eq 0)
    foreach ($a in $Agents) {
        $ok = switch ($a.kind) { 'release' { [bool]($a.repo -and $a.zip -and $a.msi -and $a.tag) } default { [bool]$a.npm } }
        Check "$($a.name) has what its kind needs" $ok
    }

    if ($script:failures -eq 0) { Write-Host 'SELFTEST PASS'; return 0 }
    Write-Host "SELFTEST FAIL ($($script:failures) failed)"
    return 1
}

# --- main ----------------------------------------------------------------------------

if ($SelfTest) { exit (Invoke-SelfTest) }

if (-not $WorkPath) { $WorkPath = Join-Path ([IO.Path]::GetTempPath()) 'clarity-agents' }
New-Item -ItemType Directory -Path $WorkPath -Force | Out-Null

# A NEW NAME FOR THE LIST (0.9.12): PowerShell names are not case-sensitive, so
# $only was the [string] parameter $Only, and the list went back into one string
# ("claude copilot") - every agent "not asked for" when more than one was picked.
$wanted = Get-AgentNames $Install
$onlyNames = Get-AgentNames $Only
$unknown = @(@($wanted) + @($onlyNames) | Where-Object { @($Agents | ForEach-Object { $_.name }) -notcontains $_ })
foreach ($u in $unknown) { Write-Log "Unknown agent '$u' - known: $(@($Agents | ForEach-Object { $_.name }) -join ', ')" }

# SEE WHAT CLARITY SEES. The app starts the updater through WMI, so it does not
# inherit the service's environment; the service definition says what Clarity
# runs with - its profile folders and PATH - so the copies found here are the
# ones Clarity runs.
if ($ServiceXml -and (Test-Path -LiteralPath $ServiceXml)) {
    $svcEnv = Read-ServiceEnvironment ([IO.File]::ReadAllText($ServiceXml))
    foreach ($k in $svcEnv.Keys) { if ($svcEnv[$k]) { Set-Item -Path "Env:$k" -Value $svcEnv[$k] } }
    if ($svcEnv.Count) { Write-Log "Using the service's own $(@($svcEnv.Keys | Sort-Object) -join ', ') ($ServiceXml)" }
}

# Whose agents: the account Clarity's service runs as, if there is one.
try {
    $svc = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'" -ErrorAction SilentlyContinue
    if ($svc) { $script:ServiceAccount = $svc.StartName }
} catch { }
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$script:SameAccount = (-not $script:ServiceAccount) -or ((ConvertTo-AccountName $script:ServiceAccount) -eq (ConvertTo-AccountName $me))
$script:IsAdmin = Test-IsAdmin
Initialize-Npm
Read-InUse
# Two settings naming different Claudes: say which one runs (Server-C, 2026-10-29).
$script:ClaudeConflict = $null
$fromFile = Get-EnvFileClaudeCmdPath
if ($env:CLAUDE_CMD_PATH -and $fromFile -and ($fromFile -ne $env:CLAUDE_CMD_PATH)) {
    $script:ClaudeConflict = "CLAUDE_CMD_PATH in .env ($fromFile) is not used: the service sets $($env:CLAUDE_CMD_PATH), which is what sessions run"
    Write-Log $script:ClaudeConflict
}
Write-Log ("Mode {0}, as {1}{2}{3}, npm prefix {4}" -f $Mode, $me,
    $(if ($script:ServiceAccount) { " (Clarity runs as $($script:ServiceAccount))" } else { '' }),
    $(if ($script:IsAdmin) { ', admin' } else { '' }),
    $(if ($script:NpmPrefix) { $script:NpmPrefix } else { 'not found' }))

$results = @()
$prefetchNpm = @()
foreach ($agent in $Agents) {
    $r = [ordered]@{ name = $agent.name; label = $agent.label; state = 'not-installed'; from = $null; to = $null; ok = $true; error = $null; path = $null; note = $null }
    if (-not (Test-AgentChosen -Name $agent.name -Only $onlyNames)) { $r.state = 'kept'; $results += $r; continue }
    if ($agent.name -eq 'claude' -and $script:ClaudeConflict) { $r.note = $script:ClaudeConflict }
    try {
        $state = Get-AgentState $agent
        $r.from = $state.version
        $r.path = $state.path
        $installed = $state.kind -ne 'none'
        $fresh = (-not $installed) -and ($wanted -contains $agent.name)
        if (-not $installed -and -not $fresh) { $results += $r; continue }

        $latest = Get-AgentLatest $agent
        $current = if ($agent.kind -eq 'grok') { $state.version } elseif ($state.package) { $state.package } else { $state.version }
        $pkgBehind = ($agent.kind -eq 'grok') -and $state.package -and (Test-Newer $latest $state.package)
        $needed = $fresh -or (Test-Newer $latest $current) -or $pkgBehind
        if (-not $latest) { $r.state = 'unknown'; $r.ok = $false; $r.error = 'the latest version could not be read'; $results += $r; continue }
        $r.to = $latest
        if (-not $needed) { $r.state = 'current'; $results += $r; continue }

        # THE COPY IN USE, NOT UPDATED, IS A FAILURE (2026-10-29): sessions still
        # run the old version, and the result must say so. "Skipped" is kept for
        # what needs an administrator - a known gap, not a silent one.
        $skip = Get-SkipReason -Agent $agent -State $state
        if ($skip) {
            $r.ok = $false
            $r.state = if ($skip -like 'needs admin*') { 'skipped' } else { 'failed' }
            $r.error = if ($state.version) { "$skip - sessions still run $($state.version)" } else { $skip }
            $results += $r; continue
        }

        if ($Mode -eq 'check') { $r.state = if ($fresh) { 'would-install' } else { 'outdated' }; $results += $r; continue }

        if ($Mode -eq 'prefetch') {
            if ($agent.kind -eq 'release') {
                $rel = Get-Release $agent
                $kind = if ($fresh) { 'zip' } else { $state.kind }
                if ($fresh -and $script:IsAdmin -and $agent.name -eq 'az') { $kind = 'msi' }
                $null = Get-ReleaseAsset -Agent $agent -Release $rel -Pattern $(if ($kind -eq 'msi') { $agent.msi } else { $agent.zip })
            } elseif ($agent.kind -ne 'claude' -or $state.kind -eq 'npm') {
                $prefetchNpm += "$($agent.npm)@$latest"
            }
            $r.state = 'fetched'; $results += $r; continue
        }

        # apply - never over a program that is running.
        $busy = Get-ProgramInUse -Roots $state.files
        if ($busy) {
            $r.state = 'failed'; $r.ok = $false
            $r.error = "in use by $($busy.name) (pid $($busy.pid)) - not updated, sessions still run $($state.version); it is updated the next time nothing is running it"
            $results += $r; continue
        }
        Write-Log "$($agent.label): $(if ($fresh) { "installing $latest" } else { "$($r.from) -> $latest" })"
        Invoke-AgentApply -Agent $agent -State $state -Latest $latest -Fresh $fresh
        # Checked with the program Clarity runs - never the updater's word.
        $after = Get-AgentState $agent
        $r.path = $after.path
        $r.to = $after.version
        $now = if ($agent.kind -eq 'grok') { $after.version } elseif ($after.package) { $after.package } else { $after.version }
        if (-not $now -or (Test-Newer $latest $now)) {
            $r.state = 'failed'; $r.ok = $false
            $r.error = "after the update Clarity's copy reports $(if ($now) { $now } else { 'nothing' }), not $latest"
        } else {
            $r.state = if ($fresh) { 'installed' } else { 'updated' }
        }
    } catch {
        $r.state = 'failed'; $r.ok = $false; $r.error = $_.Exception.Message
    }
    $results += $r
}

# Prefetch: one scratch npm install, so every tarball an update needs is in
# npm's cache - without running anything's install script (Grok's would write
# into .grok\bin while Grok is running).
if ($Mode -eq 'prefetch' -and $prefetchNpm.Count -and $script:NpmCmd) {
    $scratch = Join-Path $WorkPath 'npm-prefetch'
    $run = Invoke-Tool -File $script:NpmCmd -Timeout $StepTimeoutSec -Arguments (@('install', '--prefix', $scratch, '--ignore-scripts', '--no-save', '--no-fund', '--no-audit', '--loglevel=error') + $prefetchNpm)
    Write-Log $(if ($run.code -eq 0) { "Fetched $($prefetchNpm -join ', ') into npm's cache" } else { "Could not fetch ahead ($($run.code)); the update will download instead" })
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}

if ($Mode -eq 'apply') {
    try { Update-ServicePath } catch { Write-Log "Could not update the service's PATH: $($_.Exception.Message)" }
    # EVERY CLARITY SERVER ON THIS MACHINE ASKS ITS AGENTS AGAIN (2026-12-01):
    # each watches this file (lib/server.js setupAgentsUpdatedWatcher), so one
    # still running - a second install, a test server - shows the new models too.
    $changed = @($results | Where-Object { $_.state -in @('updated', 'installed') })
    if ($changed.Count) {
        try {
            $dir = Join-Path $env:USERPROFILE '.clarity-server'
            if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
            $mark = ConvertTo-Json -InputObject ([ordered]@{ updated_at = (Get-Date).ToString('o'); agents = @($changed | ForEach-Object { $_.name }) }) -Compress
            [IO.File]::WriteAllText((Join-Path $dir 'agents-updated.json'), $mark, (New-Object Text.UTF8Encoding $false))
        } catch { Write-Log "Could not tell the running Clarity servers the agents changed: $($_.Exception.Message)" }
    }
}

foreach ($r in $results) {
    $what = switch ($r.state) {
        'updated' { "$($r.from) -> $($r.to)" }
        'installed' { "installed $($r.to)" }
        'current' { "$($r.from) (current)" }
        'outdated' { "$($r.from), $($r.to) available" }
        'would-install' { "not installed; $($r.to) would be installed" }
        'fetched' { "$($r.from), $($r.to) fetched" }
        'not-installed' { 'not installed' }
        'kept' { 'left as it is (not asked for)' }
        default { "$($r.state): $($r.error)" }
    }
    Write-Log "$($r.label): $what"
}

$json = ConvertTo-Json -InputObject @($results) -Depth 4 -Compress
if ($ResultFile) { try { [IO.File]::WriteAllText($ResultFile, $json, (New-Object Text.UTF8Encoding $false)) } catch { } }
Write-Host "AGENTS $json"
exit 0

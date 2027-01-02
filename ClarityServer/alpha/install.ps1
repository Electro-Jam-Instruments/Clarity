#Requires -Version 5.1
<#
.SYNOPSIS
    Clarity Server One-Line Installer for Windows
.DESCRIPTION
    Downloads and installs Clarity Server without needing to clone the repo.
    Run with: irm https://electro-jam-instruments.github.io/Clarity/ClarityServer/stable/install.ps1 | iex
.EXAMPLE
    # Install the stable version (default; beta and alpha are the test channels)
    irm https://electro-jam-instruments.github.io/Clarity/ClarityServer/stable/install.ps1 | iex

    # Or download and run with another install folder (default C:\Clarity)
    .\install.ps1 -InstallPath "D:\MyClarity"

    # A second install that uses the first one's projects
    .\install.ps1 -InstallPath C:\Clarity-dev -ProjectsPath C:\Clarity\Projects -Port 3008 -Role dev

    # Update existing installation with latest from GitHub
    .\install.ps1 -Update

    # ...and bring the agents Clarity runs up to date while it is stopped
    .\install.ps1 -Update -UpdateAgents

    # Only the agents; Clarity's version is left as it is
    .\install.ps1 -AgentsOnly

    # Add agents that are missing (names from scripts\update-agents.ps1)
    .\install.ps1 -AgentsOnly -InstallAgents codex-acp,gh

    # Without the optional Kokoro voice, and without being asked (it includes GPL-3 code, so it is a separate download)
    irm .../install.ps1 -OutFile install.ps1; .\install.ps1 -NoKokoro

    # A dev Clarity beside production, as its own Windows service (administrator terminal)
    .\install.ps1 -InstallPath C:\Clarity-dev -Port 3008 -Role dev -ServiceName ClarityServer-dev
#>

param(
    # THE INSTALL ROOT: <root>\current, <root>\versions\<version>, <root>\update,
    # <root>\logs, and this machine's settings. Each install has its own root.
    [string]$InstallPath = "",
    # Where its projects are (PROJECTS_ROOT in <root>\.env). Default <root>\Projects;
    # a dev or test install can use another install's projects.
    [string]$ProjectsPath = "",
    [string]$Channel = "alpha",
    # Lay the install out completely - its files, packages, .env, access file and
    # machine settings - without installing agents or starting it (no service).
    [switch]$NoSetup,
    [switch]$Update,
    # Accepted and ignored: older copies of this script call the newest one with
    # it. Updating no longer needs a bootstrap - the side-by-side updater is
    # always fetched fresh from the channel.
    [switch]$FromBootstrap,

    # Answer every question with its default, without asking (decision 2):
    # yes - C:\Clarity, Node.js and Git, each agent (its maker's terms are still
    # said), the Kokoro voice, and for an existing install update everything
    # listed - except "Start Clarity when you sign in?", whose default is no
    # (decision 3; -StartAtSignIn is its yes).
    [switch]$Yes,
    # How much is said (decision 24): the server's levels. At the default
    # (info) the screen shows the short lines; at debug or trace every step and
    # other installers' output too. Everything is in <root>\logs\install.log.
    [ValidateSet('error', 'warn', 'info', 'debug', 'trace')]
    [string]$LogLevel = 'info',
    # Start Clarity when this account signs in (decision 3): a hidden task,
    # no administrator needed. Asked on a fresh install, default no. Given on an
    # install that is already there, it only turns that on.
    [switch]$StartAtSignIn,

    # Check the install-layout and removal logic and exit, touching nothing
    # outside a scratch folder. Run by the server test suite.
    [switch]$SelfTest,

    # TESTING ONLY: use this updater / package instead of the channel's.
    [string]$UpdaterPath = "",
    [string]$PackagePath = "",
    # With -PackagePath: the package's SHA-256. Given, a package that does not
    # match it is refused; not given, the local package is installed as it is.
    [string]$PackageSha256 = "",

    # THE AGENTS CLARITY RUNS (2026-10-28) - off unless asked, so -Update does
    # what it always did without them. They are updated for the account Clarity
    # runs as, while Clarity is stopped (scripts\update-agents.ps1):
    #   -UpdateAgents   with -Update: also update the agents that are installed
    #   -AgentsOnly     update the agents without changing Clarity's version
    #   -InstallAgents  with -Update or -AgentsOnly: agents to add if missing,
    #                   names from scripts\update-agents.ps1, e.g. codex-acp,gh.
    #                   On a fresh install: the agents to install - claude,
    #                   codex, copilot, grok, or none - and none is asked
    #                   about; not given, each is asked (-Yes: all of them).
    [switch]$UpdateAgents,
    [switch]$AgentsOnly,
    [string]$InstallAgents = "",
    # A fresh install's Root Session agent - claude, codex, copilot or grok, one
    # this install has - without asking (Select-RootAgent). Not given: the only
    # agent, else asked (-Yes: the first).
    [string]$RootAgent = "",

    # A FRESH INSTALL'S FIRST RUN (TODO 023, D7): the server's port (default
    # 3001), and -PrintLink to print the first pairing link without opening it -
    # for an install done by an agent on another machine (it passes the link on)
    # and for tests. Without it the link is opened in this computer's browser.
    [int]$Port = 3001,
    [switch]$PrintLink,

    # WHO THIS SERVER IS (2026-11-21). All optional:
    #   -ServerName  the name people see. Default: this computer's name (the
    #                page adds the role, such as " (dev)", itself).
    #   -ServerId    its fixed id (lowercase letters, digits and -). Default: a
    #                new one, made from the name. Never taken from the shell.
    #   -Role        prod (the default when not given), dev or test.
    [string]$ServerName = "",
    [string]$ServerId = "",
    [ValidateSet('', 'prod', 'dev', 'test')]
    [string]$Role = "",

    # ITS WINDOWS SERVICE (2026-11-21): one per install, so production and dev run
    # side by side. Given, the install is set up and started as that service
    # (scripts\setup-service.ps1; needs an administrator terminal). Not given, the
    # install records its role's name - ClarityServer (prod), ClarityServer-dev,
    # ClarityServer-test - for a later setup-service.bat, and starts as a process.
    [string]$ServiceName = "",
    # -Service: the same, with the role's own name (ClarityServer, -dev, -test).
    # Not asked: for always-on servers, from an administrator terminal (decision 4).
    [switch]$Service,

    # THE KOKORO VOICE: an optional download, because it includes GPL-3 code
    # (eSpeak NG) and Clarity is MIT. A fresh install asks (default yes; -Yes or
    # no console takes the default); -WithKokoro is yes and -NoKokoro no, without
    # asking. Yes: the server fetches it from this channel - checked against the
    # hash its package carries - when it starts. No: Clarity speaks with the
    # Windows voice until Kokoro is downloaded in Settings > Voice. With -Update
    # nothing is asked: -WithKokoro asks for it in the running install, so the
    # new version fetches it as it starts, and a server keeps what it had.
    [switch]$WithKokoro,
    [switch]$NoKokoro
)

# THE WHOLE INSTALLER RUNS IN A BLOCK OF ITS OWN. Run as `irm ... | iex`, it runs
# in the person's own PowerShell: what it sets ($ErrorActionPreference, its
# functions, its own Write-Error) stays in this block and not in their window.
# The block's own $PSBoundParameters is empty, so the script's comes in as $Bound.
& { param($Bound)

$ErrorActionPreference = "Stop"

# The install root: the one given, else found (an install already here) or asked.
$InstallPathGiven = [bool]$InstallPath
# -InstallAgents given (even "none") names a fresh install's agents; "none" adds nothing anywhere.
$InstallAgentsGiven = [bool]($Bound -and $Bound.ContainsKey('InstallAgents'))
if ($InstallAgents -eq 'none') { $InstallAgents = '' }
if ($Service -and -not $ServiceName) { $ServiceName = switch ($Role) { 'dev' { 'ClarityServer-dev' } 'test' { 'ClarityServer-test' } default { 'ClarityServer' } } }

# The account whose profile holds the server's access file, and that its service
# runs as: this one.
$script:ServerAccount = @{ UserName = $env:USERNAME; Profile = $env:USERPROFILE; Service = '' }

# GitHub Pages URL for downloads
$BaseUrl = "https://electro-jam-instruments.github.io/Clarity/ClarityServer/$Channel"
$ZipUrl = "$BaseUrl/clarity-server.zip"
$VersionUrl = "$BaseUrl/VERSION"
# Where a download is kept until the install has finished (Save-Download).
$DownloadFolder = Join-Path $env:TEMP 'clarity-downloads'
# How this installer was run, so a setup that did not finish can say how to run it again.
$InstallerFile = $PSCommandPath
$InstallerOptions = if ($Bound) { $Bound } else { @{} }

# Enable TLS 1.2 for HTTPS requests
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# --- what is said (decisions 9 and 24) ----------------------------------
#
# ON SCREEN: the questions, one short line per stage (Say), warnings and errors
# in full. Everything else - each step, and other installers' own output - goes
# to the install's log, <root>\logs\install.log, and to the screen as well at
# -LogLevel debug or trace. Lines said before the root is known are kept and
# written to the log once it is (Open-InstallLog).
$script:ShowDetail = $LogLevel -in @('debug', 'trace')
$script:InstallLog = $null
$script:LogPending = New-Object System.Collections.Generic.List[string]

function Write-InstallLog {
    param([string]$Text)
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Text"
    if (-not $script:InstallLog) { $script:LogPending.Add($line); return }
    try { [IO.File]::AppendAllText($script:InstallLog, "$line`r`n", (New-Object Text.UTF8Encoding $false)) } catch { }
}

function Open-InstallLog {
    param([string]$Root)
    $logs = Join-Path $Root 'logs'
    New-Item -ItemType Directory -Path $logs -Force | Out-Null
    $script:InstallLog = Join-Path $logs 'install.log'
    foreach ($line in $script:LogPending) { try { [IO.File]::AppendAllText($script:InstallLog, "$line`r`n", (New-Object Text.UTF8Encoding $false)) } catch { } }
    $script:LogPending.Clear()
}

# A step, or another program's output: the log, and the screen at debug.
function Write-Detail {
    param([string]$Text)
    Write-InstallLog $Text
    if ($script:ShowDetail) { Write-Host $Text }
}

# One line on screen (and in the log).
function Say {
    param([string]$Text, [string]$Color = '')
    Write-InstallLog $Text
    if ($Color) { Write-Host $Text -ForegroundColor $Color } else { Write-Host $Text }
}

# A question with a default, said in words a screen reader reads (Brett, 2026-12-14:
# "[Y/n]" and "[y/N]" sound the same): "Default is yes" or "Default is no". -Yes, or a run that
# cannot ask (no console), takes the default without asking.
function Test-CanAsk { return [Environment]::UserInteractive -and -not $Yes }
function Read-YesNo {
    param([string]$Question, [bool]$Default = $true)
    $hint = if ($Default) { 'Default is yes' } else { 'Default is no' }
    if (-not (Test-CanAsk)) { Write-InstallLog "$Question $hint (default: $(if ($Default) { 'yes' } else { 'no' }))"; return $Default }
    $answer = ''
    try { $answer = Read-Host "$Question $hint" } catch { }
    Write-InstallLog "$Question $hint $answer"
    $a = "$answer".Trim()
    if (-not $a) { return $Default }
    return ($a -match '^(?i)y(es)?$')
}

# An error, said in full; the installer then exits non-zero.
function Write-Error {
    param([string]$Text)
    $script:InstallExit = 1
    Write-InstallLog "[ERROR] $Text"
    Write-Host "[ERROR] $Text" -ForegroundColor Red
}

# Run a native command (npm, the service exe) and return its combined output,
# leaving $LASTEXITCODE for the caller to test.
#
# THIS EXISTS BECAUSE OF A REAL FAILED INSTALL (2026-09-08). Windows PowerShell
# 5.1 turns every stderr LINE of a native command into an ErrorRecord when you
# write `& npm run build 2>&1` — and with $ErrorActionPreference = "Stop" (set at
# the top of this script) that ErrorRecord is a TERMINATING error. So the FIRST
# WARNING a tool prints aborts the step and kills the child process, even though
# the tool was going to exit 0.
#
# It bit us the moment vite emitted an early build warning: PowerShell threw on
# that line, vite was torn down before it wrote dist/, and the install reported
# "Frontend build failed" with a single warning as the whole error text. The
# long-standing chunk-size warning never caused this only because vite prints it
# LAST, after dist/ is already on disk — the install was "failing" harmlessly
# there for ages.
#
# Neutralising the preference for the duration of the call is the whole fix:
# stderr becomes ordinary output again, and SUCCESS OR FAILURE IS DECIDED BY THE
# EXIT CODE — which is the only thing that ever meant it.
function Invoke-Native {
    param([scriptblock]$Command)
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $Command 2>&1
    } finally {
        $ErrorActionPreference = $saved
    }
}

# --- Node.js and Git (decision 16): asked, default yes --------------------

# Node.js 20 or later on PATH?
function Test-NodeOk {
    try { $v = & node --version 2>$null } catch { return $false }
    return ("$v" -match '^v(\d+)') -and ([int]$Matches[1] -ge 20)
}
function Test-GitOk { return [bool](Get-Command git -ErrorAction SilentlyContinue) }

# PATH for THIS session, as Windows now has it, so a tool just installed is found.
function Update-SessionPath {
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

# Install (or upgrade) a program with winget, quietly; its output goes to the log.
# $true when winget says it worked.
function Invoke-Winget {
    param([string]$Verb, [string]$Id)
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { return $false }
    $out = Invoke-Native { & winget $Verb --id $Id -e --silent --disable-interactivity --accept-source-agreements --accept-package-agreements }
    $code = $LASTEXITCODE
    Write-Detail (@($out) -join "`n")
    Update-SessionPath
    return ($code -eq 0)
}

# Is a newer version of a winget program available? (Asked only on an update.)
function Test-WingetUpgrade {
    param([string]$Id)
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { return $false }
    $out = Invoke-Native { & winget list --id $Id -e --upgrade-available --disable-interactivity --accept-source-agreements }
    return ($LASTEXITCODE -eq 0) -and ((@($out) -join "`n") -match [regex]::Escape($Id))
}

# --- the agents (decisions 6 and 7) ---------------------------------------
#
# One question each, naming its maker's terms. Each is installed by the package's
# own scripts\update-agents.ps1 (the one list of how to install and update every
# agent), and signed in, if wanted, by its own sign-in command in this terminal.
# Names = the update-agents.ps1 names behind each (Codex is the bridge Clarity
# runs plus the Codex CLI that signs in).
$InstallerAgents = @(
    [ordered]@{ Key = 'claude';  Label = 'Claude Code';        Maker = 'Anthropic'; Names = 'claude';          Command = 'claude';    SignIn = @('auth', 'login') }
    [ordered]@{ Key = 'codex';   Label = 'Codex';              Maker = 'OpenAI';    Names = 'codex-acp,codex'; Command = 'codex-acp'; SignIn = @('login') }
    [ordered]@{ Key = 'copilot'; Label = 'GitHub Copilot CLI'; Maker = 'GitHub';    Names = 'copilot';         Command = 'copilot';   SignIn = @('login') }
    [ordered]@{ Key = 'grok';    Label = 'Grok';               Maker = 'xAI';       Names = 'grok';            Command = 'grok';      SignIn = @('login') }
)

# WHERE AN AGENT'S PROGRAM IS: its full path, or ''. Found the way Clarity and
# scripts\update-agents.ps1 find it - its install places first (Claude:
# CLAUDE_CMD_PATH, the native installer's, then npm's), then PATH - and always
# run by that path. A headless run (a service, an agent's shell) can have
# Claude in ~\.local\bin with that folder not on its PATH: run by name,
# "claude" was not found, and that ended the installer after the install had
# finished, before the pairing link (a laptop, rc30, 2026-12-06).
function Find-AgentProgram {
    param([string]$Command)
    # Each place only when the folder it is in is set in this environment.
    $places = switch ($Command) {
        'claude' {
            $env:CLAUDE_CMD_PATH
            if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.local\bin\claude.exe' }
            if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'bin\claude.exe' }
            if ($env:APPDATA) { Join-Path $env:APPDATA 'npm\claude.cmd' }
        }
        'grok' { if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.grok\bin\grok.exe' } }
        default { if ($env:APPDATA) { Join-Path $env:APPDATA "npm\$Command.cmd" } }
    }
    foreach ($file in @($places)) { if ($file -and (Test-Path -LiteralPath $file -PathType Leaf)) { return $file } }
    $onPath = Get-Command $Command -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($onPath) { return $onPath.Source }
    return ''
}

function Test-AgentInstalled {
    param($Agent)
    return [bool](Find-AgentProgram $Agent.Command)
}

# Signed in (or an API key set)? Each by what its own program keeps; when it
# cannot tell - its program not found, or failing to run - it says yes: better
# not to ask than to ask someone signed in, and never an end to the installer.
function Test-AgentSignedIn {
    param($Agent)
    try {
        switch ($Agent.Key) {
            'claude' {
                if ($env:ANTHROPIC_API_KEY) { return $true }
                $exe = Find-AgentProgram 'claude'
                if (-not $exe) { return $true }
                $out = Invoke-Native { & $exe auth status --json }
                return [bool](((@($out) -join "`n") | ConvertFrom-Json).loggedIn)
            }
            'codex' { return [bool]($env:CODEX_API_KEY -or $env:OPENAI_API_KEY) -or (Test-Path (Join-Path $env:USERPROFILE '.codex\auth.json')) }
            'copilot' {
                if ($env:COPILOT_GITHUB_TOKEN) { return $true }
                $cfg = Join-Path $env:USERPROFILE '.copilot\config.json'
                return (Test-Path $cfg) -and ([IO.File]::ReadAllText($cfg) -match '"logged_in_users"\s*:\s*\[\s*\{')
            }
            'grok' {
                if ($env:XAI_API_KEY) { return $true }
                $exe = Find-AgentProgram 'grok'
                if (-not $exe) { return $true }
                $out = Invoke-Native { & $exe models }
                return ($LASTEXITCODE -eq 0) -and ((@($out) -join "`n") -match 'grok-')
            }
        }
    } catch { Write-Detail "Could not tell whether $($Agent.Label) is signed in: $($_.Exception.Message)"; return $true }
    return $true
}

# The program each agent signs in with (its CLI, for Codex the Codex CLI).
function Get-AgentSignInCommand {
    param($Agent)
    if ($Agent.Key -eq 'codex') { return 'codex' }
    return $Agent.Command
}

# THE AGENT QUESTIONS (decisions 2 and 6): the ones already installed named in
# one line; each other one asked, naming its maker's terms, default NO: nothing
# goes on the computer that the person didn't pick. A run that cannot ask (-Yes,
# no console) takes the default, and still says the terms.
# -Named (from -InstallAgents): exactly those, none asked; each still says its terms.
function Select-Agents {
    param([object[]]$Have = @(), [switch]$Given, [object[]]$Named = @())
    if (@($Have).Count) { Say "Found $(@($Have | ForEach-Object { $_.Label }) -join ', '), already installed." }
    $chosen = @()
    foreach ($a in @($InstallerAgents | Where-Object { @($Have | ForEach-Object { $_.Key }) -notcontains $_.Key })) {
        if ($Given -and @($Named | ForEach-Object { $_.Key }) -notcontains $a.Key) { continue }
        Say "$($a.Label) is $($a.Maker)'s software, used under $($a.Maker)'s terms."
        if ($Given -or (Read-YesNo "Install $($a.Label)?" $false)) { $chosen += $a }
    }
    return , $chosen
}

# THE AGENTS THIS INSTALL ADDS: none with -NoSetup; those -InstallAgents names
# (none is a choice made on purpose); else asked until one is picked. $null:
# none picked and no one to ask, so the installer stops. (Always a list
# otherwise: an empty one returned as it is, never as $null.)
function Get-ChosenAgents {
    param([object[]]$Have = @(), [switch]$NoSetup, [switch]$Given, [object[]]$Named = @())
    if ($NoSetup) { return , @() }
    $c = if ($Given) { Select-Agents -Have $Have -Given -Named $Named } else { Select-AgentsUntilOne -Have $Have }
    if ($null -eq $c) { return $null }
    return , @($c)
}

# AT LEAST ONE AGENT (Brett, 2026-12-15): Clarity does nothing without one. With
# none here and none picked, it says so and asks the questions again until one
# is. A run that cannot ask gets $null: the installer stops before anything changes.
function Select-AgentsUntilOne {
    param([object[]]$Have = @())
    $chosen = Select-Agents -Have $Have
    while (-not (@($Have).Count + @($chosen).Count)) {
        if (-not (Test-CanAsk)) { return $null }
        Say "You didn't pick an agent. Clarity needs at least one, so here are the questions again." 'Yellow'
        $chosen = Select-Agents -Have $Have
    }
    return , $chosen
}

# -InstallAgents on a fresh install: the agents it names, by key or by an
# update-agents.ps1 name behind it (codex-acp is Codex). Throws on any other name.
function Get-NamedAgents {
    param([string]$List)
    $names = @("$List" -split '[,;\s]+' | Where-Object { $_ } | ForEach-Object { $_.ToLowerInvariant() })
    $known = @($InstallerAgents | ForEach-Object { $_.Key; $_.Names -split ',' })
    $bad = @($names | Where-Object { $known -notcontains $_ })
    if ($bad.Count) { throw "-InstallAgents takes claude, codex, copilot, grok or none on a new install, not $($bad -join ', '). Nothing was changed." }
    return , @($InstallerAgents | Where-Object { $a = $_; @(@($a.Key) + ($a.Names -split ',') | Where-Object { $names -contains $_ }).Count })
}

# THE ROOT SESSION'S AGENT (Brett, 2026-12-13). With no projects.json the
# server's own Root Session runs Claude Code, which an install without Claude
# Code cannot start. So a fresh install writes the Root Session into
# projects.json, on one of the agents it has: -RootAgent's; else the only one;
# else the one asked for, default the first in $InstallerAgents' order (-Yes
# takes it). $null with no agents. Throws, before anything changes, on a
# -RootAgent this install does not have.
function Select-RootAgent {
    param([object[]]$Agents = @(), [string]$Given = '')
    $keys = @($Agents | ForEach-Object { $_.Key })
    $have = @($InstallerAgents | Where-Object { $keys -contains $_.Key })
    if ($Given) {
        $pick = @($have | Where-Object { $_.Key -eq $Given.Trim() })
        if ($pick.Count) { return $pick[0] }
        if (-not $have.Count) { throw '-RootAgent needs an agent this install has, and it has none. Nothing was changed.' }
        $list = @($have | ForEach-Object { $_.Key })
        $listText = if ($list.Count -gt 1) { "$(($list | Select-Object -SkipLast 1) -join ', ') or $($list[-1])" } else { $list[0] }
        throw "-RootAgent takes one of this install's agents, $listText, not $Given. Nothing was changed."
    }
    if (-not $have.Count) { return $null }
    if ($have.Count -eq 1) { return $have[0] }
    # One agent at a time, as a yes or no (Brett, 2026-12-13: a numbered list is
    # hard to follow by ear). Enter is yes; no to all but the last picks the last.
    foreach ($a in ($have | Select-Object -SkipLast 1)) {
        if (Read-YesNo "Should $($a.Label) run the Root Session?") { return $a }
    }
    return $have[-1]
}

# projects.json with the Root Session on that agent, working in the projects
# folder itself (relative_path null), in the shape and encoding the server
# writes it. Only when there is none: one already there is never touched.
# $true when written.
function Write-RootSession {
    param([string]$ProjectsPath, $Agent)
    $file = Join-Path $ProjectsPath 'projects.json'
    if (Test-Path -LiteralPath $file) { return $false }
    $text = @('{', '  "version": "1.0",', '  "projects": [', '    {', '      "project_id": "root-session",', '      "name": "Root Session",', '      "relative_path": null,', "      `"session_type`": `"$($Agent.Key)`"", '    }', '  ]', '}') -join "`n"
    [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding $false))
    return $true
}

# Install the chosen agents (or update the chosen ones, -Update) with the
# version's own update-agents.ps1. One line per agent; what failed, in full.
# Returns the agents that are now installed.
function Install-ChosenAgents {
    param([string]$Root, [object[]]$Agents)
    $script_ = Join-Path $Root 'current\scripts\update-agents.ps1'
    $done = @()
    foreach ($a in $Agents) {
        Say "Installing $($a.Label)."
        $resultFile = Join-Path $Root "update\agents-$($a.Key).json"
        New-Item -ItemType Directory -Path (Join-Path $Root 'update') -Force | Out-Null
        $out = Invoke-Native { & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script_ -Mode apply -Install $a.Names -Only $a.Names -EnvFile (Join-Path $Root '.env') -WorkPath (Join-Path $Root 'update\agents') -ResultFile $resultFile }
        Write-Detail (@($out) -join "`n")
        Update-SessionPath
        $results = @()
        try { $results = @([IO.File]::ReadAllText($resultFile) | ConvertFrom-Json) } catch { }
        $failed = @($results | Where-Object { -not $_.ok })
        if ($failed.Count -or -not $results.Count) {
            $why = if ($failed.Count) { (@($failed | ForEach-Object { "$($_.label): $($_.error)" }) -join '; ') } else { 'no result' }
            Say "[WARN] $($a.Label) was not installed ($why). Details: $script:InstallLog" 'Yellow'
        } else { $done += $a }
    }
    return , $done
}

# Sign-ins, after all installing is done (decision 7): each installed agent not
# signed in is offered its own sign-in, in this terminal. The ones left are
# returned, to be named in the closing lines. Nothing here ends the installer.
function Invoke-AgentSignIns {
    param([object[]]$Agents)
    $left = @()
    foreach ($a in $Agents) {
        try {
            if (Test-AgentSignedIn $a) { continue }
            if (-not (Test-CanAsk) -or -not (Read-YesNo "Sign in to $($a.Label) now?" $true)) { $left += $a.Label; continue }
            if (-not (Start-AgentSignIn $a)) { $left += $a.Label }
        } catch { $left += $a.Label }
    }
    return , $left
}

# A SIGN-IN THE INSTALLER CAN ALWAYS END (Brett, 2026-12-15: "we should be able
# to launch it in a safe way"). Run in this window, an agent's own sign-in took
# the window: backed out of, it sat waiting, and Ctrl+C did not end it. So it
# runs in its own window, and this one waits for that to close - or for Escape
# or Ctrl+C here, which ends it, by the process id it was started as. Never
# offered again: what it ends with is the answer. $true: signed in after.
function Start-AgentSignIn {
    param($Agent)
    $cmd = Find-AgentProgram (Get-AgentSignInCommand $Agent)
    if (-not $cmd) { return $false }
    Say "$($Agent.Label)'s sign-in opens in its own window. Finish it there. To skip it, close that window, or press Escape here."
    $p = Start-SignInWindow -Program $cmd -Arguments $Agent.SignIn
    if (Wait-SignInWindow -Process $p) { Stop-SignInWindow -Id $p.Id }
    if (Test-AgentSignedIn $Agent) { return $true }
    Say "Skipped the $($Agent.Label) sign-in."
    return $false
}

function Start-SignInWindow {
    param([string]$Program, [string[]]$Arguments)
    return (Start-Process -FilePath $Program -ArgumentList $Arguments -PassThru)
}

# $true when Escape or Ctrl+C was pressed here; $false when the window closed.
function Wait-SignInWindow {
    param($Process)
    $ctrlC = $null
    try { $ctrlC = [Console]::TreatControlCAsInput; [Console]::TreatControlCAsInput = $true } catch { }
    try {
        while (-not $Process.WaitForExit(200)) {
            $key = $null
            try { if ([Console]::KeyAvailable) { $key = [Console]::ReadKey($true) } } catch { }
            if ($key -and (($key.Key -eq 'Escape') -or (($key.Key -eq 'C') -and ($key.Modifiers -band [ConsoleModifiers]::Control)))) { return $true }
        }
        return $false
    } finally { if ($null -ne $ctrlC) { try { [Console]::TreatControlCAsInput = $ctrlC } catch { } } }
}

# The sign-in this installer started, with what it started (a .cmd's node).
function Stop-SignInWindow {
    param([int]$Id)
    $null = Invoke-Native { & taskkill.exe /PID $Id /T /F }
}

# THE ROOT SESSION'S AGENT: the one this install wrote, else the one the projects
# folder's projects.json names for root-session (no session_type is Claude Code).
function Get-RootSessionAgent {
    param([string]$ProjectsPath, $Written = $null)
    if ($Written) { return $Written }
    $file = Join-Path $ProjectsPath 'projects.json'
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    try { $root = @((Get-Content -LiteralPath $file -Raw | ConvertFrom-Json).projects | Where-Object { $_.project_id -eq 'root-session' })[0] } catch { return $null }
    if (-not $root) { return $null }
    $type = if ($root.session_type) { "$($root.session_type)" } else { 'claude' }
    return ($InstallerAgents | Where-Object { $_.Key -eq $type } | Select-Object -First 1)
}

# THE ROOT SESSION MUST BE ABLE TO ANSWER BEFORE THE PAGE OPENS (Brett,
# 2026-12-15): a page whose Root Session's agent isn't signed in opens to a
# session that can't answer. Its agent must be installed and signed in. Its
# sign-in was offered once, with the others: a no is not asked again ("I thought
# I said no", Brett, 2026-12-15). 'ready', 'not-installed' or 'not-signed-in'.
function Confirm-RootAgentReady {
    param($Agent)
    if (-not $Agent) { return 'ready' }
    if (-not (Find-AgentProgram $Agent.Command)) { return 'not-installed' }
    if (Test-AgentSignedIn $Agent) { return 'ready' }
    return 'not-signed-in'
}

# What to do when the Root Session's agent can't be used: said instead of
# opening the page, and the install ends with an error code.
function Get-RootAgentNotReadyText {
    param($Agent, [string]$State, [string]$OpenCommand)
    $signIn = "$(Get-AgentSignInCommand $Agent) $(@($Agent.SignIn) -join ' ')"
    if ($State -eq 'not-installed') {
        return "Clarity is running, but its Root Session can't answer: $($Agent.Label) was not installed (details: $script:InstallLog). Install $($Agent.Label), sign in with: $signIn, then open Clarity with: $OpenCommand"
    }
    return "Clarity is running, but its Root Session can't answer until $($Agent.Label) is signed in. Sign in with: $signIn, then open Clarity with: $OpenCommand"
}

# --- starting Clarity when you sign in (decision 3) -------------------------
#
# A scheduled task for this account, at its sign-in: no administrator needed,
# and no window (conhost --headless runs the console program with none).
# It starts the version <root>\current names, as the service does (start-servers.bat
# service: no page opened, the server's own logs).
function Get-SignInTaskName { param([string]$Root) return "Clarity ($(Split-Path -Leaf $Root))" }
function Get-SignInTaskAction {
    param([string]$Root)
    return [pscustomobject]@{ Execute = "$env:SystemRoot\System32\conhost.exe"; Argument = "--headless cmd.exe /d /c `"`"$Root\current\start-servers.bat`" service`"" }
}
function Register-SignInStart {
    param([string]$Root)
    $a = Get-SignInTaskAction $Root
    $action = New-ScheduledTaskAction -Execute $a.Execute -Argument $a.Argument -WorkingDirectory (Join-Path $Root 'current')
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden
    Register-ScheduledTask -TaskName (Get-SignInTaskName $Root) -Action $action -Trigger $trigger -Settings $settings -Description "Starts Clarity from $Root when $env:USERNAME signs in" -Force | Out-Null
}
function Get-SignInStartCommand {
    param([string]$Root)
    return "powershell -ExecutionPolicy Bypass -File `"$Root\current\install.ps1`" -StartAtSignIn -InstallPath `"$Root`""
}

function Get-ChannelVersion {
    param([switch]$Silent)

    if (-not $Silent) {
        Write-Detail "Checking $Channel channel version..."
    }

    # Try VERSION file first, then fall back to version.json
    $version = $null

    # Attempt 1: Plain text VERSION file
    try {
        $response = Invoke-WebRequest -Uri $VersionUrl -UseBasicParsing -TimeoutSec 10
        if ($response.Content -is [byte[]]) {
            $version = [System.Text.Encoding]::UTF8.GetString($response.Content).Trim()
        } else {
            $version = $response.Content.Trim()
        }
        # Strip quotes if present (e.g., "0.3.32-beta" -> 0.3.32-beta)
        $version = $version.Trim('"')
    } catch {
        # VERSION file failed, try version.json
    }

    # Attempt 2: Fall back to version.json at root
    if (-not $version -or $version -eq "unknown") {
        try {
            $jsonUrl = "https://electro-jam-instruments.github.io/Clarity/version.json"
            $jsonResponse = Invoke-WebRequest -Uri $jsonUrl -UseBasicParsing -TimeoutSec 10
            if ($jsonResponse.Content -is [byte[]]) {
                $jsonText = [System.Text.Encoding]::UTF8.GetString($jsonResponse.Content)
            } else {
                $jsonText = $jsonResponse.Content
            }
            $versionObj = $jsonText | ConvertFrom-Json
            $version = $versionObj.version
        } catch {
            # Both methods failed
        }
    }

    if (-not $version) {
        $version = "unknown"
    }

    if (-not $Silent) {
        Write-Host "  Version: $version" -ForegroundColor Gray
    }
    return $version
}

function Get-LocalVersion {
    param([string]$Path)

    # Try to read version from clarity-server/package.json
    $packageJson = Join-Path $Path "clarity-server\package.json"
    if (Test-Path $packageJson) {
        try {
            $pkg = Get-Content $packageJson -Raw | ConvertFrom-Json
            return $pkg.version
        } catch {
            return "unknown"
        }
    }
    return "unknown"
}

# --- install layout: <root>\current and <root>\versions ---------------
#
# An install is one ROOT folder (-InstallPath, default C:\Clarity):
#   <root>\versions\<version>  each version, in its own folder
#   <root>\current             a junction to the version in use: the only thing that runs
#   <root>\update              the updater's work folder - made by whatever first
#                              uses it (this installer, update-swap.ps1, the
#                              server's update route), not at install: one rule
#   <root>\logs               the server's and the service's logs
#   <root>\Projects            the default projects folder (-ProjectsPath elsewhere)
#   <root>\.env, .env.local, <service>.exe, <service>.xml   this machine's settings
# Updating builds the next version in versions\ and re-points current, which
# nothing holding the old folder open can block.
#
# DELETING NEAR JUNCTIONS. Older PowerShell builds had a well-known bug where
# Remove-Item -Recurse on a junction deleted the CONTENTS OF THE TARGET. This
# installer runs on whatever Windows a machine has, so nothing below relies on
# it: a junction is only removed as a link, trees only with rmdir /s.

function Test-IsJunction {
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $false }
    return [bool]((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Get-JunctionTarget {
    param([string]$Path)
    $target = (Get-Item -LiteralPath $Path -Force).Target
    if ($target -is [array]) { $target = $target[0] }
    return ("$target").TrimEnd('\')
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

# A LINK THAT NAMES THE RIGHT FOLDER BUT READS EMPTY (Server-B, 2026-10-31):
# reading through it returned an empty folder, so this installer saw no Clarity
# there - while the folder it named was whole. Before anything reads the install
# through <root>\current, a known file is read through it; if that fails and the
# folder is whole, the link is rebuilt to the same folder.
# (scripts/update-swap.ps1 and lib/installLayout.js do the same.)
function Repair-CurrentLink {
    param([string]$Root)
    $current = Join-Path $Root 'current'
    $probe = 'clarity-server\package.json'
    if (-not (Test-IsJunction $current) -or (Test-Path -LiteralPath (Join-Path $current $probe))) { return }
    $target = Get-JunctionTarget $current
    if (-not (Test-Path -LiteralPath (Join-Path $target $probe))) { return }
    Write-Host "  $current names $target, which is whole, but reads empty through the link - rebuilding the link" -ForegroundColor Yellow
    [IO.Directory]::Delete($current, $false)   # the link itself, never what it names
    New-Item -ItemType Junction -Path $current -Target $target -ErrorAction Stop | Out-Null
    if (-not (Test-Path -LiteralPath (Join-Path $current $probe))) { throw "Rebuilt $current -> $target, and it still reads empty through the link" }
}

# Delete a real directory tree WITHOUT following junctions inside it (rmdir /s
# removes a nested junction as a link and goes no further). A junction at the
# root is removed as a link, never through.
function Remove-TreeSafely {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if (Test-IsJunction $Path) { [IO.Directory]::Delete($Path, $false); return }
    $null = Invoke-Native { & cmd.exe /c rmdir /s /q $Path }
    if (Test-Path -LiteralPath $Path) { throw "Could not remove $Path (something is holding it open)" }
}

# Point <root>\current at a version folder - only once that folder is complete,
# so a failed install never leaves current naming a broken tree.
function Complete-InstallLayout {
    param([string]$Root, [string]$Folder)
    $current = Join-Path $Root 'current'
    if (Test-IsJunction $current) { [IO.Directory]::Delete($current, $false) }
    New-Item -ItemType Junction -Path $current -Target $Folder -ErrorAction Stop | Out-Null
    if ((Get-JunctionTarget $current) -ine $Folder.TrimEnd('\')) { throw "$current does not point at $Folder" }
    # start-clarity.bat and stop-clarity.bat at the top (issue #57), by the
    # package's own script - with Bypass, as a new Windows refuses script files.
    # A package from before them has no script: nothing to write.
    $script_ = Join-Path $Folder 'scripts\root-commands.ps1'
    if (-not (Test-Path -LiteralPath $script_)) { return }
    $said = Invoke-Native { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script_ -Root $Root }
    if ($LASTEXITCODE -ne 0) { Say "[WARN] start-clarity.bat and stop-clarity.bat were not written in ${Root}: $(@($said) -join ' ')" 'Yellow' }
}

# --- update: ONE path, side by side -----------------------------------------
#
# This installer used to update by overwriting the live install in place and
# running npm install and a build on top of it - a failure left a half-updated
# server, and on a migrated machine it would have written straight into the
# running version. Updates now go through the side-by-side updater only: build
# the new version in <root>\versions, prove it, switch, roll back on failure.
# One update path, not two that disagree.
# What the updater is run with. -Port only when it was given: its default
# (3001) is a fresh install's, and handed to the updater it would name
# production's port for every install. Not given, the updater finds the port
# itself. Given, it used to be dropped here - a laptop's update refused "Pass
# -Port <n>" with -Port 3001 on the command line (2026-12-06).
function Get-UpdaterArgs {
    param([string]$Updater, [string]$Path, [bool]$AgentsOnlyRun, [string]$OnlyAgents)
    $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Updater,
           '-InstallPath', $Path, '-Channel', $Channel, '-RoleFromInstall')
    if ($PackagePath) { $a += @('-PackagePath', $PackagePath) }
    if ($PackageSha256) { $a += @('-PackageSha256', $PackageSha256) }
    if ($AgentsOnlyRun) { $a += '-AgentsOnly' }
    elseif ($UpdateAgents -or $InstallAgents -or $OnlyAgents) { $a += '-UpdateAgents' }
    if ($InstallAgents) { $a += @('-InstallAgents', $InstallAgents) }
    if ($OnlyAgents) { $a += @('-OnlyAgents', $OnlyAgents) }
    if ($InstallerOptions.ContainsKey('Port')) { $a += @('-Port', "$Port") }
    return , $a
}

function Invoke-SideBySideUpdate {
    param([string]$Path)
    try { $Path = Resolve-InstallRoot $Path } catch { Write-Host $_.Exception.Message -ForegroundColor Red; return 1 }
    Repair-CurrentLink $Path
    if (-not (Test-Path -LiteralPath (Join-Path $Path 'current\clarity-server'))) {
        Write-Error "No Clarity install at $Path"
        return 1
    }
    Open-InstallLog $Path
    Write-Detail "Updating Clarity in $Path (side by side)"
    # Only the agents chosen (Update-Existing), or all of them.
    $agentsOnlyRun = $AgentsOnly -or $script:AgentsOnlyRun
    $onlyAgents = "$script:UpdateAgentsOnly"

    # The updater runs from the install's work folder, <root>\update: outside
    # every version, so nothing it removes is held by it.
    $work = Join-Path $Path 'update'
    New-Item -ItemType Directory -Path $work -Force | Out-Null
    $updater = Join-Path $work 'update-swap.ps1'
    # The agents' updater sits beside it: update-swap runs it from its own folder.
    $agentsUpdater = Join-Path $work 'update-agents.ps1'
    if ($UpdaterPath) {
        Copy-Item -LiteralPath $UpdaterPath -Destination $updater -Force
        $besideIt = Join-Path (Split-Path -Parent $UpdaterPath) 'update-agents.ps1'
        if (Test-Path -LiteralPath $besideIt) { Copy-Item -LiteralPath $besideIt -Destination $agentsUpdater -Force }
    } elseif ($PackagePath) {
        # A LOCAL PACKAGE CARRIES ITS OWN UPDATER. The channel's may be
        # older than the package and not know the options passed to it below
        # (NamedParameterNotFound). A copy is checked against -PackageSha256
        # first (a mismatch deletes the copy, never the package given), so no
        # script from a package that does not match runs.
        $checked = Join-Path $work 'package-for-updater.zip'
        try {
            Copy-Item -LiteralPath $PackagePath -Destination $checked -Force
            Assert-PackageFingerprint -Zip $checked -Sha256 $PackageSha256
            Copy-PackageScript -Zip $checked -Name 'update-swap.ps1' -Destination $updater
            Copy-PackageScript -Zip $checked -Name 'update-agents.ps1' -Destination $agentsUpdater -Optional
        } catch {
            Write-Error "$($_.Exception.Message) Nothing was changed."
            return 1
        } finally {
            Remove-Item -LiteralPath $checked -Force -ErrorAction SilentlyContinue
        }
    } else {
        Write-Detail "Fetching the latest updater ($Channel channel)..."
        try {
            Save-Download -Url "$BaseUrl/update-swap.ps1" -Path $updater
            if ($UpdateAgents -or $agentsOnlyRun -or $InstallAgents -or $onlyAgents) { Save-Download -Url "$BaseUrl/update-agents.ps1" -Path $agentsUpdater }
        } catch {
            Write-Error "$($_.Exception.Message) Nothing was changed."
            Write-NotFinished -What 'update' -Retry (Get-InstallerCommand)
            return 1
        }
    }

    # Asked for now, in the running install: the updater carries the request
    # into the new version, which fetches it as it starts.
    if ($WithKokoro) { Request-KokoroVoice -Folder (Join-Path $Path 'current') -Why 'install.ps1 -WithKokoro' }

    $updaterArgs = Get-UpdaterArgs -Updater $updater -Path $Path -AgentsOnlyRun $agentsOnlyRun -OnlyAgents $onlyAgents

    $previous = (Get-Location).Path
    [Environment]::CurrentDirectory = $work   # release this process's hold on the install
    Set-Location -LiteralPath $work
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'       # the updater's stderr must not abort us
    try {
        # Each line to the log (and the screen at debug), NEVER the pipeline. Left
        # in the pipeline, every line the updater prints became part of this
        # function's return value, and `exit` was handed a list instead of a
        # number - so a FAILED update exited 0.
        & powershell.exe @updaterArgs 2>&1 | ForEach-Object { Write-Detail "$_" }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
        Set-Location -LiteralPath $previous -ErrorAction SilentlyContinue
    }

    $result = $null
    try { $result = [IO.File]::ReadAllText((Join-Path $work 'last-result.json')).TrimStart([char]0xFEFF) | ConvertFrom-Json } catch { }
    if ($code -eq 0) {
        if ($agentsOnlyRun) { Say 'The agents are updated.' }
        else { Say "Clarity in $Path is updated to $(Get-LocalVersion -Path (Join-Path $Path 'current'))." }
    } else {
        if ($result -and $result.message) { Say "$($result.message)" 'Red' }
        Write-NotFinished -What 'update' -Retry (Get-InstallerCommand) -Detail "exit $code; details: $work"
    }
    return $code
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

# A FRESH INSTALL ASKS: the notice
# first, the question last, default yes. -WithKokoro is yes and -NoKokoro no,
# without asking; a run that cannot ask (-Yes, or no console) takes the default.
# Whenever it is installed the notice is shown, asked or not: it includes
# GPL-3.0 code. Updates never ask: a server keeps what it had
# (scripts/update-swap.ps1 Copy-KokoroRequest).
$KokoroNotice = @(
    "The Kokoro voice sounds more natural than the Windows voice. It's about 6 MB now, plus a 90 MB speech model the first time it speaks.",
    'It includes eSpeak NG, licensed under the GPL-3.0; its licence and source details are in Settings, About, Third-party licences.'
)
function Get-KokoroChoice {
    if ($NoKokoro) { return $false }
    foreach ($line in $KokoroNotice) { Say $line }
    if ($WithKokoro) { return $true }
    return (Read-YesNo 'Install the Kokoro voice?' $true)
}

# --- a setup that did not finish --------------------------------------
#
# A laptop (rc19): the service setup's download dropped, and the installer still
# printed pairing steps for a server that was not running. A setup that does not
# finish ends with ONE line: that it did not, and the exact command that carries
# on from where it stopped. Nothing after it.
function Write-NotFinished {
    param([string]$What, [string]$Retry, [switch]$Admin, [string]$Detail = '')
    $why = if ($Detail) { " ($Detail)" } else { '' }
    $where = if ($Admin) { 'run this in an administrator terminal' } else { 'run' }
    $script:InstallExit = 1
    Write-Host "[ERROR] The $What did NOT finish$why. To carry on, ${where}: $Retry  (files already downloaded are kept, so they are not downloaded again)" -ForegroundColor Red
}

# The command that runs this installer again as it was run: the same file with
# the same options, or the one-line install when it came through irm | iex.
function Get-InstallerCommand {
    if (-not $InstallerFile) { return "irm $BaseUrl/install.ps1 | iex" }
    $options = foreach ($name in $InstallerOptions.Keys) {
        $value = $InstallerOptions[$name]
        if ($value -is [switch]) { if ($value.IsPresent) { "-$name" } } else { "-$name `"$value`"" }
    }
    return ((@("& `"$InstallerFile`"") + @($options)) -join ' ')
}

# --- self-test ---------------------------------------------------------------
#
# The install-layout and removal logic, checked on real junctions in a scratch
# folder. Run by the server test suite, so `npm run verify` covers it.
function Invoke-InstallerSelfTest {
    $script:fails = 0
    function Check { param([string]$Name, [bool]$Ok)
        if ($Ok) { Write-Host "PASS  $Name" } else { Write-Host "FAIL  $Name"; $script:fails++ } }

    $t = Join-Path ([IO.Path]::GetTempPath()) ('installer-selftest-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $t -Force | Out-Null
    try {
        # A local package's own updater: its scripts\update-swap.ps1, never the channel's.
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $pkgDir = Join-Path $t 'pkg'
        New-Item -ItemType Directory -Path (Join-Path $pkgDir 'scripts') -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $pkgDir 'scripts\update-swap.ps1') -Value 'param([string]$PackageSha256) # the package''s own' -Encoding ASCII
        $pkgZip = Join-Path $t 'pkg.zip'
        [IO.Compression.ZipFile]::CreateFromDirectory($pkgDir, $pkgZip)
        $gotUpdater = Join-Path $t 'got-update-swap.ps1'
        Copy-PackageScript -Zip $pkgZip -Name 'update-swap.ps1' -Destination $gotUpdater
        Check 'a local package: its own scripts\update-swap.ps1 is the updater' ((Get-Content -Raw -LiteralPath $gotUpdater) -match "the package's own")
        $noAgents = Join-Path $t 'got-update-agents.ps1'
        Copy-PackageScript -Zip $pkgZip -Name 'update-agents.ps1' -Destination $noAgents -Optional
        Check 'a local package: a missing optional script is skipped' (-not (Test-Path -LiteralPath $noAgents))
        $missing = ''; try { Copy-PackageScript -Zip $pkgZip -Name 'nope.ps1' -Destination $noAgents } catch { $missing = $_.Exception.Message }
        Check 'a local package: a missing required script is refused by name' ($missing -match 'no scripts\\nope\.ps1')

        # The updater is told the port only when it was given (2026-12-06).
        & {
            $InstallerOptions = @{ Port = 3001 }; $Port = 3001; $PackagePath = 'C:\x\pkg.zip'; $PackageSha256 = 'ab'
            $given = Get-UpdaterArgs -Updater 'C:\w\update-swap.ps1' -Path 'C:\Clarity'
            Check 'update: a -Port given is passed to the updater' (($given -join ' ') -cmatch ' -Port 3001$')
            $InstallerOptions = @{}
            $notGiven = Get-UpdaterArgs -Updater 'C:\w\update-swap.ps1' -Path 'C:\Clarity'
            Check 'update: no -Port given, none is passed - its default is not this install''s port' ($notGiven -notcontains '-Port')
        }

        # THE INSTALL ROOT: the root, <root>\current or <root>\versions\<version>
        # give the root; an old-layout install, and a folder that cannot be a root, are refused.
        $r = Join-Path $t 'Root'
        New-Item -ItemType Directory -Path (Join-Path $r 'versions\0.8.22-beta') -Force | Out-Null
        Check 'root: a new folder, <root>\current and <root>\versions\<version> all give the root' (((Resolve-InstallRoot (Join-Path $t 'New')) -eq (Join-Path $t 'New')) -and ((Resolve-InstallRoot "$r\current") -eq $r) -and ((Resolve-InstallRoot "$r\versions\0.8.22-beta\") -eq $r) -and ((Resolve-InstallRoot "$r\") -eq $r))
        $oldReal = Join-Path $t 'OldReal'; New-Item -ItemType Directory -Path (Join-Path $oldReal 'clarity-server') -Force | Out-Null
        $oldTarget = Join-Path $t 'OldLink-0.8.21-beta'; New-Item -ItemType Directory -Path (Join-Path $oldTarget 'clarity-server') -Force | Out-Null
        $oldLink = Join-Path $t 'OldLink'; New-Item -ItemType Junction -Path $oldLink -Target $oldTarget | Out-Null
        $said = foreach ($p in $oldReal, $oldLink, $oldTarget) { try { Resolve-InstallRoot $p } catch { $_.Exception.Message } }
        Check 'root: an old-layout install (a real folder, its junction, its version folder) is refused with the one line' ((@($said).Count -eq 3) -and ($said[0] -ceq "$oldReal is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.") -and ($said[1] -ceq "$oldLink is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.") -and ($said[2] -ceq "$oldTarget is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed."))
        $proj = Join-Path $t 'Proj'; New-Item -ItemType Directory -Path $proj -Force | Out-Null; [IO.File]::WriteAllText((Join-Path $proj 'projects.json'), '{}')
        $said = foreach ($p in 'C:\', "$r\versions", $proj) { try { Resolve-InstallRoot $p } catch { $_.Exception.Message } }
        Check 'root: a drive, a versions folder or a projects folder cannot be a root' ((@($said).Count -eq 3) -and ($said[0] -ceq 'C: cannot be a Clarity install folder. Give a folder of its own, such as C:\Clarity. Nothing was changed.') -and ($said[1] -ceq "$r\versions cannot be a Clarity install folder. Give a folder of its own, such as C:\Clarity. Nothing was changed.") -and ($said[2] -ceq "$proj cannot be a Clarity install folder. Give a folder of its own, such as C:\Clarity. Nothing was changed."))
        $before = @(Get-ChildItem -LiteralPath $oldReal -Recurse -Force | ForEach-Object FullName) -join '|'
        $code = Invoke-SideBySideUpdate -Path $oldReal 6>$null
        Check 'root: updating an old-layout install is refused, and nothing in it is written' (($code -eq 1) -and ((@(Get-ChildItem -LiteralPath $oldReal -Recurse -Force | ForEach-Object FullName) -join '|') -ceq $before) -and -not (Test-Path (Join-Path $oldReal 'update')))
        [IO.Directory]::Delete($oldLink, $false)

        # WHO A NEW SERVER IS, AND WHAT ITS FIRST RUN INHERITS (2026-11-21): run from
    # a shell that held another server's settings, the first run started on
    # that server's port and saved that server's id into the new install.
    # The FULL host name: Windows' NetBIOS name ([Environment]::MachineName) stops
    # at 15 letters, so a 21-letter name like "my-long-laptop-name1" was cut to 15. A short
    # name looks the same both ways, so the code is checked as well as the answer.
    $machine = [System.Net.Dns]::GetHostName().ToLower()
    Check 'name: the default is this computer''s name' ((Get-ServerName -Name '') -eq $machine)
    Check 'name: the default is the full host name, never the 15-letter NetBIOS name' ((Get-Command Get-ServerName).Definition -notmatch 'MachineName')
    $nodeName = (& node -e "process.stdout.write(require('os').hostname().toLowerCase())" 2>$null)
    Check 'name: the default is the name the server knows itself by (os.hostname)' ($nodeName -eq $machine)
    # (2): after the localhost link, how to pair from another device - by this install's own commands.
    Check 'pair elsewhere: the line names this install''s commands' ((Get-PairElsewhereLine -Path 'C:\Clarity' -ServerPort 3001) -eq 'To pair another device: run "C:\Clarity\bin\clarity-access.cmd" open-network in an administrator terminal (for the firewall rule), then "C:\Clarity\bin\clarity-pair.cmd" --print in any terminal')
    Check 'pair elsewhere: off port 3001 both commands are given the port' ((Get-PairElsewhereLine -Path 'C:\Clarity' -ServerPort 3008) -eq 'To pair another device: run "C:\Clarity\bin\clarity-access.cmd" open-network --port 3008 in an administrator terminal (for the firewall rule), then "C:\Clarity\bin\clarity-pair.cmd" --print --port 3008 in any terminal')
    Check 'name: with -Role dev the default is still the computer''s name: the page adds the role' ((Get-ServerIdentity -Name '' -Id '' -Role 'dev').Name -eq $machine)
    Check 'name: a name given is used as given' ((Get-ServerName -Name 'Home Server') -eq 'Home Server')
    $idA = New-ServerId -Name 'Home Server (dev)'; $idB = New-ServerId -Name 'Home Server (dev)'
    Check 'id: a new id is made from the name' ($idA -cmatch '^home-server-dev-[a-z2-9]{4}$')
    Check 'id: two installs with one name get different ids' ($idA -ne $idB)
    Check 'id: a name with nothing usable still gives a valid id' ((New-ServerId -Name '***') -cmatch '^server-[a-z2-9]{4}$')
    Check 'id: a long name gives an id the server accepts' ((New-ServerId -Name ('x' * 200)) -cmatch '^[a-z0-9][a-z0-9-]{0,62}$')
    $refusedId = ''; try { $null = Get-ServerIdentity -Name 'laptop' -Id 'Not An Id' -Role '' } catch { $refusedId = $_.Exception.Message }
    Check 'id: a -ServerId the server would refuse is refused by the installer' ($refusedId -like '*lowercase letters, digits*')

    # A FRESH INSTALL IS A NEW SERVER (H3): an earlier server's access file is moved aside; its own id keeps it.
    $prof = Join-Path $t 'profile'; New-Item -ItemType Directory -Path $prof -Force | Out-Null
    $af = Join-Path $prof 'access-3008.json'
    $old = '{"server_id":"workstation-dev-ab2c","keys":[{"key_id":"k-aaaaaaaaaa"}],"members":[{"server_id":"home-server"}],"listen":"network"}'
    [IO.File]::WriteAllText($af, $old)
    $kept = Initialize-AccessFile -File $af -Id 'workstation-dev-ab2c' -ServerPort 3008
    Check 'access file: an install given the id the file belongs to keeps it, and says so' (($kept -like '*so its paired devices stay*') -and ((Get-Content -LiteralPath $af -Raw) -eq $old))
    $moved = Initialize-AccessFile -File $af -Id 'workstation-dev-zz9q' -ServerPort 3008
    $asideFiles = @(Get-ChildItem -LiteralPath $prof -Filter 'access-3008.before-*.json')
    $now = Get-Content -LiteralPath $af -Raw | ConvertFrom-Json
    Check 'access file: a new id moves an earlier server''s keys and members aside, and says where' (($asideFiles.Count -eq 1) -and ((Get-Content -LiteralPath $asideFiles[0].FullName -Raw) -eq $old) -and ($moved -like "*was moved to $($asideFiles[0].FullName)*"))
    Check 'access file: the new server starts locked, with no devices, under its own id' (($now.server_id -eq 'workstation-dev-zz9q') -and (@($now.keys).Count -eq 0) -and (@($now.members).Count -eq 0) -and ($now.listen -eq 'this-computer'))
    $again = Initialize-AccessFile -File $af -Id 'workstation-dev-qq3r' -ServerPort 3008
    Check 'access file: any earlier server''s file is moved aside, even one with no devices' ($again.StartsWith('Locked, with no paired devices') -and (@(Get-ChildItem -LiteralPath $prof -Filter 'access-3008.before-*.json').Count -eq 2))
    [IO.File]::WriteAllText($af, '{"keys":[{"key_id":"k-bbbbbbbbbb"}],"members":[]}')
    $null = Initialize-AccessFile -File $af -Id 'workstation-dev-ab2c' -ServerPort 3008
    Check 'access file: one that names no server is not kept, even for a -ServerId' (@(Get-ChildItem -LiteralPath $prof -Filter 'access-3008.before-*.json').Count -eq 3)
    # A laptop, rc30 (2026-12-06): a server's file is step 2 - its devices in `set`,
    # its key pair in `identity`, no `keys` - and the installer overwrote it.
    $step2 = '{"step":2,"server_id":"laptop-test-k7mp","identity":{"public_key":"pub","private_key":"priv"},"counter":4,"set":{"v":2,"bodies":[{"records":[{"key_id":"k-cccccccccc"}]}]},"listen":"this-computer"}'
    [IO.File]::WriteAllText($af, $step2)
    $s2Said = Initialize-AccessFile -File $af -Id 'laptop-test-n3wq' -ServerPort 3008
    $s2Aside = @(Get-ChildItem -LiteralPath $prof -Filter 'access-3008.before-*.json' | Where-Object { [IO.File]::ReadAllText($_.FullName) -ceq $step2 })
    Check 'access file: a server''s step 2 file (devices in its set, no keys) is moved aside whole, never overwritten, and where it went is in the install log' (($s2Aside.Count -eq 1) -and $s2Said.StartsWith('Locked, with no paired devices') -and ($s2Said -like "*was moved to $($s2Aside[0].FullName)*") -and ((Get-Content -LiteralPath $af -Raw | ConvertFrom-Json).server_id -eq 'laptop-test-n3wq'))
    [IO.File]::WriteAllText($af, 'not json {')
    $null = Initialize-AccessFile -File $af -Id 'laptop-test-p4rs' -ServerPort 3008
    Check 'access file: one that cannot be read is moved aside too, never lost' (@(Get-ChildItem -LiteralPath $prof -Filter 'access-3008.before-*.json' | Where-Object { [IO.File]::ReadAllText($_.FullName) -ceq 'not json {' }).Count -eq 1)
    Check 'access file: the move aside goes to the install log only - the installer says only [*] lines' (((Get-Command Complete-FreshInstall).Definition -match [regex]::Escape("if (`$said.StartsWith('[*]')) { Say `$said 'Yellow' } else { Write-Detail `$said }")) -and -not $moved.StartsWith('[*]') -and -not $s2Said.StartsWith('[*]'))

    $shell = @{ SERVER_PORT = '3001'; HTTPS_PORT = '3401'; CLARITY_ROLE = 'prod'; CLARITY_SERVER_ID = 'home-server'; SERVER_ID = 'home-server'; SERVER_NAME = 'home-server'; BIND_HOST = '0.0.0.0'; PROJECTS_ROOT = 'C:\elsewhere'; CORS_ORIGINS = 'http://home-server'; CLARITY_ACCESS = 'unlocked'; CLARITY_ENV_FILE = 'C:\elsewhere\.env' }
    $before = @{}
    foreach ($n in $shell.Keys) { $before[$n] = [Environment]::GetEnvironmentVariable($n); [Environment]::SetEnvironmentVariable($n, $shell[$n]) }
    try {
        $who = Get-ServerIdentity -Name '' -Id '' -Role 'dev'
        $lines = Get-FirstRunSettings -ProjectsPath 'C:\Clarity\Projects' -ServerPort 3008 -Identity $who
        Check 'first run: the port is written, whatever the port' ((($lines -contains 'SERVER_PORT=3008') -and ($lines -contains 'HTTPS_PORT=3408')) -and ((Get-FirstRunSettings -ProjectsPath 'C:\p' -ServerPort 3001 -Identity $who) -contains 'SERVER_PORT=3001'))
        Check 'first run: the id is new, never the shell''s' ((@($lines | Where-Object { $_ -cmatch "^CLARITY_SERVER_ID=$machine-[a-z2-9]{4}$" }).Count -eq 1) -and -not ($lines -match 'home-server'))
        Check 'first run: the name and the role are the install''s own' (($lines -contains "SERVER_NAME=$machine") -and ($lines -contains 'CLARITY_ROLE=dev') -and ($lines -contains 'PROJECTS_ROOT=C:\Clarity\Projects') -and ($lines -contains 'CLARITY_ACCESS=locked'))
        $given = Get-FirstRunSettings -ProjectsPath 'C:\p' -ServerPort 3008 -Identity (Get-ServerIdentity -Name 'laptop' -Id 'laptop-one' -Role '')
        Check 'first run: -ServerName and -ServerId are written as given, and no role when none was given' (($given -contains 'SERVER_NAME=laptop') -and ($given -contains 'CLARITY_SERVER_ID=laptop-one') -and -not ($given -match '^CLARITY_ROLE='))
        # ONE SERVICE PER INSTALL (2026-11-21): the .env names the install's own service.
        Check 'service: a fresh install records its role''s service name' (($lines -contains 'CLARITY_SERVICE_NAME=ClarityServer-dev') -and ($given -contains 'CLARITY_SERVICE_NAME=ClarityServer') -and ((Get-FirstRunSettings -ProjectsPath 'C:\p' -ServerPort 3009 -Identity (Get-ServerIdentity -Name '' -Id '' -Role 'test')) -contains 'CLARITY_SERVICE_NAME=ClarityServer-test'))
        Check 'service: -ServiceName is recorded as given' ((Get-FirstRunSettings -ProjectsPath 'C:\p' -ServerPort 3010 -Identity (Get-ServerIdentity -Name '' -Id '' -Role 'dev' -Service 'ClarityServer-dev2')) -contains 'CLARITY_SERVICE_NAME=ClarityServer-dev2')
        $refusedService = ''; try { $null = Get-ServerIdentity -Name '' -Id '' -Role 'dev' -Service "x' OR Name='ClarityServer" } catch { $refusedService = $_.Exception.Message }
        Check 'service: a -ServiceName Windows would not take is refused' ($refusedService -like '-ServiceName must be*')
        Check 'service: an .env that already names its service keeps it' ((Merge-FirstRunSettings -Existing @('CLARITY_SERVICE_NAME=ClarityServer-mine') -Settings $lines) -contains 'CLARITY_SERVICE_NAME=ClarityServer-mine')
        # An .env already there keeps its own id and port; only what is missing is added.
        $merged = Merge-FirstRunSettings -Existing @('# mine', 'CLARITY_SERVER_ID=kept-id', 'CLARITY_ACCESS=unlocked', 'GH_TOKEN=x') -Settings $lines
        Check 'first run: an .env already there keeps its id; locked replaces its access line; the rest is added' (($merged -contains 'CLARITY_SERVER_ID=kept-id') -and ($merged -contains 'CLARITY_ACCESS=locked') -and -not ($merged -contains 'CLARITY_ACCESS=unlocked') -and ($merged -contains 'SERVER_PORT=3008') -and ($merged -contains 'GH_TOKEN=x') -and (@($merged | Where-Object { $_ -match '^CLARITY_SERVER_ID=' }).Count -eq 1))
        # What a process started for the first run inherits: none of the shell's Clarity settings.
        $seen = Invoke-WithoutClaritySettings { & cmd.exe /d /c set }
        $leaked = @($seen | Where-Object { $_ -match '^(SERVER_PORT|HTTPS_PORT|SERVER_NAME|SERVER_ID|BIND_HOST|PROJECTS_ROOT|CORS_ORIGINS|CLARITY_[A-Z_]*)=' })
        Check 'first run: the server is started with none of the shell''s Clarity settings' (($leaked.Count -eq 0) -and (@($seen | Where-Object { $_ -match '^(?i)path=' }).Count -eq 1))
        Check 'first run: the shell gets its own settings back' (($env:SERVER_PORT -eq '3001') -and ($env:CLARITY_SERVER_ID -eq 'home-server') -and ($env:CLARITY_ROLE -eq 'prod') -and ($env:PROJECTS_ROOT -eq 'C:\elsewhere'))
    } finally {
        foreach ($n in $shell.Keys) { [Environment]::SetEnvironmentVariable($n, $before[$n]) }
    }

    # THE MACHINE'S SETTINGS FILE (2026-11-21), in a scratch ProgramData, with
    # Windows' service list stood in for inside this block only.
    & {
        $pd = Join-Path $t 'ProgramData'
        $machineFile = Join-Path $pd 'Clarity\machine.env'
        $prodInstall = Join-Path $t 'prod-install'; New-Item -ItemType Directory -Path $prodInstall -Force | Out-Null
        $definition = '<service><id>ClarityServer</id><env name="USERPROFILE" value="C:\Users\example"/><env name="PATH" value="C:\Program Files\nodejs;C:\Tools"/>' +
            '<env name="CLAUDE_CMD_PATH" value="C:\Tools\claude.cmd"/><env name="RECIPEBOOK_HOME" value="C:\track #1"/><env name="PYTHONUTF8" value="1"/>' +
            '<env name="SERVER_PORT" value="3001"/><env name="CLARITY_ROLE" value="prod"/><env name="BIND_HOST" value="0.0.0.0"/><env name="PROJECTS_ROOT" value="C:\p"/></service>'
        [IO.File]::WriteAllText((Join-Path $prodInstall 'ClarityServer.xml'), $definition)
        $script:svcLookups = @()
        $script:fakeServices = @{ 'ClarityServer' = [pscustomobject]@{ Name = 'ClarityServer'; PathName = "`"$prodInstall\ClarityServer.exe`"" } }
        function Get-CimInstance { param([string]$ClassName, [string]$Filter, $ErrorAction)
            $script:svcLookups += $Filter
            if ($Filter -match "^Name='([^']*)'$" -and $script:fakeServices.ContainsKey($Matches[1])) { return $script:fakeServices[$Matches[1]] } }

        Check 'machine settings: it lives in ProgramData, outside every install' ((Get-MachineEnvPath) -eq (Join-Path $env:ProgramData 'Clarity\machine.env'))
        $said = Initialize-MachineEnv -File $machineFile -ServiceNames @('ClarityServer-dev', 'ClarityServer')
        $made = @(Get-Content -LiteralPath $machineFile)
        Check 'machine settings: made from the current service''s environment, this install''s first' (($said -like "*made from the ClarityServer service's environment") -and (($script:svcLookups -join '|') -ceq "Name='ClarityServer-dev'|Name='ClarityServer'"))
        Check 'machine settings: the environment is in it, a # value quoted to read back whole' (($made -contains 'USERPROFILE=C:\Users\example') -and ($made -contains 'PATH=C:\Program Files\nodejs;C:\Tools') -and ($made -contains 'CLAUDE_CMD_PATH=C:\Tools\claude.cmd') -and ($made -contains "RECIPEBOOK_HOME='C:\track #1'") -and ($made -contains 'PYTHONUTF8=1'))
        Check 'machine settings: a server''s own settings are never written to it' (-not ($made -match '^(SERVER_PORT|CLARITY_ROLE|BIND_HOST|PROJECTS_ROOT)='))
        $acl = @((Get-Acl -LiteralPath (Split-Path -Parent $machineFile)).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value })
        Check 'machine settings: its folder is readable only by this account, administrators and SYSTEM' ((@($acl | Where-Object { $_ -notin @('S-1-5-32-544', 'S-1-5-18', [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) }).Count -eq 0) -and ($acl -contains 'S-1-5-18'))
        [IO.File]::WriteAllText($machineFile, "# mine`r`nPATHEXT=.EXE`r`n")
        $said = Initialize-MachineEnv -File $machineFile -ServiceNames @('ClarityServer')
        Check 'machine settings: one already there is kept exactly as it is' (($said -like '*kept as it is*') -and ([IO.File]::ReadAllText($machineFile) -ceq "# mine`r`nPATHEXT=.EXE`r`n"))
        $script:fakeServices = @{}
        $empty = Join-Path $pd 'Other\machine.env'
        $said = Initialize-MachineEnv -File $empty -ServiceNames @('ClarityServer')
        Check 'machine settings: with no service, an empty file that says what goes in it' (($said -like '*empty for now*') -and (@(Get-Content -LiteralPath $empty | Where-Object { $_ -and -not $_.StartsWith('#') }).Count -eq 0))

        # A FOLDER THAT WAS ALREADY THERE, readable by every local user (review H2):
        # the file itself is still limited before anything goes in it.
        $script:fakeServices = @{ 'ClarityServer' = [pscustomobject]@{ Name = 'ClarityServer'; PathName = "`"$prodInstall\ClarityServer.exe`"" } }
        $preFolder = Join-Path $pd 'Already'; New-Item -ItemType Directory -Path $preFolder -Force | Out-Null
        $null = Invoke-Native { & icacls.exe $preFolder /grant '*S-1-5-32-545:(OI)(CI)R' }
        $pre = Join-Path $preFolder 'machine.env'
        $said = Initialize-MachineEnv -File $pre -ServiceNames @('ClarityServer')
        $fileAcl = @((Get-Acl -LiteralPath $pre).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value })
        Check 'machine settings: in a folder that was already there, the file itself is readable only by this account, administrators and SYSTEM' (($said -like '*made from the ClarityServer service*') -and (@($fileAcl | Where-Object { $_ -notin @('S-1-5-32-544', 'S-1-5-18', [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) }).Count -eq 0) -and ($fileAcl -contains 'S-1-5-18'))

        # icacls failing: the file is deleted and nothing is written (a stand-in, in this block only).
        & {
            $script:icaclsCalls = @()
            function icacls.exe { $script:icaclsCalls += ($args -join ' '); $global:LASTEXITCODE = 5 }
            icacls.exe probe
            $standIn = (($script:icaclsCalls -join '|') -ceq 'probe') -and ($LASTEXITCODE -eq 5)
            Check 'machine settings: the stand-in for a failing icacls is in place' $standIn
            if (-not $standIn) { return }
            $script:icaclsCalls = @()
            $failFile = Join-Path $pd 'Failing\machine.env'
            $said = Initialize-MachineEnv -File $failFile -ServiceNames @('ClarityServer')
            Check 'machine settings: when who can read it cannot be limited, it is deleted, nothing is written, and it says so' (($said -like '`[WARN`] Machine settings: * was not written*') -and -not (Test-Path -LiteralPath $failFile) -and ($script:icaclsCalls.Count -ge 1))
        }
    }

    # AN .ENV ALREADY AT THE ROOT, AND ITS SERVER'S ACCESS FILE (2026-11-21): the
    # first run keeps the server's id, port and settings, and - its own id - its
    # paired devices. In scratch folders, through the functions Complete-FreshInstall uses.
    $mv = Join-Path $t 'move'
    $link = Join-Path $mv 'Clarity-dev'; $oldFolder = Join-Path $link 'versions\0.8.20-beta'
    New-Item -ItemType Directory -Path (Join-Path $oldFolder 'clarity-server') -Force | Out-Null
    $oldEnv = "PROJECTS_ROOT=C:\Clarity\Projects`r`nSERVER_PORT=3008`r`nHTTPS_PORT=3408`r`nSERVER_NAME=workstation`r`nCLARITY_SERVER_ID=workstation-dev-ab2c`r`nCLARITY_ROLE=dev`r`nCLARITY_ACCESS=locked`r`nGH_TOKEN=made-up`r`n"
    [IO.File]::WriteAllText((Join-Path $link '.env'), $oldEnv)
    [IO.File]::WriteAllText((Join-Path $link '.env.local'), "SAVED_BY_SERVER=1`r`n")
    New-Item -ItemType Junction -Path (Join-Path $link 'current') -Target $oldFolder | Out-Null
    $moveAccess = Join-Path $mv 'profile\.clarity-server\access-3008.json'
    New-Item -ItemType Directory -Path (Split-Path -Parent $moveAccess) -Force | Out-Null
    $joined = '{"server_id":"workstation-dev-ab2c","keys":[{"key_id":"k-aaaaaaaaaa"}],"members":[{"server_id":"home-server"}],"set_id":"set-one","listen":"network"}'
    [IO.File]::WriteAllText($moveAccess, $joined)

    $carried = @(Get-Content -LiteralPath (Join-Path $link '.env'))
    Check '.env already there: a port that is not the .env''s is refused, before anything changes' (((Get-PortRefusal -Lines $carried -ServerPort 3001) -eq 'The .env here says SERVER_PORT=3008, but this install was given port 3001. Run it again with -Port 3008.') -and ((Get-PortRefusal -Lines $carried -ServerPort 3008) -eq ''))

    $moveSaid = Set-FirstRunFiles -EnvFile (Join-Path $link '.env') -AccessFile $moveAccess -ProjectsPath 'C:\Clarity\Projects' -ServerPort 3008 -Identity (Get-ServerIdentity -Name '' -Id 'workstation-dev-ab2c' -Role 'dev' -Service 'ClarityServer-dev')
    $moved = @(Get-Content -LiteralPath (Join-Path $link '.env'))
    Check '.env already there: the server keeps its id, port, name, access line and settings; its service is added' ((@($moved | Where-Object { $_ -match '^CLARITY_SERVER_ID=' }) -join '|') -ceq 'CLARITY_SERVER_ID=workstation-dev-ab2c' -and (@($moved | Where-Object { $_ -match '^CLARITY_ACCESS=' }) -join '|') -ceq 'CLARITY_ACCESS=locked' -and ($moved -contains 'SERVER_PORT=3008') -and ($moved -contains 'SERVER_NAME=workstation') -and ($moved -contains 'GH_TOKEN=made-up') -and ($moved -contains 'CLARITY_SERVICE_NAME=ClarityServer-dev'))
    Check '.env already there: its access file stays - the lock, its paired devices and its set' ($moveSaid.StartsWith("[*] This computer already has workstation-dev-ab2c's access file for port 3008") -and ([IO.File]::ReadAllText($moveAccess) -ceq $joined) -and (@(Get-ChildItem -LiteralPath (Split-Path -Parent $moveAccess) -Filter '*.before-*').Count -eq 0))
    $m10 = Join-Path $mv 'role-env'; New-Item -ItemType Directory -Path $m10 -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $m10 '.env'), "CLARITY_ROLE=dev`r`n")
    $null = Set-FirstRunFiles -EnvFile (Join-Path $m10 '.env') -AccessFile (Join-Path $m10 'access-3008.json') -ProjectsPath 'C:\p' -ServerPort 3008 -Identity (Get-ServerIdentity -Name '' -Id '' -Role '')
    $byRole = @(Get-Content -LiteralPath (Join-Path $m10 '.env'))
    [IO.File]::WriteAllText((Join-Path $m10 '.env'), "CLARITY_ROLE=dev`r`n")
    $null = Set-FirstRunFiles -EnvFile (Join-Path $m10 '.env') -AccessFile (Join-Path $m10 'access-3008.json') -ProjectsPath 'C:\p' -ServerPort 3008 -Identity (Get-ServerIdentity -Name '' -Id '' -Role '' -Service 'ClarityServer-mine')
    $given = @(Get-Content -LiteralPath (Join-Path $m10 '.env'))
    Check 'service: an .env already there that says dev records dev''s service, unless -ServiceName names one' (($byRole -contains 'CLARITY_SERVICE_NAME=ClarityServer-dev') -and -not ($byRole -contains 'CLARITY_SERVICE_NAME=ClarityServer') -and ($given -contains 'CLARITY_SERVICE_NAME=ClarityServer-mine'))
    Check '.env already there: a server that was unlocked, with its own access file, stays unlocked' ((Merge-FirstRunSettings -Existing @('CLARITY_ACCESS=unlocked') -Settings @('CLARITY_ACCESS=locked') -KeepAccess) -join '|' -ceq 'CLARITY_ACCESS=unlocked')
    $before = [IO.File]::ReadAllText((Join-Path $link '.env'))
    $portErr = ''; try { $null = Set-FirstRunFiles -EnvFile (Join-Path $link '.env') -AccessFile (Join-Path $mv 'profile\.clarity-server\access-3001.json') -ProjectsPath 'C:\p' -ServerPort 3001 -Identity (Get-ServerIdentity -Name '' -Id 'workstation-dev-ab2c' -Role 'dev') } catch { $portErr = $_.Exception.Message }
    Check '.env already there: started on another port than its .env''s, the first run refuses and writes nothing' (($portErr -like 'The .env here says SERVER_PORT=3008*') -and ([IO.File]::ReadAllText((Join-Path $link '.env')) -ceq $before) -and -not (Test-Path (Join-Path $mv 'profile\.clarity-server\access-3001.json')))

    # Building the layout for real.
        $root = Join-Path $t 'Clarity'
        $v1 = Join-Path $root 'versions\0.7.29-beta'
        New-Item -ItemType Directory -Path (Join-Path $v1 'clarity-server') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $v1 'marker.txt'), 'live')
        Complete-InstallLayout -Root $root -Folder $v1
        Check 'a fresh install: <root>\current is a junction to <root>\versions\<version>' ((Test-IsJunction (Join-Path $root 'current')) -and ((Get-JunctionTarget (Join-Path $root 'current')) -ieq $v1))
        Check 'files are reachable through <root>\current' ([IO.File]::ReadAllText((Join-Path $root 'current\marker.txt')) -eq 'live')
        Check 'an installed root is found from current and from its version folder' (((Resolve-InstallRoot (Join-Path $root 'current')) -eq $root) -and ((Resolve-InstallRoot $v1) -eq $root))
        # A link that reads through is left exactly as it is (Repair-CurrentLink;
        # the Server-B state itself - names a whole folder, reads empty - cannot
        # be made on purpose, so lib/installLayout.js tests the rebuild).
        New-Item -ItemType Directory -Path (Join-Path $v1 'clarity-server') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $v1 'clarity-server\package.json'), '{}')
        Repair-CurrentLink $root
        Check 'a current link that reads through is left as it is' ((Test-IsJunction (Join-Path $root 'current')) -and ((Get-JunctionTarget (Join-Path $root 'current')) -ieq $v1))
        $v2 = Join-Path $root 'versions\0.7.30-beta'
        New-Item -ItemType Directory -Path $v2 -Force | Out-Null
        Complete-InstallLayout -Root $root -Folder $v2
        Check 'pointing current at another version replaces only the link' (((Get-JunctionTarget (Join-Path $root 'current')) -ieq $v2) -and ([IO.File]::ReadAllText((Join-Path $v1 'marker.txt')) -eq 'live'))

        # The package's fingerprint, on local files and file:// URLs.
        # Install-Clarity checks with this before it removes, creates or unpacks
        # anything, so a refusal here is a refusal with the machine unchanged.
        $pub = Join-Path $t 'published'
        New-Item -ItemType Directory -Path $pub -Force | Out-Null
        $zip = Join-Path $pub 'clarity-server.zip'
        $url = ([Uri]$zip).AbsoluteUri
        $bytes = [Text.Encoding]::ASCII.GetBytes('a package')
        [IO.File]::WriteAllBytes($zip, $bytes)
        $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
        $site = Join-Path $t 'site'; New-Item -ItemType Directory -Path $site -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $site 'keep.txt'), 'keep')
        $refusal = { param([scriptblock]$Run) try { & $Run; return '' } catch { return $_.Exception.Message } }
        $badSum = ('0' * 64)
        $kept = Join-Path $t 'downloads'
        $got = Join-Path $kept 'clarity-server.zip'

        [IO.File]::WriteAllText("$zip.sha256", "$hash  clarity-server.zip`n")
        $err = & $refusal { $null = Save-ChannelPackage -ZipUrl $url -Folder $kept -PauseSeconds 0 }
        Check 'fingerprint: a download that matches its published fingerprint is installed' ((-not $err) -and (Test-Path -LiteralPath $got))
        Remove-Item -LiteralPath $got
        [IO.File]::WriteAllText("$zip.sha256", "$($hash.ToUpper())  clarity-server.zip`n")
        $err = & $refusal { $null = Save-ChannelPackage -ZipUrl $url -Folder $kept -PauseSeconds 0 }
        Check 'fingerprint: the comparison ignores case' ((-not $err) -and (Test-Path -LiteralPath $got))

        [IO.File]::WriteAllText("$zip.sha256", "$badSum  clarity-server.zip`n")
        $err = & $refusal { $null = Save-ChannelPackage -ZipUrl $url -Folder $kept -PauseSeconds 0 }
        Check 'fingerprint: a mismatch refuses, deletes the zip and leaves the install untouched' (($err -eq 'The download does not match its published fingerprint, so it was not installed.') -and -not (Test-Path -LiteralPath $got) -and -not (Test-Path -LiteralPath "$got.part") -and ([IO.File]::ReadAllText((Join-Path $site 'keep.txt')) -eq 'keep') -and (@(Get-ChildItem -LiteralPath $site).Count -eq 1))

        Remove-Item -LiteralPath "$zip.sha256"
        $err = & $refusal { $null = Save-ChannelPackage -ZipUrl $url -Folder $kept -PauseSeconds 0 }
        Check 'fingerprint: a download with no published fingerprint is refused and deleted' (($err -eq 'No fingerprint was published for this download, so it was not installed.') -and -not (Test-Path -LiteralPath $got))

        $local = Join-Path $t 'local.zip'
        [IO.File]::WriteAllBytes($local, $bytes)
        $err = & $refusal { Assert-PackageFingerprint -Zip $local -Sha256 $badSum }
        Check 'fingerprint: a local package with a wrong -PackageSha256 is refused' (($err -eq 'The download does not match its published fingerprint, so it was not installed.') -and -not (Test-Path -LiteralPath $local))
        [IO.File]::WriteAllBytes($local, $bytes)
        $err = & $refusal { Assert-PackageFingerprint -Zip $local -Sha256 $hash }
        Check 'fingerprint: a local package with the right -PackageSha256 is installed' ((-not $err) -and (Test-Path -LiteralPath $local))
        $err = & $refusal { Assert-PackageFingerprint -Zip $local }
        Check 'fingerprint: a local package with no -PackageSha256 is installed as given' ((-not $err) -and (Test-Path -LiteralPath $local))

        # DOWNLOADS THAT SURVIVE A DROPPED CONNECTION, from a server on this
        # computer's loopback that drops part-way (scripts\download-testserver.ps1).
        . (Join-Path $PSScriptRoot 'scripts\download-testserver.ps1')
        $big = Join-Path $t 'big.bin'
        $blob = New-Object byte[] 300000; (New-Object Random 290).NextBytes($blob); [IO.File]::WriteAllBytes($big, $blob)
        $bigSum = (Get-FileHash -LiteralPath $big -Algorithm SHA256).Hash
        $srv = Start-DownloadTestServer -Routes @{
            '/resumes' = @{ File = $big; Drops = 1; Range = $true }
            '/whole' = @{ File = $big; Drops = 1; Range = $false }
            '/dead' = @{ File = $big; Drops = 3; Range = $true }
        }
        try {
            $to = Join-Path $t 'dl'
            Save-Download -Url "$($srv.Url)/resumes" -Path "$to\a.bin" -Sha256 $bigSum -PauseSeconds 0
            Check 'download: a dropped connection carries on from where it stopped (HTTP Range), and the file is whole' ((($srv.Log -join '|') -eq '/resumes|/resumes 150000') -and ((Get-FileHash -LiteralPath "$to\a.bin" -Algorithm SHA256).Hash -eq $bigSum) -and -not (Test-Path -LiteralPath "$to\a.bin.part"))
            $srv.Log.Clear()
            Save-Download -Url "$($srv.Url)/resumes" -Path "$to\a.bin" -Sha256 $bigSum -PauseSeconds 0
            Check 'download: a finished file that matches is used as it is: nothing is downloaded again' ($srv.Log.Count -eq 0)
            $srv.Log.Clear()
            Save-Download -Url "$($srv.Url)/whole" -Path "$to\b.bin" -Sha256 $bigSum -PauseSeconds 0
            Check 'download: from a server without Range it starts again, and still finishes' ((($srv.Log -join '|') -eq '/whole|/whole 150000') -and ((Get-FileHash -LiteralPath "$to\b.bin" -Algorithm SHA256).Hash -eq $bigSum))
            $srv.Log.Clear()
            $err = & $refusal { Save-Download -Url "$($srv.Url)/dead" -Path "$to\c.bin" -Sha256 $bigSum -Tries 3 -PauseSeconds 0 }
            $partKept = (Test-Path -LiteralPath "$to\c.bin.part") -and ((Get-Item -LiteralPath "$to\c.bin.part").Length -eq 262500)
            Check 'download: one that keeps dropping fails after its tries, says why, and keeps what it saved' (($srv.Log.Count -eq 3) -and ($err -like "The download of $($srv.Url)/dead did not finish after 3 tries (the connection closed after*") -and $partKept -and -not (Test-Path -LiteralPath "$to\c.bin"))
            $srv.Log.Clear()
            Save-Download -Url "$($srv.Url)/dead" -Path "$to\c.bin" -Sha256 $bigSum -PauseSeconds 0
            Check 'download: the next run carries on from what the last one kept' ((($srv.Log -join '|') -eq '/dead 262500') -and ((Get-FileHash -LiteralPath "$to\c.bin" -Algorithm SHA256).Hash -eq $bigSum))
            $srv.Log.Clear()
            $notThere = $null; try { Save-Download -Url "$($srv.Url)/nothing-here" -Path "$to\d.bin" -PauseSeconds 0 } catch { $notThere = $_.Exception }
            Check 'download: an answer that it is not there is final: asked once, not tried again' (($notThere -is [IO.FileNotFoundException]) -and ($srv.Log.Count -eq 1))
        } finally {
            Stop-DownloadTestServer $srv
        }

        # A SETUP THAT DID NOT FINISH ENDS WITH ONE LINE: a laptop's service
        # setup failed on a dropped download, and the installer still printed
        # pairing steps. Complete-FreshInstall, in this block only, with the
        # service setup, the port list and the files it writes stood in for.
        & {
            $script:said = @()
            function Write-Host { param($Object, $ForegroundColor) if ("$Object" -match '^(PASS|FAIL)  ') { Microsoft.PowerShell.Utility\Write-Host $Object } else { $script:said += "$Object" } }
            function Write-Error { param($Message) $script:said += "[ERROR] $Message" }
            function Get-NetTCPConnection { }
            function Set-FirstRunFiles { return 'Locked: this computer only' }
            function Initialize-MachineEnv { return '[OK] machine settings' }
            function Invoke-WithoutClaritySettings { param([scriptblock]$Run) & $Run }
            function Invoke-Native { param([scriptblock]$Command)
                $global:LASTEXITCODE = 1; return '[ERROR] The download of https://example.invalid/WinSW-x64.exe did not finish after 4 tries (the connection closed).' }
            $ServiceName = 'ClarityServer-selftest'; $Port = 39390
            $InstallerFile = 'C:\scratch\install.ps1'; $InstallerOptions = @{ ServiceName = 'ClarityServer-selftest' }
            $fakeInstall = Join-Path $t 'unfinished'
            New-Item -ItemType Directory -Path (Join-Path $fakeInstall 'current\clarity-server') -Force | Out-Null
            $left = Complete-FreshInstall -Path $fakeInstall -ProjectsPath (Join-Path $t 'p')
            Check 'not finished: a service setup that failed says how to carry on, in an administrator terminal' ($left -and ($left.Retry -eq "& `"$fakeInstall\current\setup-service.bat`" -ServiceName ClarityServer-selftest") -and $left.Admin)
            Check 'not finished: nothing about running or pairing is said after it' (@($script:said | Where-Object { $_ -match '(?i)running|pair' }).Count -eq 0)
            $script:said = @()
            Write-NotFinished -What 'install' -Retry $left.Retry -Admin:$left.Admin
            Check 'not finished: one line - it did not finish, the exact command, and downloads are kept' (($script:said.Count -eq 1) -and ($script:said[0] -ceq "[ERROR] The install did NOT finish. To carry on, run this in an administrator terminal: & `"$fakeInstall\current\setup-service.bat`" -ServiceName ClarityServer-selftest  (files already downloaded are kept, so they are not downloaded again)"))
            Check 'not finished: the installer again is the same file with the same options' ((Get-InstallerCommand) -ceq '& "C:\scratch\install.ps1" -ServiceName "ClarityServer-selftest"')
            $InstallerFile = ''
            Check 'not finished: run through irm | iex, the installer again is the one-line install' ((Get-InstallerCommand) -ceq "irm $BaseUrl/install.ps1 | iex")
        }
        $flow = (Get-Command Install-Clarity).Definition
        Check 'not finished: the installer stops at that line - the page and the closing lines come only after a finished first run' (($flow.IndexOf('if ($unfinished)') -gt 0) -and ($flow.IndexOf('if ($unfinished)') -lt $flow.IndexOf('Open-FirstPage -Path')) -and ($flow.IndexOf('Open-FirstPage -Path') -lt $flow.IndexOf('Get-ClosingLines')))

        # -NOSETUP LAYS THE INSTALL OUT COMPLETELY AND DOES NOT START IT (a laptop,
        # rc30): it stopped before the packages and the .env, so the install could
        # not run. Complete-FreshInstall, in this block only, with what starts a
        # server - a process, the service setup, the port check - stood in for.
        & {
            $script:started = @()
            function Initialize-MachineEnv { return 'Machine settings (stand-in)' }
            function Get-NetTCPConnection { $script:started += 'port check' }
            function Start-Process { $script:started += 'process' }
            function Invoke-Native { param([scriptblock]$Command) $script:started += 'service setup' }
            $NoSetup = $true; $ServiceName = ''; $Port = 3011; $ServerName = ''; $ServerId = ''; $Role = 'test'
            $ns = Join-Path $t 'nosetup'
            New-Item -ItemType Directory -Path (Join-Path $ns 'current\clarity-server') -Force | Out-Null
            $heldAccount = $script:ServerAccount
            $script:ServerAccount = @{ UserName = 'example-user'; Profile = (Join-Path $ns 'profile'); Service = '' }
            try { $left = Complete-FreshInstall -Path $ns -ProjectsPath 'C:\p' } finally { $script:ServerAccount = $heldAccount }
            $nsEnv = @(Get-Content -LiteralPath (Join-Path $ns '.env'))
            $nsAccess = Get-Content -LiteralPath (Join-Path $ns 'profile\.clarity-server\access-3011.json') -Raw | ConvertFrom-Json
            Check '-NoSetup: the .env and the access file are written, and nothing is started (no process, no service)' (($null -eq $left) -and ($nsEnv -contains 'SERVER_PORT=3011') -and ($nsEnv -contains 'CLARITY_ROLE=test') -and ($nsEnv -contains 'CLARITY_ACCESS=locked') -and ($nsAccess.listen -eq 'this-computer') -and ($nsAccess.server_id -eq (Get-EnvValue $nsEnv 'CLARITY_SERVER_ID')) -and ($script:started.Count -eq 0))
        }
        Check 'agents: with none picked, the install stops before anything changes' (($flow.IndexOf('Get-ChosenAgents -Have') -gt 0) -and ($flow.IndexOf("No agent was picked") -gt $flow.IndexOf('Get-ChosenAgents -Have')) -and ($flow.IndexOf("No agent was picked") -lt $flow.IndexOf("Installing now.")))
        # THE PACKAGE CARRIES THE SERVER'S PACKAGES (0.9.11): npm on a work computer
        # refused the download (E401, a company registry's sign-in), so Clarity's
        # install runs no npm at all.
        Check 'packages: the package carries the server''s packages - the install runs no npm' ($flow -notmatch '(?i)\bnpm')
        Check 'node: a winget that could not install Node.js says so, not "not on PATH yet"' (($flow.IndexOf('$wingetOk = Invoke-Winget -Verb install -Id ''OpenJS.NodeJS.LTS''') -gt 0) -and ($flow.IndexOf('Node.js was not installed: winget could not install it.') -gt $flow.IndexOf('$wingetOk = Invoke-Winget')) -and ($flow.IndexOf('Node.js was not installed: winget could not install it.') -lt $flow.IndexOf('Node.js was installed but is not on PATH yet')))
        Check 'root agent: checked after the sign-ins and before the page; when it cannot answer, no page and no success line' (($flow.IndexOf('Confirm-RootAgentReady -Agent $rootNow') -gt $flow.IndexOf('Invoke-AgentSignIns -Agents $agentsNow')) -and ($flow.IndexOf('Get-RootAgentNotReadyText') -lt $flow.IndexOf('Open-FirstPage -Path $root')) -and ($flow.IndexOf('Confirm-RootAgentReady -Agent $rootNow') -lt $flow.IndexOf('Open-FirstPage -Path $root')))
        Check 'success: the last line of a finished install, after the closing lines and after -NoSetup''s line' (($flow.IndexOf('Say-Success') -gt $flow.IndexOf('To start it, run:')) -and ($flow.LastIndexOf('Say-Success') -gt $flow.IndexOf('Get-ClosingLines -ServerPort $Port')))
        Check '-NoSetup: the first run''s settings come before it stops, and the page after' (($flow.IndexOf('Complete-FreshInstall -Path') -gt 0) -and ($flow.IndexOf('Complete-FreshInstall -Path') -lt $flow.IndexOf('To start it, run:')) -and ($flow.IndexOf('To start it, run:') -lt $flow.IndexOf('Open-FirstPage -Path')))

        # THE SIGN-INS FIRST, THEN THE PAGE: the
        # agents need signing in before Clarity is any use. The pairing link is made
        # when the page opens, so it cannot expire during the sign-ins; and the
        # sign-ins can never end the installer, so the link is always given.
        Check 'first page: the sign-ins first, then the page, with its pairing link made then' (($flow.IndexOf('Invoke-AgentSignIns') -gt 0) -and ($flow.IndexOf('Invoke-AgentSignIns') -lt $flow.IndexOf('Open-FirstPage -Path')))
        & {
            function Test-AgentSignedIn { throw 'stand-in: the sign-in check fails' }
            $left = @('not run'); try { $left = Invoke-AgentSignIns -Agents @($InstallerAgents | Where-Object { $_.Key -eq 'claude' }) } catch { }
            Check 'first page: a sign-in that fails never ends the installer - that agent is named as still to sign in' (($left -join ',') -ceq 'Claude Code')
        }

        # THE AGENTS' PROGRAMS (a laptop, rc30): Claude installed in ~\.local\bin, not
        # on PATH, was run by name - "not recognized" ended the installer. Found and
        # run by full path now, and a check that cannot tell never ends it. A scratch
        # profile and a PATH of System32 only, in this block only.
        $agentEnv = @{}
        foreach ($n in 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PATH', 'CLAUDE_CMD_PATH', 'ANTHROPIC_API_KEY', 'XAI_API_KEY') { $agentEnv[$n] = [Environment]::GetEnvironmentVariable($n) }
        try {
            $ap = Join-Path $t 'agent-profile'
            $env:USERPROFILE = $ap; $env:LOCALAPPDATA = "$ap\AppData\Local"; $env:APPDATA = "$ap\AppData\Roaming"; $env:PATH = "$env:SystemRoot\System32"
            foreach ($n in 'CLAUDE_CMD_PATH', 'ANTHROPIC_API_KEY', 'XAI_API_KEY') { [Environment]::SetEnvironmentVariable($n, $null) }
            $claudeAgent = $InstallerAgents | Where-Object { $_.Key -eq 'claude' }
            $grokAgent = $InstallerAgents | Where-Object { $_.Key -eq 'grok' }
            Check 'agents: none installed - none found, and the sign-in check says yes without running anything' (((Find-AgentProgram 'claude') -eq '') -and -not (Test-AgentInstalled $claudeAgent) -and (Test-AgentSignedIn $claudeAgent))
            New-Item -ItemType Directory -Path "$ap\.local\bin", "$ap\.grok\bin", "$ap\tools", "$ap\AppData\Roaming\npm" -Force | Out-Null
            foreach ($f in "$ap\.local\bin\claude.exe", "$ap\.grok\bin\grok.exe", "$ap\tools\claude.cmd", "$ap\AppData\Roaming\npm\codex-acp.cmd") { [IO.File]::WriteAllText($f, 'not a program') }
            Check 'agents: Claude in ~\.local\bin, not on PATH, is found by its full path, as update-agents.ps1 finds it' (((Find-AgentProgram 'claude') -eq "$ap\.local\bin\claude.exe") -and (Test-AgentInstalled $claudeAgent) -and -not (Get-Command claude -ErrorAction SilentlyContinue))
            Check 'agents: Grok in ~\.grok\bin and an npm agent in %APPDATA%\npm are found by their full paths' (((Find-AgentProgram 'grok') -eq "$ap\.grok\bin\grok.exe") -and ((Find-AgentProgram 'codex-acp') -eq "$ap\AppData\Roaming\npm\codex-acp.cmd") -and (Test-AgentInstalled ($InstallerAgents | Where-Object { $_.Key -eq 'codex' })) -and -not (Test-AgentInstalled ($InstallerAgents | Where-Object { $_.Key -eq 'copilot' })))
            $env:CLAUDE_CMD_PATH = "$ap\tools\claude.cmd"
            Check 'agents: CLAUDE_CMD_PATH comes first, as for Clarity' ((Find-AgentProgram 'claude') -eq "$ap\tools\claude.cmd")
            $env:CLAUDE_CMD_PATH = $null
            $neverEnds = $false
            try { $neverEnds = (Test-AgentSignedIn $claudeAgent) -and (Test-AgentSignedIn $grokAgent) } catch { $neverEnds = $false }
            Check 'agents: a program that will not run - the sign-in check says yes, and never ends the installer' $neverEnds
            Check 'agents: every agent is run by the path found, never by name' (((Get-Command Test-AgentSignedIn).Definition -notmatch '&\s+(claude|grok|codex|copilot)\b') -and ((Get-Command Start-AgentSignIn).Definition -match [regex]::Escape('Find-AgentProgram (Get-AgentSignInCommand $Agent)')))
        } finally {
            foreach ($n in $agentEnv.Keys) { [Environment]::SetEnvironmentVariable($n, $agentEnv[$n]) }
        }

        # <root>\update IS MADE BY WHATEVER FIRST USES IT (a laptop, rc30: a fresh
        # install has none). One rule: the installer's agents and updates and
        # update-swap.ps1 each make it before using it (and the server's update route).
        $chosenDef = (Get-Command Install-ChosenAgents).Definition
        $updateDef = (Get-Command Invoke-SideBySideUpdate).Definition
        $swapText = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'scripts\update-swap.ps1'))
        $makes = "New-Item -ItemType Directory -Path (Join-Path `$Root 'update')"
        Check 'update folder: made by whatever first uses it - the installer''s agents and updates, and update-swap.ps1' (($chosenDef.IndexOf($makes) -ge 0) -and ($chosenDef.IndexOf($makes) -lt $chosenDef.IndexOf('& powershell.exe')) -and ($updateDef.IndexOf('New-Item -ItemType Directory -Path $work') -ge 0) -and ($updateDef.IndexOf('New-Item -ItemType Directory -Path $work') -lt $updateDef.IndexOf('& powershell.exe')) -and ($swapText.Contains('if (-not (Test-Path -LiteralPath $WorkPath)) { New-Item -ItemType Directory -Path $WorkPath -Force | Out-Null }')))

        # THE QUESTIONS, ALL FIRST, IN ORDER: the folder, Node.js and Git, the
        # agents, the Kokoro voice, starting at sign-in - and only then "Installing now".
        $order = @("Read-YesNo 'Install Clarity in C:\Clarity?'", "Read-YesNo 'Clarity needs Node.js 20 or later. Install Node.js?'", "Read-YesNo 'Agents use Git to work on your projects. Install Git?'", 'Get-ChosenAgents -Have', 'Select-RootAgent -Agents', 'Get-KokoroChoice', "Read-YesNo 'Start Clarity when you sign in?' `$false", 'Confirm-NewServer -ServerPort', "Say 'Installing now. This can take a few minutes.'", "Say `"I'll be back when it's done.`"", "Say 'Downloading Clarity.'", 'Write-RootSession -ProjectsPath', 'Install-ChosenAgents', "Say 'Starting Clarity.'", 'Invoke-AgentSignIns', 'Open-FirstPage -Path', 'Get-ClosingLines')
        $at = @($order | ForEach-Object { $flow.IndexOf($_) })
        Check 'questions: asked first, in order, then the quiet run in its stages' ((@($at | Where-Object { $_ -lt 0 }).Count -eq 0) -and ((($at | Sort-Object) -join ',') -eq ($at -join ',')))

        # The answers, a question at a time (Read-YesNo), with a stand-in console.
        & {
            $script:said = @(); $script:asked = @(); $script:answers = @(); $script:console = $true
            function Write-Host { param($Object, $ForegroundColor) if ("$Object" -match '^(PASS|FAIL)  ') { Microsoft.PowerShell.Utility\Write-Host $Object } else { $script:said += "$Object" } }
            function Read-Host { param($Prompt) $script:asked += "$Prompt"; $a = $script:answers[0]; $script:answers = @($script:answers | Select-Object -Skip 1); return $a }
            function Test-CanAsk { return $script:console }
            $script:answers = @('', 'n', 'YES', 'x')
            $r = @((Read-YesNo 'A?' $true), (Read-YesNo 'B?' $true), (Read-YesNo 'C?' $false), (Read-YesNo 'D?' $true))
            Check 'questions: Enter is the default, n is no, yes is yes, anything else is no; Default is yes or Default is no says the default' ((($r -join ',') -eq 'True,False,True,False') -and (($script:asked -join '|') -ceq 'A? Default is yes|B? Default is yes|C? Default is no|D? Default is yes'))
            $script:asked = @(); $script:console = $false
            Check 'questions: a run that cannot ask (-Yes, no console) takes each default without asking' ((Read-YesNo 'E?' $true) -and -not (Read-YesNo 'F?' $false) -and ($script:asked.Count -eq 0))

            # The agents: found ones named once; each other one asked with its maker's terms.
            $script:said = @(); $script:asked = @(); $script:console = $true; $script:answers = @('y', 'n', '')
            $picked = Select-Agents -Have @($InstallerAgents | Where-Object { $_.Key -eq 'claude' })
            Check 'agents: those installed are named in one line and not asked' (($script:said[0] -ceq 'Found Claude Code, already installed.') -and -not ($script:asked -match 'Claude Code'))
            Check 'agents: one question each, naming its maker''s terms, default no' ((($script:said | Select-Object -Skip 1) -join '|') -ceq "Codex is OpenAI's software, used under OpenAI's terms.|GitHub Copilot CLI is GitHub's software, used under GitHub's terms.|Grok is xAI's software, used under xAI's terms." -and (($script:asked -join '|') -ceq 'Install Codex? Default is no|Install GitHub Copilot CLI? Default is no|Install Grok? Default is no') -and ((@($picked | ForEach-Object { $_.Key }) -join ',') -eq 'codex'))
            $script:said = @(); $script:asked = @(); $script:console = $false
            $all = Select-Agents -Have @()
            Check 'agents: a run that cannot ask (-Yes) takes the default, no, and still says each maker''s terms' ((@($all).Count -eq 0) -and ($script:asked.Count -eq 0) -and (@($script:said | Where-Object { $_ -like "*'s software, used under *'s terms." }).Count -eq 4))
            # At least one agent: none picked says so and asks again; a run that cannot ask gets $null.
            $script:said = @(); $script:asked = @(); $script:console = $true; $script:answers = @('', '', '', '', 'y', '', '', '')
            $again = Select-AgentsUntilOne -Have @()
            Check 'agents: none picked says so and asks the questions again, until one is picked' (((@($again | ForEach-Object { $_.Key }) -join ',') -eq 'claude') -and ($script:asked.Count -eq 8) -and (@($script:said | Where-Object { $_ -ceq "You didn't pick an agent. Clarity needs at least one, so here are the questions again." }).Count -eq 1))
            $script:said = @(); $script:asked = @(); $script:answers = @('n', 'n', 'n')
            $kept = Select-AgentsUntilOne -Have @($InstallerAgents | Where-Object { $_.Key -eq 'claude' })
            Check 'agents: one already installed is enough - none picked is fine, and nothing is asked again' ((@($kept).Count -eq 0) -and ($null -ne $kept) -and ($script:asked.Count -eq 3))
            $script:said = @(); $script:asked = @(); $script:console = $false
            Check 'agents: a run that cannot ask, with none picked, gets nothing to install (the installer stops)' (($null -eq (Select-AgentsUntilOne -Have @())) -and ($script:asked.Count -eq 0))
            # What the install adds: -NoSetup and -InstallAgents none are empty lists, never $null (which stops the install).
            $script:asked = @(); $script:console = $false
            $ns = Get-ChosenAgents -Have @() -NoSetup
            $none = Get-ChosenAgents -Have @() -Given -Named @()
            $named1 = Get-ChosenAgents -Have @() -Given -Named @($InstallerAgents | Where-Object { $_.Key -eq 'grok' })
            Check 'agents: -NoSetup and -InstallAgents none add no agents, and the install goes on' (($null -ne $ns) -and (@($ns).Count -eq 0) -and ($null -ne $none) -and (@($none).Count -eq 0) -and ((@($named1 | ForEach-Object { $_.Key }) -join ',') -eq 'grok') -and ($script:asked.Count -eq 0))
            Check 'agents: none picked and no one to ask stops the install' ($null -eq (Get-ChosenAgents -Have @()))
            $haveOne = Get-ChosenAgents -Have @($InstallerAgents | Where-Object { $_.Key -eq 'claude' })
            Check 'agents: one already installed and none picked goes on, even with no one to ask' (($null -ne $haveOne) -and (@($haveOne).Count -eq 0))
            # THE ROOT SESSION'S AGENT before the page (Brett, 2026-12-15), with stand-ins
            # for the agent's program, its sign-in state and its sign-in.
            & {
                $claude = $InstallerAgents | Where-Object { $_.Key -eq 'claude' }
                function Find-AgentProgram { param($Command) if ($script:installed) { return { $script:signIns++; if ($script:signInWorks) { $script:signedIn = $true } } } return '' }
                function Test-AgentSignedIn { param($Agent) return $script:signedIn }
                $script:installed = $true; $script:signedIn = $true; $script:signIns = 0; $script:console = $true; $script:asked = @(); $script:answers = @()
                Check 'root agent: signed in already - ready, nothing asked' (((Confirm-RootAgentReady -Agent $claude) -eq 'ready') -and ($script:asked.Count -eq 0))
                $script:signedIn = $false; $script:asked = @(); $script:answers = @('y', 'y', 'y')
                Check 'root agent: not signed in - not ready, and its sign-in is not offered again (it was offered once, with the others)' (((Confirm-RootAgentReady -Agent $claude) -eq 'not-signed-in') -and ($script:asked.Count -eq 0))
                # THE SIGN-IN IN ITS OWN WINDOW (Brett, 2026-12-15), with stand-ins for the window.
                function Start-SignInWindow { param($Program, $Arguments) $script:started += "$Program $($Arguments -join ' ')"; return [pscustomobject]@{ Id = 4242 } }
                function Wait-SignInWindow { param($Process) if ($script:signInWorks) { $script:signedIn = $true }; return $script:pressed }
                function Stop-SignInWindow { param($Id) $script:stopped += $Id }
                $script:said = @(); $script:started = @(); $script:stopped = @(); $script:signedIn = $false; $script:signInWorks = $false; $script:pressed = $true; $script:asked = @(); $script:answers = @('')
                $left = Invoke-AgentSignIns -Agents @($claude)
                Check 'sign-in: in its own window, said first, with how to skip it' ((@($script:started).Count -eq 1) -and (@($script:said)[0] -ceq "Claude Code's sign-in opens in its own window. Finish it there. To skip it, close that window, or press Escape here."))
                Check 'sign-in: Escape or Ctrl+C here ends it, by the id it was started as, and it is not offered again' (((@($script:stopped) -join ',') -eq '4242') -and ($script:asked.Count -eq 1) -and (($left -join ',') -ceq 'Claude Code') -and (@($script:said) -contains 'Skipped the Claude Code sign-in.'))
                $script:said = @(); $script:stopped = @(); $script:pressed = $false; $script:asked = @(); $script:answers = @('')
                $left = Invoke-AgentSignIns -Agents @($claude)
                Check 'sign-in: its window closed without signing in - nothing to end, named as still to sign in, not offered again' ((@($script:stopped).Count -eq 0) -and ($script:asked.Count -eq 1) -and (($left -join ',') -ceq 'Claude Code'))
                $script:said = @(); $script:signedIn = $false; $script:signInWorks = $true; $script:asked = @(); $script:answers = @('')
                $left = Invoke-AgentSignIns -Agents @($claude)
                Check 'sign-in: finished in its window - signed in, nothing skipped' ((@($left).Count -eq 0) -and -not (@($script:said) -contains 'Skipped the Claude Code sign-in.'))
                $script:asked = @(); $script:console = $false; $script:signIns = 0; $script:signedIn = $false
                Check 'root agent: no one to ask - not signed in, nothing asked or run' (((Confirm-RootAgentReady -Agent $claude) -eq 'not-signed-in') -and ($script:asked.Count -eq 0) -and ($script:signIns -eq 0))
                $script:installed = $false; $script:console = $true
                Check 'root agent: its program is not installed - not installed, nothing asked' (((Confirm-RootAgentReady -Agent $claude) -eq 'not-installed') -and ($script:asked.Count -eq 0))
                Check 'root agent: no Root Session - nothing to check' ((Confirm-RootAgentReady -Agent $null) -eq 'ready')
                $text = Get-RootAgentNotReadyText -Agent $claude -State 'not-signed-in' -OpenCommand 'OPEN'
                Check 'root agent: not signed in says which agent, its sign-in command, and how to open Clarity after' ($text -ceq "Clarity is running, but its Root Session can't answer until Claude Code is signed in. Sign in with: claude auth login, then open Clarity with: OPEN")
            }
            # The real waiting and ending, on real (hidden) processes: one whose window
            # closes is waited for; one that is ended goes with what it started.
            $quick = Start-Process -FilePath cmd.exe -ArgumentList '/d /c rem' -WindowStyle Hidden -PassThru
            $closed = Wait-SignInWindow -Process $quick
            $slow = Start-Process -FilePath cmd.exe -ArgumentList '/d /c ping -n 60 127.0.0.1 >nul' -WindowStyle Hidden -PassThru
            Start-Sleep -Milliseconds 500
            $child = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($slow.Id)" | ForEach-Object { $_.ProcessId })
            Stop-SignInWindow -Id $slow.Id
            $slowGone = $slow.WaitForExit(5000)
            $childLeft = @($child | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
            Check 'sign-in: a window that closes ends the wait; ending one ends what it started too' (($closed -eq $false) -and $slowGone -and ($child.Count -ge 1) -and ($childLeft.Count -eq 0))
            $rp = Join-Path $t 'root-projects'; New-Item -ItemType Directory -Path $rp -Force | Out-Null
            [IO.File]::WriteAllText((Join-Path $rp 'projects.json'), '{"version":"1.0","projects":[{"project_id":"root-session","name":"Root Session","relative_path":null,"session_type":"grok"}]}')
            $rpNone = Join-Path $t 'root-projects-none'; New-Item -ItemType Directory -Path $rpNone -Force | Out-Null
            Check 'root agent: the one this install wrote, else the one projects.json names for root-session, else none' (((Get-RootSessionAgent -ProjectsPath $rp -Written ($InstallerAgents | Where-Object { $_.Key -eq 'codex' })).Key -eq 'codex') -and ((Get-RootSessionAgent -ProjectsPath $rp).Key -eq 'grok') -and ($null -eq (Get-RootSessionAgent -ProjectsPath $rpNone)))
            $script:said = @()
            Say-Success
            Check 'success: a finished install ends with a party popper and Success! Clarity is installed.' ((@($script:said) -join '|') -ceq "$([char]::ConvertFromUtf32(0x1F389)) Success! Clarity is installed.")
            Check 'agents: Codex is the bridge Clarity runs and the CLI that signs in; each signs in with its own command' ((($InstallerAgents | Where-Object { $_.Key -eq 'codex' }).Names -eq 'codex-acp,codex') -and ((Get-AgentSignInCommand ($InstallerAgents | Where-Object { $_.Key -eq 'codex' })) -eq 'codex') -and ((($InstallerAgents | Where-Object { $_.Key -eq 'claude' }).SignIn -join ' ') -eq 'auth login'))

            # -InstallAgents on a fresh install: exactly those named, none asked, even with a console.
            $script:said = @(); $script:asked = @(); $script:console = $true
            $two = Select-Agents -Have @($InstallerAgents | Where-Object { $_.Key -eq 'claude' }) -Given -Named (Get-NamedAgents 'claude,codex')
            Check 'agents: -InstallAgents names them - those not yet installed are installed, none is asked, each still says its terms' (((@($two | ForEach-Object { $_.Key }) -join ',') -eq 'codex') -and ($script:asked.Count -eq 0) -and ((($script:said | Select-Object -Skip 1) -join '|') -ceq "Codex is OpenAI's software, used under OpenAI's terms."))
            $script:said = @(); $script:console = $false
            $none = Select-Agents -Have @() -Given -Named (Get-NamedAgents '')
            Check 'agents: -InstallAgents none (with -Yes) installs none, and says nothing about them' (($none.Count -eq 0) -and ($script:said.Count -eq 0) -and ($script:asked.Count -eq 0))
            Check 'agents: -InstallAgents takes the update-agents names too, a list or spaces, any case' ((((Get-NamedAgents 'codex-acp Grok') | ForEach-Object { $_.Key }) -join ',') -eq 'codex,grok')
            $why = ''; try { $null = Get-NamedAgents 'claude,gh' } catch { $why = $_.Exception.Message }
            Check 'agents: -InstallAgents with any other name is refused, before anything changes' ($why -ceq '-InstallAgents takes claude, codex, copilot, grok or none on a new install, not gh. Nothing was changed.')
            $fresh = (Get-Command Install-Clarity).Definition
            Check 'agents: -InstallAgents is read on the fresh-install path only, before the first question' (($fresh.IndexOf('Get-NamedAgents') -gt $fresh.IndexOf('Update-Existing')) -and ($fresh.IndexOf('Get-NamedAgents') -lt $fresh.IndexOf("Read-YesNo 'Install Clarity in")) -and ($fresh -match [regex]::Escape('Get-ChosenAgents -Have $have -NoSetup:$NoSetup -Given:$InstallAgentsGiven -Named $named')))

            # THE ROOT SESSION'S AGENT (Brett, 2026-12-13): written into a fresh install's projects.json.
            $byKey = { param([string[]]$Keys) , @($InstallerAgents | Where-Object { $Keys -contains $_.Key }) }
            $rs = Join-Path $t 'root-session'; New-Item -ItemType Directory -Path $rs -Force | Out-Null
            $script:said = @(); $script:asked = @(); $script:console = $true
            $one = Select-RootAgent -Agents (& $byKey 'codex')
            $wrote = Write-RootSession -ProjectsPath $rs -Agent $one
            $text = [IO.File]::ReadAllText((Join-Path $rs 'projects.json'))
            $bytes = [IO.File]::ReadAllBytes((Join-Path $rs 'projects.json'))
            Check 'root session: one agent - no question, and that agent is written' (($one.Key -eq 'codex') -and ($script:asked.Count -eq 0) -and ($script:said.Count -eq 0) -and $wrote -and ($text -ceq "{`n  `"version`": `"1.0`",`n  `"projects`": [`n    {`n      `"project_id`": `"root-session`",`n      `"name`": `"Root Session`",`n      `"relative_path`": null,`n      `"session_type`": `"codex`"`n    }`n  ]`n}") -and ($bytes[0] -eq 0x7B))
            $script:console = $false
            $default = Select-RootAgent -Agents (& $byKey 'grok', 'copilot', 'claude')
            Check 'root session: several with -Yes - the default, the first of claude, codex, copilot, grok, without asking' (($default.Key -eq 'claude') -and ($script:asked.Count -eq 0) -and ($script:said.Count -eq 0))
            $script:console = $true; $script:answers = @('')
            $enter = Select-RootAgent -Agents (& $byKey 'grok', 'codex')
            Check 'root session: several - asked one agent at a time as a yes or no, and Enter is yes' (($enter.Key -eq 'codex') -and (($script:asked -join '|') -ceq 'Should Codex run the Root Session? Default is yes'))
            $script:said = @(); $script:asked = @(); $script:answers = @('n', 'n')
            $last = Select-RootAgent -Agents (& $byKey 'grok', 'copilot', 'codex')
            Check 'root session: no to all but the last picks the last, without asking about it' (($last.Key -eq 'grok') -and (($script:asked -join '|') -ceq 'Should Codex run the Root Session? Default is yes|Should GitHub Copilot CLI run the Root Session? Default is yes'))
            Check 'root session: what was chosen is said, and that it can be changed later' (($fresh -match [regex]::Escape("Say 'The Root Session is a session to start with.'")) -and ($fresh -match [regex]::Escape("Say 'You can ask its agent to do work for you at any time, as you get started.'")) -and ($fresh -match [regex]::Escape('Say "The Root Session will run $($rootAgent.Label)."')) -and ($fresh -match [regex]::Escape("Say 'You can change its agent later in Clarity, with Change agent.'")))
            $script:said = @(); $script:asked = @()
            $given = Select-RootAgent -Agents (& $byKey 'claude', 'codex', 'grok') -Given 'Grok'
            Check 'root session: -RootAgent picks it, without asking' (($given.Key -eq 'grok') -and ($script:asked.Count -eq 0) -and ($script:said.Count -eq 0))
            $why = ''; try { $null = Select-RootAgent -Agents (& $byKey 'claude', 'codex') -Given 'grok' } catch { $why = $_.Exception.Message }
            $whyNone = ''; try { $null = Select-RootAgent -Agents @() -Given 'claude' } catch { $whyNone = $_.Exception.Message }
            Check 'root session: -RootAgent this install does not have is refused in one line, before anything changes' (($why -ceq "-RootAgent takes one of this install's agents, claude or codex, not grok. Nothing was changed.") -and ($whyNone -ceq '-RootAgent needs an agent this install has, and it has none. Nothing was changed.') -and ($fresh -match [regex]::Escape("try { `$rootAgent = Select-RootAgent -Agents `$rootAgents -Given `$RootAgent } catch { Say `$_.Exception.Message 'Red'; `$script:InstallExit = 1; return }")) -and ($fresh.IndexOf('Select-RootAgent -Agents') -lt $fresh.IndexOf("Say 'Installing now.")))
            [IO.File]::WriteAllText((Join-Path $rs 'projects.json'), '{"mine":true}')
            $again = Write-RootSession -ProjectsPath $rs -Agent $given
            Check 'root session: a projects.json already there is left as it is, and nothing is asked' ((-not $again) -and ([IO.File]::ReadAllText((Join-Path $rs 'projects.json')) -ceq '{"mine":true}') -and ($fresh -match [regex]::Escape("if (-not (Test-Path -LiteralPath (Join-Path `$projectsPath 'projects.json'))) {")))
            $script:said = @(); $script:asked = @()
            $nobody = Select-RootAgent -Agents @()
            Check 'root session: no agents (-InstallAgents none, -NoSetup) - nothing is asked or written' (($null -eq $nobody) -and ($script:asked.Count -eq 0) -and ($fresh -match [regex]::Escape('$rootAgents = if ($NoSetup) { @() } else { @($have) + @($chosen) }')) -and ($fresh -match [regex]::Escape('if ($rootAgent -and (Write-RootSession -ProjectsPath $projectsPath -Agent $rootAgent))')))

            # The first page: opened only where someone can see it; else the link is printed.
            Check 'first page: no desktop means session 0 or not UserInteractive' (((Get-Command Test-CanShowPage).Definition -match '\[Environment\]::UserInteractive') -and ((Get-Command Test-CanShowPage).Definition -match 'SessionId -ne 0'))
            $script:pairArgs = @()
            function node { $script:pairArgs += ($args -join ' '); $global:LASTEXITCODE = 0; 'Pairing link for selftest' }
            $PrintLink = $false; $Port = 3009
            function Test-CanShowPage { return $false }
            $script:said = @()
            $r = Open-FirstPage -Path 'C:\Clarity'
            Check 'first page: no one to see it (no desktop, ssh, a service) - the link is printed, no browser opened' (($null -eq $r) -and ($script:pairArgs[-1] -like '* --first --print --port 3009') -and ($script:said -contains 'Pairing link for selftest'))
            function Test-CanShowPage { return $true }
            $script:said = @()
            $null = Open-FirstPage -Path 'C:\Clarity'
            $opened = ($script:pairArgs[-1] -like '* --first --open --port 3009') -and ($script:said.Count -eq 0)
            $PrintLink = $true
            $null = Open-FirstPage -Path 'C:\Clarity'
            Check 'first page: on a desktop someone sees it is opened, and -PrintLink still prints' ($opened -and ($script:pairArgs[-1] -like '* --first --print --port 3009'))
            $PrintLink = $false
            Remove-Item Function:\node

            # Kokoro (decision 11): the notice first, the question last, default yes.
            $script:said = @(); $script:asked = @(); $script:console = $true; $script:answers = @('')
            $Yes = $false; $WithKokoro = $false; $NoKokoro = $false
            $choice = Get-KokoroChoice
            Check 'kokoro: the notice first, then the question, and Enter is yes' ($choice -and (($script:said -join '|') -ceq ($KokoroNotice -join '|')) -and (($script:asked -join '|') -ceq 'Install the Kokoro voice? Default is yes'))
            Check 'kokoro: the notice is the approved wording' (($KokoroNotice[0] -ceq "The Kokoro voice sounds more natural than the Windows voice. It's about 6 MB now, plus a 90 MB speech model the first time it speaks.") -and ($KokoroNotice[1] -ceq 'It includes eSpeak NG, licensed under the GPL-3.0; its licence and source details are in Settings, About, Third-party licences.'))
            $script:said = @(); $script:asked = @(); $script:answers = @('n')
            Check 'kokoro: n is no' (-not (Get-KokoroChoice))
            $script:said = @(); $script:asked = @(); $script:console = $false
            $choice = Get-KokoroChoice
            Check 'kokoro: a run that cannot ask takes yes, and shows the notice' ($choice -and ($script:asked.Count -eq 0) -and (($script:said -join '|') -ceq ($KokoroNotice -join '|')))
            $script:said = @(); $script:console = $true; $NoKokoro = $true
            $choice = Get-KokoroChoice
            Check 'kokoro: -NoKokoro is no, without asking or the notice' ((-not $choice) -and ($script:asked.Count -eq 0) -and ($script:said.Count -eq 0))
            $script:said = @(); $NoKokoro = $false; $WithKokoro = $true
            $choice = Get-KokoroChoice
            Check 'kokoro: -WithKokoro is yes, without asking, and shows the notice' ($choice -and ($script:asked.Count -eq 0) -and (($script:said -join '|') -ceq ($KokoroNotice -join '|')))

            # AN INSTALL ALREADY HERE (decision 17): what can be updated, listed; one
            # question; No goes through the list one at a time.
            $script:updated = @()
            function Get-LocalVersion { return '0.8.21-beta' }
            function Get-ChannelVersion { return '0.8.22-beta' }
            function Test-AgentInstalled { param($Agent) return $Agent.Key -in @('claude', 'codex') }
            function Test-WingetUpgrade { param($Id) return $Id -eq 'Git.Git' }
            function Invoke-Winget { param($Verb, $Id) $script:updated += "$Verb $Id"; return $true }
            function Open-InstallLog { }
            function Invoke-SideBySideUpdate { param($Path) $script:updated += "clarity only=$($script:UpdateAgentsOnly) agentsOnly=$($script:AgentsOnlyRun)"; return 0 }
            $PackagePath = ''
            $script:said = @(); $script:asked = @(); $script:console = $true; $script:answers = @('')
            $code = Update-Existing -Root 'C:\Clarity'
            Check 'update: lists Clarity from -> to, each installed agent and Git, and asks once' (($code -eq 0) -and (($script:said | Select-Object -First 6) -join '|') -ceq 'Clarity 0.8.21-beta is installed in C:\Clarity.|These can be updated:|  Clarity 0.8.21-beta to 0.8.22-beta|  Claude Code|  Codex|  Git' -and (($script:asked -join '|') -ceq 'Update all of these? Default is yes'))
            Check 'update: yes to all updates Git, then Clarity with the chosen agents' ((($script:updated -join '|') -ceq 'upgrade Git.Git|clarity only=claude,codex-acp,codex agentsOnly=False'))
            $script:said = @(); $script:asked = @(); $script:updated = @(); $script:answers = @('n', 'n', 'y', 'n', 'n')
            $null = Update-Existing -Root 'C:\Clarity'
            Check 'update: No asks each one, and only the ones said yes to are updated' ((($script:asked -join '|') -ceq 'Update all of these? Default is yes|Update Clarity 0.8.21-beta to 0.8.22-beta? Default is yes|Update Claude Code? Default is yes|Update Codex? Default is yes|Update Git? Default is yes') -and (($script:updated -join '|') -ceq 'clarity only=claude agentsOnly=True'))
            $script:said = @(); $script:asked = @(); $script:updated = @(); $script:answers = @('n', 'n', 'n', 'n', 'n')
            $null = Update-Existing -Root 'C:\Clarity'
            Check 'update: nothing chosen changes nothing, and says so' (($script:updated.Count -eq 0) -and ($script:said[-1] -ceq 'Nothing was changed.'))
        }
        $updateFlow = (Get-Command Invoke-SideBySideUpdate).Definition + (Get-Command Update-Existing).Definition
        Check 'kokoro: an update never asks - asked only on the fresh-install path, after an install already here has gone its own way' (($updateFlow -notmatch 'Get-KokoroChoice') -and ($flow.IndexOf('Update-Existing') -lt $flow.IndexOf('Get-KokoroChoice')))

        # THE CLOSING LINES (decision 10): the approved words, in order; (4) and (5) only when they apply.
        $closing = Get-ClosingLines -ServerPort 3008
        Check 'closing: the three lines, as approved' ((($closing -join '|') -ceq "Clarity is installed and running at http://localhost:3008, open in your browser.|Agents run commands and change files on this computer without asking you first.|To limit what an agent may do in a project, set skip_permissions to false for that project in projects.json (Claude Code only, for now)."))
        $closing = Get-ClosingLines -ServerPort 3001 -NotSignedIn @('Codex', 'Grok') -SignInCommand (Get-SignInStartCommand 'C:\Clarity')
        Check 'closing: the agents still to sign in, then how to start at sign-in' (($closing.Count -eq 5) -and ($closing[3] -ceq "Still to sign in: Codex, Grok. Sign in from a terminal with each agent's own sign-in command.") -and ($closing[4] -ceq 'To start Clarity when you sign in, run: powershell -ExecutionPolicy Bypass -File "C:\Clarity\current\install.ps1" -StartAtSignIn -InstallPath "C:\Clarity"'))

        # STARTING AT SIGN-IN (decision 3): this account's task, hidden, no window,
        # running the version current names as the service does. (Its registration
        # is Windows' own, not run here: nothing on this machine is changed.)
        $act = Get-SignInTaskAction 'C:\Clarity'
        Check 'sign-in: no window (conhost --headless), the version in use, as the service starts it' (($act.Execute -like '*\System32\conhost.exe') -and ($act.Argument -ceq '--headless cmd.exe /d /c ""C:\Clarity\current\start-servers.bat" service"') -and ((Get-SignInTaskName 'C:\Clarity-dev') -ceq 'Clarity (Clarity-dev)'))
        Check 'sign-in: no administrator needed - a task for this account at its sign-in' ((Get-Command Register-SignInStart).Definition -match 'New-ScheduledTaskTrigger -AtLogOn -User' -and (Get-Command Register-SignInStart).Definition -notmatch 'RunLevel|S4U|SYSTEM')

        # WHERE CLARITY ALREADY IS (decision 14): found in the one place looked in;
        # one in the old layout is said, never used.
        $root2 = Join-Path $t 'Found'
        New-Item -ItemType Directory -Path (Join-Path $root2 'versions\0.8.22-beta\clarity-server') -Force | Out-Null
        New-Item -ItemType Junction -Path (Join-Path $root2 'current') -Target (Join-Path $root2 'versions\0.8.22-beta') | Out-Null
        $oldPlace = $oldReal
        # NOT FINISHED (a work computer, 0.9.10): stopped before its first run wrote
        # the .env. Not an install to update - run again over it, its files found.
        $unfinishedFound = Find-ExistingInstall $root2
        $unfinishedFiles = Find-InstallRoot $root2
        [IO.File]::WriteAllText((Join-Path $root2 '.env'), "SERVER_PORT=3998`r`n")
        $found = Find-ExistingInstall $root2
        Check 'found: an install in the new layout is found from the places looked in' (($found -eq $root2) -and ((Find-ExistingInstall (Join-Path $t 'none-here')) -eq ''))
        $oldSaid = ''; try { $null = Find-ExistingInstall $oldPlace } catch { $oldSaid = $_.Exception.Message }
        Check 'found: one in the old layout is refused with the one line' ($oldSaid -ceq "$oldPlace is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.")
        Check 'found: none in an empty folder' ((Find-ExistingInstall (Join-Path $t 'Root')) -eq '')
        Check 'found: an install that never finished (no .env) is not one to update - it is installed again, where it is' (($unfinishedFound -eq '') -and ($unfinishedFiles -eq $root2))
        $mainText = [IO.File]::ReadAllText($PSCommandPath)
        Check 'found: -Update on an install that never finished runs the install there, asking nothing - not the updater' (($mainText.LastIndexOf('$Yes = $true') -gt $mainText.LastIndexOf('$InstallPath = $files')) -and ($mainText.LastIndexOf('$Yes = $true') -lt $mainText.LastIndexOf('Install-Clarity')) -and ($mainText.LastIndexOf('$InstallPath = $files') -gt $mainText.LastIndexOf('if (-not $files -or $AgentsOnly)')) -and ($mainText.LastIndexOf('$InstallPath = $files') -lt $mainText.LastIndexOf('Install-Clarity')))
        # WHERE IT LOOKS (Brett, 2026-12-06): -InstallPath; else the install it was run from; else C:\Clarity.
        Check 'found: -InstallPath given is the one place looked in' ((Get-InstallPlace -Given 'D:\Mine' -ScriptPath "$root2\current\install.ps1") -ceq 'D:\Mine')
        Check 'found: run from <root>\current\install.ps1, the place is <root>' ((Get-InstallPlace -Given '' -ScriptPath "$root2\current\install.ps1") -ceq $root2)
        $loose = Join-Path $t 'Downloads\current'; New-Item -ItemType Directory -Path $loose -Force | Out-Null
        Check 'found: otherwise C:\Clarity - run through irm | iex, or from a folder that is not an install' (((Get-InstallPlace -Given '' -ScriptPath '') -ceq 'C:\Clarity') -and ((Get-InstallPlace -Given '' -ScriptPath (Join-Path $loose 'install.ps1')) -ceq 'C:\Clarity') -and ((Get-InstallPlace -Given '' -ScriptPath (Join-Path $t 'install.ps1')) -ceq 'C:\Clarity'))

        # AN EARLIER SERVER ON THIS PORT (Brett, 2026-12-06): asked before anything
        # changes, default No; -Yes goes on and says so in one line.
        $rp = Join-Path $t 'replace'; New-Item -ItemType Directory -Path $rp -Force | Out-Null
        $raf = Join-Path $rp 'access-3010.json'
        [IO.File]::WriteAllText($raf, '{"server_id":"workstation-ab2c","keys":[],"members":[]}')
        $ownEnv = Join-Path $rp '.env'; [IO.File]::WriteAllText($ownEnv, "CLARITY_SERVER_ID=workstation-ab2c`r`n")
        $noEnv = Join-Path $rp 'none\.env'
        Check 'replace: an earlier server''s access file on the port is a new server; none, or the server''s own (its .env''s id or -ServerId), is not' ((Test-ReplacesServer -AccessFile $raf -EnvFile $noEnv -Id '') -and (Test-ReplacesServer -AccessFile $raf -EnvFile $noEnv -Id 'new-one') -and -not (Test-ReplacesServer -AccessFile (Join-Path $rp 'access-3011.json') -EnvFile $noEnv -Id '') -and -not (Test-ReplacesServer -AccessFile $raf -EnvFile $noEnv -Id 'workstation-ab2c') -and -not (Test-ReplacesServer -AccessFile $raf -EnvFile $ownEnv -Id ''))
        & {
            $script:said = @(); $script:asked = @(); $script:answers = @(); $script:console = $true
            function Write-Host { param($Object, $ForegroundColor) if ("$Object" -match '^(PASS|FAIL)  ') { Microsoft.PowerShell.Utility\Write-Host $Object } else { $script:said += "$Object" } }
            function Read-Host { param($Prompt) $script:asked += "$Prompt"; $a = $script:answers[0]; $script:answers = @($script:answers | Select-Object -Skip 1); return $a }
            function Test-CanAsk { return $script:console -and -not $Yes }
            $approved = 'A Clarity server already used port 3010 on this computer. Installing here makes a new server: browsers and servers paired with the old one will need to pair again. To keep them, cancel and run the installer with -Update instead. Continue with a new server? Default is no'
            $Yes = $false
            $script:answers = @('')
            $enter = Confirm-NewServer -ServerPort 3010
            Check 'replace: asked in the approved words, Default is no, and Enter is No' ((-not $enter) -and (($script:asked -join '|') -ceq $approved) -and ($script:said.Count -eq 0))
            $script:asked = @(); $script:answers = @('y')
            Check 'replace: y goes on with a new server' ((Confirm-NewServer -ServerPort 3010) -and ($script:asked.Count -eq 1))
            $script:asked = @(); $script:said = @(); $Yes = $true
            $withYes = Confirm-NewServer -ServerPort 3010
            Check 'replace: -Yes goes on without asking, and says the warning''s first two sentences as one line' ($withYes -and ($script:asked.Count -eq 0) -and (($script:said -join '|') -ceq 'A Clarity server already used port 3010 on this computer. Installing here makes a new server: browsers and servers paired with the old one will need to pair again.'))
            $script:said = @(); $Yes = $false; $script:console = $false
            $cannot = Confirm-NewServer -ServerPort 3010
            Check 'replace: a run that cannot ask says the question and stops' ((-not $cannot) -and ($script:asked.Count -eq 0) -and (($script:said -join '|') -ceq $approved))
        }
        Check 'replace: asked before anything changes - No says Nothing was changed and stops' (($flow -match 'Test-ReplacesServer -AccessFile \(Get-AccessFilePath -Account \$script:ServerAccount -ServerPort \$Port\) -EnvFile \(Join-Path \$root ''\.env''\) -Id \$ServerId\) -and -not \(Confirm-NewServer -ServerPort \$Port\)\) \{\s+Say ''Nothing was changed\.''\s+return') -and ($flow.IndexOf('Confirm-NewServer') -lt $flow.IndexOf("Say 'Installing now.")) -and ($flow.IndexOf('Confirm-NewServer') -gt $flow.IndexOf('Port $Port is already in use')))
        Check 'no -Reinstall: an install already here is updated, and an update repairs it' ((-not (Get-Command -Name $PSCommandPath).Parameters.ContainsKey('Reinstall')) -and ($flow -match [regex]::Escape("if (`$found) { `$script:InstallExit = Update-Existing -Root `$found; return }")))

        # 2026-10-18 and 2026-11-21: an install's start-servers.bat killed whatever
        # listened on production's port. It now stops only this install's own
        # earlier server, through scripts\server-ports.ps1 - never by port.
        $bat = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'start-servers.bat'))
        $kokoroAt = Join-Path $t 'kokoro-install'
        Request-KokoroVoice -Folder $kokoroAt -Why 'install.ps1 -WithKokoro'
        Check '-WithKokoro asks the server for the Kokoro voice: addons\kokoro.wanted in the install' (Test-Path -LiteralPath (Join-Path $kokoroAt 'addons\kokoro.wanted'))
        # START AND STOP AT THE TOP OF THE INSTALL (issue #57): the two files run
        # current's start-servers.bat; started by a person it runs in the background.
        $rcRoot = Join-Path $t 'root-commands'; New-Item -ItemType Directory -Path $rcRoot -Force | Out-Null
        $null = Invoke-Native { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'scripts\root-commands.ps1') -Root $rcRoot }
        $startBat = if (Test-Path -LiteralPath (Join-Path $rcRoot 'start-clarity.bat')) { [IO.File]::ReadAllText((Join-Path $rcRoot 'start-clarity.bat')) } else { '' }
        $stopBat = if (Test-Path -LiteralPath (Join-Path $rcRoot 'stop-clarity.bat')) { [IO.File]::ReadAllText((Join-Path $rcRoot 'stop-clarity.bat')) } else { '' }
        Check 'top of the install: start-clarity.bat and stop-clarity.bat run current''s start-servers.bat, to start and to stop' (($startBat -match [regex]::Escape('call "%~dp0current\start-servers.bat" %*')) -and ($stopBat -match [regex]::Escape('call "%~dp0current\start-servers.bat" stop')))
        Check 'top of the install: written when current is pointed at a version, and the installer names start-clarity.bat' (((Get-Command Complete-InstallLayout).Definition -match [regex]::Escape("scripts\root-commands.ps1")) -and ($flow -match [regex]::Escape('To start it, run: `"$root\start-clarity.bat`"')))
        $batText = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'start-servers.bat'))
        Check 'start-servers.bat: started by a person it runs in the background (start-background.ps1); stop stops it through server-ports.ps1 -Stop' (($batText -match '(?m)^set "IN_BACKGROUND=1"') -and ($batText -match [regex]::Escape('scripts\start-background.ps1" -Install "%SCRIPT_DIR%"')) -and ($batText -match [regex]::Escape('if /i "%MODE%"=="stop" goto :stop_server')) -and ($batText -match [regex]::Escape('scripts\server-ports.ps1" -Install "%SCRIPT_DIR%" -EnvFile "%ENV_DIR%\.env" -Stop')))
        $swapText2 = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'scripts\update-swap.ps1'))
        Check 'top of the install: an update writes them too, after current points at the new version' (($swapText2.IndexOf("scripts\root-commands.ps1') -Root `$InstallPath") -gt $swapText2.IndexOf('Set-Junction -Path $CurrentLink -Target $StagingPath')))
        Check 'start-servers.bat kills nothing by port: only its own earlier server, through scripts\server-ports.ps1' ((@($bat | Where-Object { $_ -match '(?i)netstat|Get-NetTCPConnection' }).Count -eq 0) -and (@($bat | Where-Object { $_ -match '(?i)taskkill' -and $_ -notmatch 'CommandLine -like' }).Count -eq 0) -and (@($bat | Where-Object { $_ -match 'server-ports\.ps1' -and $_ -match '^\s*for /f' }).Count -eq 1) -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'scripts\server-ports.ps1')))

        # RUN AS `irm ... | iex` (no file), in a window with a new Windows's
        # Restricted policy: a run that stops leaves the window open, with its
        # message, its exit code in $LASTEXITCODE, and the window's own settings
        # (ErrorActionPreference, Write-Error) as they were.
        if ($PSCommandPath) {
            $probe = "& ([scriptblock]::Create([IO.File]::ReadAllText('$PSCommandPath'))) -Update -InstallPath '$t\nothing-here'; 'AFTER|' + `$LASTEXITCODE + '|' + `$ErrorActionPreference + '|' + (Get-Command Write-Error).CommandType"
            $out = @(Invoke-Native { & powershell.exe -NoProfile -ExecutionPolicy Restricted -Command $probe }) | ForEach-Object { "$_" }
            Check 'irm | iex: a run that stops says why, keeps the window open, and leaves its settings as they were' ((@($out | Where-Object { $_ -match 'No Clarity install at .*If yours is elsewhere, run again with -InstallPath <folder>' }).Count -eq 1) -and ($out -contains 'AFTER|1|Continue|Cmdlet'))
            Check 'irm | iex: the whole installer runs in a block of its own, and nothing outside Stop-Installer exits' (($flow -ne $null) -and ([IO.File]::ReadAllText($PSCommandPath) -match '(?m)^& \{ param\(\$Bound\)\s*$') -and ([IO.File]::ReadAllText($PSCommandPath) -match '(?m)^\} \$PSBoundParameters\s*$') -and (@([IO.File]::ReadAllLines($PSCommandPath) | Where-Object { $_ -match '^\s*[^#].*\bexit\s+[\d($]' -and $_ -notmatch 'if \(\$PSCommandPath\) \{ exit \$Code \}' -and $_ -notmatch "Check '" -and $_ -notmatch 'Detail "exit' }).Count -eq 0))
        }
    } finally {
        foreach ($d in @(Get-ChildItem -LiteralPath $t -Directory -Force -ErrorAction SilentlyContinue)) {
            if (Test-IsJunction $d.FullName) { [IO.Directory]::Delete($d.FullName, $false) }
        }
        $null = Invoke-Native { & cmd.exe /c rmdir /s /q $t }
    }

    if ($script:fails -eq 0) { Write-Host 'SELFTEST PASS'; return 0 }
    Write-Host "SELFTEST FAIL ($($script:fails) failed)"
    return 1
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

# The version a local package carries (-PackagePath, testing only): its
# clarity-server/package.json, read from inside the zip.
function Get-PackageVersion {
    param([string]$Zip)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $z = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        $entry = $z.Entries | Where-Object { $_.FullName -replace '\\', '/' -match '(^|/)clarity-server/package\.json$' } | Select-Object -First 1
        if (-not $entry) { return 'unknown' }
        $reader = New-Object IO.StreamReader($entry.Open())
        try { return ($reader.ReadToEnd() | ConvertFrom-Json).version } finally { $reader.Dispose() }
    } finally { $z.Dispose() }
}

# One of the package's scripts\<Name>, written to -Destination.
function Copy-PackageScript {
    param([string]$Zip, [string]$Name, [string]$Destination, [switch]$Optional)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $z = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        $entry = $z.Entries | Where-Object { ($_.FullName -replace '\\', '/') -eq "scripts/$Name" } | Select-Object -First 1
        if (-not $entry) { if ($Optional) { return } throw "The package $Zip has no scripts\$Name." }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $Destination, $true)
    } finally { $z.Dispose() }
}

# --- a fresh install's first run (TODO 023, D7; flow 6(a)) ---------------------
#
# A FRESH INSTALL IS LOCKED AND REACHES ONLY ITS OWN COMPUTER. The installer asks
# nothing about it: it writes CLARITY_ACCESS=locked and an access file with no
# keys and listen "this-computer", starts the server, and ends by opening the
# server's page with a one-time pairing link built in (clarity-pair --first),
# printing that link too. "Let other devices reach this server" is a later,
# deliberate step (Settings > Security, or clarity-access open-network).
#
# A FRESH INSTALL IS A NEW SERVER (review H3, 2026-11-21). Every install gets a
# new id, so an access file left on this port by an earlier install - its keys,
# its members, its set - belongs to another server. The installer asks first
# (Confirm-NewServer, default No); then it is moved aside to a dated name beside
# it, and the new server is paired fresh. The access file names its server
# (server_id); only an install given that id (-ServerId) keeps it, with its
# paired devices. To keep a server, update it (-Update): an update repairs.
#
# THE FIRST RUN IS THE INSTALL'S OWN, NOT THE SHELL'S (2026-11-21). Run from a
# shell that held SERVER_PORT=3001 and CLARITY_ROLE=prod - an agent session
# under another Clarity server - the first run started on 3001, took that
# port's default id (the id of the server already on this machine) and saved
# it into the new install's .env. So:
#   - the .env names the port, the name and the id outright, every time;
#   - the id is -ServerId, or a new one made from the name - never read from
#     the environment, and never left for the server to work out from a port;
#   - the server (and clarity-pair) start with every Clarity setting removed
#     from their environment, so only the install's own .env speaks.

# A server's own setting, by name (the same list as lib/machineEnv.js CLARITY_SETTING).
function Test-ClaritySettingName {
    param([string]$Name)
    return ($Name -match '^(SERVER_PORT|HTTPS_PORT|SERVER_NAME|SERVER_ID|BIND_HOST|PROJECTS_ROOT|CORS_ORIGINS)$' -or $Name -match '^CLARITY_')
}

# Every setting a Clarity server reads from its environment.
function Get-ClaritySettingNames {
    @([Environment]::GetEnvironmentVariables().Keys | Where-Object { Test-ClaritySettingName $_ })
}

# --- the machine's settings file (2026-11-21) ----------------------------------
#
# ONE FILE OF ENVIRONMENT FOR EVERY CLARITY ON THIS COMPUTER. Production and dev
# side by side need the same PATH additions, PATHEXT, CLAUDE_CMD_PATH, PYTHON*
# and RECIPEBOOK_* settings and profile folders. They lived only in production's
# service definition, so a dev server started any other way had none of them,
# and its agents were "not installed". Each server reads this file at start,
# before its own .env (clarity-server/lib/machineEnv.js).
#
# WHERE: %ProgramData%\Clarity\machine.env - the computer's, not an account's or
# an install's: outside every install, so no update or fresh install replaces it,
# and in the place Windows keeps data for all of a computer's programs. Made
# here, its folder is readable only by this account (which the services run as),
# administrators and SYSTEM: a service's environment can hold tokens.
#
# MADE ONCE: when there is none, from the environment of the service this
# install will be, or else production's ClarityServer (its definition, beside
# its WinSW file); with neither, an empty file that says what goes in it. A
# server's own settings are never written to it - each install's .env has those.
function Get-MachineEnvPath { return (Join-Path $env:ProgramData 'Clarity\machine.env') }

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

# The <env> settings of the first of these services that is registered and has
# its definition beside its WinSW file: @{ Service; File; Env } or $null.
function Get-ServiceEnvironment {
    param([string[]]$Names)
    foreach ($n in $Names) {
        $svc = Get-CimInstance Win32_Service -Filter "Name='$n'" -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $svc) { continue }
        $xml = [IO.Path]::ChangeExtension((Get-ExeFromCommandLine $svc.PathName), '.xml')
        if (-not (Test-Path -LiteralPath $xml)) { continue }
        $doc = New-Object Xml.XmlDocument
        try { $doc.Load($xml) } catch { continue }
        $found = [ordered]@{}
        foreach ($e in @($doc.SelectNodes('/service/env'))) { $found[$e.GetAttribute('name')] = $e.GetAttribute('value') }
        return @{ Service = $n; File = $xml; Env = $found }
    }
    return $null
}

# One NAME=value line as dotenv reads it back: quoted when a # or a quote would
# otherwise change it.
function ConvertTo-EnvLine {
    param([string]$Name, [string]$Value)
    if ($Value -notmatch "[#'`"``]|^\s|\s$") { return "$Name=$Value" }
    if ($Value -notmatch "'") { return "$Name='$Value'" }
    return "$Name=`"$Value`""
}

function Initialize-MachineEnv {
    param([string]$File, [string[]]$ServiceNames)
    if (Test-Path -LiteralPath $File) { return "Machine settings: $File (kept as it is)" }
    $lines = @(
        "# Clarity's machine settings: the environment every Clarity server on this computer needs.",
        "# Each install (production, dev, test) reads this file when it starts, before its own .env.",
        "# One NAME=value per line. A name the server already has is left as it is; the PATH",
        "# entries here go first, then the server's own.",
        "# Not here: a server's own settings (CLARITY_*, SERVER_PORT, HTTPS_PORT, SERVER_NAME,",
        "# SERVER_ID, BIND_HOST, PROJECTS_ROOT, CORS_ORIGINS). They go in each install's .env,",
        "# and a server refuses them from this file."
    )
    $from = Get-ServiceEnvironment -Names $ServiceNames
    if ($from) {
        $lines += "# Made from the $($from.Service) service's environment ($($from.File))."
        foreach ($k in $from.Env.Keys) {
            if ((Test-ClaritySettingName $k) -or $k -notmatch '^[\w.-]+$') { continue }
            $lines += ConvertTo-EnvLine -Name $k -Value $from.Env[$k]
        }
        $said = "Machine settings: $File, made from the $($from.Service) service's environment"
    } else {
        $lines += @('# For example:', '# PATHEXT=.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WSF;.MSH;.PS1', '# CLAUDE_CMD_PATH=C:\Users\me\AppData\Roaming\npm\claude.cmd', '# PATH=C:\Program Files\nodejs;C:\Users\me\AppData\Roaming\npm')
        $said = "Machine settings: $File, empty for now. Settings every Clarity on this computer needs go there."
    }
    # IT CAN HOLD A TOKEN (review H2, 2026-11-21). The folder may already be there,
    # readable by every local user, so the limit was set only on a folder made
    # here, and a failed icacls still wrote the file. Now the file is made empty,
    # it and its folder are limited, the file's access is checked - and only then
    # does anything go in it. If that fails it is deleted: no readable copy is left.
    $folder = Split-Path -Parent $File
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    [IO.File]::WriteAllText($File, '')
    if (-not (Set-OwnOnlyAccess -Folder $folder -File $File)) {
        Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
        return "[WARN] Machine settings: $File was not written, because who can read it could not be limited to this account, administrators and SYSTEM. Nothing was left there. Each Clarity on this computer starts without it."
    }
    [IO.File]::WriteAllText($File, (($lines -join "`r`n") + "`r`n"), (New-Object Text.UTF8Encoding $false))
    return $said
}

# The folder and the file readable only by this account, administrators and
# SYSTEM - and the file checked to be. False if either could not be done.
function Set-OwnOnlyAccess {
    param([string]$Folder, [string]$File)
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $null = Invoke-Native { & icacls.exe $Folder /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "*$($me):(OI)(CI)M" }
    if ($LASTEXITCODE -ne 0) { return $false }
    $null = Invoke-Native { & icacls.exe $File /inheritance:r /grant:r '*S-1-5-32-544:F' '*S-1-5-18:F' "*$($me):M" }
    if ($LASTEXITCODE -ne 0) { return $false }
    try { $who = @((Get-Acl -LiteralPath $File).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value }) } catch { return $false }
    return (@($who | Where-Object { $_ -notin @('S-1-5-32-544', 'S-1-5-18', $me) }).Count -eq 0)
}

# Runs $Run with those settings removed from this process - so from anything it
# starts - and gives them back after: with irm | iex this is the user's own shell.
function Invoke-WithoutClaritySettings {
    param([scriptblock]$Run)
    $held = @{}
    foreach ($n in Get-ClaritySettingNames) { $held[$n] = [Environment]::GetEnvironmentVariable($n); [Environment]::SetEnvironmentVariable($n, $null) }
    try { & $Run } finally { foreach ($n in $held.Keys) { [Environment]::SetEnvironmentVariable($n, $held[$n]) } }
}

# The name people see: the one given, else this computer's name. Never the
# role as well: the page adds " (dev)" to it (review M7: "workstation dev (dev)").
function Get-ServerName {
    param([string]$Name)
    if ($Name.Trim()) { return $Name.Trim() }
    # The full host name, as the server's own os.hostname() has it.
    return [System.Net.Dns]::GetHostName().ToLower()
}

# " --port <n>" for this install's commands, off the port they assume (3001).
function Get-PortOption {
    param([int]$ServerPort)
    if ($ServerPort -eq 3001) { return '' }
    return " --port $ServerPort"
}

# The line after the first (localhost) link: a fresh install listens on
# this computer only, so another device is paired in two steps.
function Get-PairElsewhereLine {
    param([string]$Path, [int]$ServerPort)
    $p = Get-PortOption -ServerPort $ServerPort
    return "To pair another device: run `"$Path\bin\clarity-access.cmd`" open-network$p in an administrator terminal (for the firewall rule), then `"$Path\bin\clarity-pair.cmd`" --print$p in any terminal"
}

# A NEW id, made from the name: "<name>-<code>". The code (no look-alike
# characters) means a fresh install, or a second server with the same name, is a
# different server to every browser and every other server.
function New-ServerId {
    param([string]$Name)
    $base = (($Name.ToLower() -replace '[^a-z0-9]+', '-').Trim('-'))
    if (-not $base) { $base = 'server' }
    if ($base.Length -gt 40) { $base = $base.Substring(0, 40).Trim('-') }
    $chars = 'abcdefghjkmnpqrstuvwxyz23456789'
    $bytes = New-Object byte[] 4
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $code = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
    return "$base-$code"
}

# Who the new server is: its name, its id (given and checked, or new), its role
# and its Windows service's name (given, or its role's).
function Get-ServerIdentity {
    param([string]$Name, [string]$Id, [string]$Role, [string]$Service = '')
    $serverName = Get-ServerName -Name $Name
    if ($Id -and $Id -cnotmatch '^[a-z0-9][a-z0-9-]{0,62}$') { throw "-ServerId must be 1 to 63 lowercase letters, digits or -, such as home-server" }
    if ($Service -and $Service -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$') { throw "-ServiceName must be letters, digits, - or _ (up to 80), such as ClarityServer-dev" }
    return @{ Name = $serverName; Id = $(if ($Id) { $Id } else { New-ServerId -Name $serverName }); Role = $Role
              Service = $(if ($Service) { $Service } else { Get-DefaultServiceName -Role $Role }); ServiceGiven = [bool]$Service }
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

# The new install's .env, line by line.
function Get-FirstRunSettings {
    param([string]$ProjectsPath, [int]$ServerPort, [hashtable]$Identity)
    $lines = @("PROJECTS_ROOT=$ProjectsPath", "SERVER_PORT=$ServerPort", "HTTPS_PORT=$($ServerPort + 400)", "SERVER_NAME=$($Identity.Name)", "CLARITY_SERVER_ID=$($Identity.Id)")
    if ($Identity.Role) { $lines += "CLARITY_ROLE=$($Identity.Role)" }
    return $lines + "CLARITY_SERVICE_NAME=$($Identity.Service)" + 'CLARITY_ACCESS=locked'
}

# An .env that is already there: it says locked, replacing any CLARITY_ACCESS line
# (M2: the install just said "Locked", and the server reads only its own .env),
# and gains each other setting it does not have. What it has, it keeps.
# With -KeepAccess - the access file on this port is this server's own, so its
# paired devices stay - its CLARITY_ACCESS line stays too.
function Merge-FirstRunSettings {
    param([string[]]$Existing, [string[]]$Settings, [switch]$KeepAccess)
    $out = @($Existing | Where-Object { $KeepAccess -or $_ -notmatch '^\s*CLARITY_ACCESS\s*=' })
    foreach ($line in $Settings) {
        $name = ($line -split '=', 2)[0]
        if (-not ($out | Where-Object { $_ -match "^\s*$name\s*=" })) { $out += $line }
    }
    return $out
}

# The new server's access file: kept when it is this id's own, else new and
# locked - any earlier server's file on this port moved aside first, whatever is
# in it. Returns what to say ([*]: said on screen).
#
# NEVER LOST (a laptop, rc30, 2026-12-06): this looked only for step 1's `keys`
# and `members`. A server's file is step 2 (lib/keyStore.js writeAccessFile):
# its devices are in `set` and its key pair in `identity`, with no `keys` - so
# the test server's device list on that port was overwritten, not moved aside.
function Initialize-AccessFile {
    param([string]$File, [string]$Id, [int]$ServerPort)
    if (Test-OwnAccessFile -File $File -Id $Id) { return "[*] This computer already has $Id's access file for port $ServerPort, so its paired devices stay." }
    $said = 'Locked: only paired devices can use it, and only this computer can reach it'
    if (Test-Path -LiteralPath $File) {
        $aside = $File -replace '\.json$', ".before-$(Get-Date -Format 'yyyyMMdd-HHmmssfff').json"
        Move-Item -LiteralPath $File -Destination $aside
        # The log only: the installer asked about this before it changed anything (Confirm-NewServer).
        $said = "Locked, with no paired devices: the earlier server's access file on this port was moved to $aside. Pair your devices with this new server."
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $File) -Force | Out-Null
    $access = [ordered]@{ server_id = $Id; keys = @(); members = @(); session_control = $false; listen = 'this-computer'; updated_at = (Get-Date).ToUniversalTime().ToString('o') }
    [IO.File]::WriteAllText($File, ($access | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
    return $said
}

# Is the access file on this port this server's own? It names its server.
function Test-OwnAccessFile {
    param([string]$File, [string]$Id)
    if (-not (Test-Path -LiteralPath $File)) { return $false }
    try { $held = Get-Content -LiteralPath $File -Raw | ConvertFrom-Json } catch { return $false }
    return [bool]($held.server_id -and $held.server_id -ceq $Id)
}

# WOULD THIS FRESH INSTALL REPLACE AN EARLIER SERVER? (Brett, 2026-12-06) The
# check Initialize-AccessFile moves a file aside by: an access file on this port
# that is not this server's own. Its id is the one it will run as - the root's
# .env's, if one is there, else -ServerId (none: a new id, never the file's).
function Test-ReplacesServer {
    param([string]$AccessFile, [string]$EnvFile, [string]$Id)
    if (-not (Test-Path -LiteralPath $AccessFile)) { return $false }
    if (Test-Path -LiteralPath $EnvFile) { $own = Get-EnvValue @(Get-Content -LiteralPath $EnvFile) 'CLARITY_SERVER_ID'; if ($own) { $Id = $own } }
    return -not (Test-OwnAccessFile -File $AccessFile -Id $Id)
}

# Asked before anything changes, default No. -Yes goes on, saying the warning in
# one line; a run that cannot ask says the question and stops. $true: go on.
function Confirm-NewServer {
    param([int]$ServerPort)
    $warning = "A Clarity server already used port $ServerPort on this computer. Installing here makes a new server: browsers and servers paired with the old one will need to pair again."
    $question = "$warning To keep them, cancel and run the installer with -Update instead. Continue with a new server?"
    if ($Yes) { Say $warning 'Yellow'; return $true }
    if (-not (Test-CanAsk)) { Say "$question Default is no" 'Yellow' }
    return (Read-YesNo $question $false)
}

# One setting's value in .env lines, or ''.
function Get-EnvValue {
    param([string[]]$Lines, [string]$Name)
    $line = @($Lines | Where-Object { $_ -match "^\s*$Name\s*=" })[0]
    if (-not $line) { return '' }
    return ($line -split '=', 2)[1].Trim().Trim('"', "'")
}

# An .env that names another port than this install was given: started anyway,
# the server would come up on its .env's port while the installer looked after
# - and moved aside - another port's access file. Refused; '' when they agree.
function Get-PortRefusal {
    param([string[]]$Lines, [int]$ServerPort)
    $p = Get-EnvValue $Lines 'SERVER_PORT'
    if ($p -and $p -ne "$ServerPort") { return "The .env here says SERVER_PORT=$p, but this install was given port $ServerPort. Run it again with -Port $p." }
    return ''
}

# The access file for a port, in that account's profile.
function Get-AccessFilePath {
    param([hashtable]$Account, [int]$ServerPort)
    return (Join-Path $Account.Profile ".clarity-server\access-$ServerPort.json")
}

# The first run's .env - written, or merged into the one already there - and its
# access file. What to say; throws, before writing anything, on a port refusal.
function Set-FirstRunFiles {
    param([string]$EnvFile, [string]$AccessFile, [string]$ProjectsPath, [int]$ServerPort, [hashtable]$Identity)
    $lines = Get-FirstRunSettings -ProjectsPath $ProjectsPath -ServerPort $ServerPort -Identity $Identity
    if (Test-Path -LiteralPath $EnvFile) {
        $existing = @(Get-Content -LiteralPath $EnvFile)
        $refusal = Get-PortRefusal -Lines $existing -ServerPort $ServerPort
        if ($refusal) { throw $refusal }
        # The .env's own role names its service when -ServiceName was not given:
        # a dev .env recorded production's ClarityServer (review M10).
        $role = Get-EnvValue $existing 'CLARITY_ROLE'
        if ($role -and -not $Identity.ServiceGiven) {
            $Identity = $Identity.Clone(); $Identity.Service = Get-DefaultServiceName -Role $role
            $lines = Get-FirstRunSettings -ProjectsPath $ProjectsPath -ServerPort $ServerPort -Identity $Identity
        }
        # The id the server will run as: an .env already there keeps its own.
        $runAs = Get-EnvValue $existing 'CLARITY_SERVER_ID'
        if (-not $runAs) { $runAs = $Identity.Id }
        $lines = Merge-FirstRunSettings -Existing $existing -Settings $lines -KeepAccess:(Test-OwnAccessFile -File $AccessFile -Id $runAs)
    }
    [IO.File]::WriteAllText($EnvFile, (($lines -join "`r`n") + "`r`n"), (New-Object Text.UTF8Encoding $false))
    return (Initialize-AccessFile -File $AccessFile -Id (Get-EnvValue $lines 'CLARITY_SERVER_ID') -ServerPort $ServerPort)
}

# Returns $null when the first run finished, or what carries on from where it
# stopped: { Retry = the command; Admin = it needs an administrator terminal }.
# Its settings, the machine's, and the server started (as a process, or as the
# Windows service with -Service) - not with -NoSetup. What it does goes to the
# log; problems to the screen.
function Complete-FreshInstall {
    param([string]$Path, [string]$ProjectsPath)
    $code = Join-Path $Path 'current'
    $server = Join-Path $code 'clarity-server'
    $retryInstall = [pscustomobject]@{ Retry = (Get-InstallerCommand); Admin = $false }
    $retryStart = [pscustomobject]@{ Retry = "& `"$Path\start-clarity.bat`""; Admin = $false }
    $retrySetup = [pscustomobject]@{ Retry = "& `"$code\setup-service.bat`" -ServiceName $ServiceName"; Admin = $true }
    $envFile = Join-Path $Path '.env'
    $accessFile = Get-AccessFilePath -Account $script:ServerAccount -ServerPort $Port

    try { $identity = Get-ServerIdentity -Name $ServerName -Id $ServerId -Role $Role -Service $ServiceName } catch { Write-Error $_.Exception.Message; return $retryInstall }
    try { $said = Set-FirstRunFiles -EnvFile $envFile -AccessFile $accessFile -ProjectsPath $ProjectsPath -ServerPort $Port -Identity $identity } catch { Write-Error $_.Exception.Message; return $retryInstall }
    # A warning ([*]: an access file kept or moved aside) is said; the rest is detail.
    if ($said.StartsWith('[*]')) { Say $said 'Yellow' } else { Write-Detail $said }
    # The environment every Clarity on this computer shares: made once, read before the .env.
    $said = Initialize-MachineEnv -File (Get-MachineEnvPath) -ServiceNames @(@($identity.Service, 'ClarityServer') | Select-Object -Unique)
    if ($said.StartsWith('[WARN]')) { Say $said 'Yellow' } else { Write-Detail $said }
    # -NoSetup: laid out completely - packages, .env, access file, machine
    # settings - and not started, as a process or as a service.
    if ($NoSetup) { return $null }

    # Never a second server on a port that is taken, and never stop what holds it.
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
        Write-Error "Port $Port is already in use, so Clarity was not started. Free it first."
        if ($ServiceName) { return $retrySetup } else { return $retryStart }
    }
    $logs = Join-Path $Path 'logs'
    New-Item -ItemType Directory -Path $logs -Force | Out-Null
    $proc = $null
    if ($ServiceName) {
        # As its own Windows service (-Service): set up and started by the
        # service setup, which names everything for it and records it in the .env.
        $setup = Join-Path $code 'scripts\setup-service.ps1'
        $said = Invoke-WithoutClaritySettings { Invoke-Native { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -InstallPath $Path -ServiceName $ServiceName -UserName $script:ServerAccount.UserName -UserProfile $script:ServerAccount.Profile } }
        Write-Detail (@($said) -join "`n")
        if ($LASTEXITCODE -ne 0) { Write-Host (@($said) -join "`n"); Write-Error "The Windows service $ServiceName was not set up."; return $retrySetup }
        $log = Join-Path $logs "$ServiceName.err.log"
    } else {
        # Through cmd, so its output goes to the log by cmd's own redirection: Start-Process's
        # -Redirect* would make the server inherit this installer's handles, and a caller
        # reading the installer's output (an agent, a test) would wait for the server to end.
        $log = Join-Path $logs 'first-run.log'
        # With none of this shell's Clarity settings: only the install's own .env speaks.
        # By its full path, so a later start-servers.bat can tell it is this install's own.
        $proc = Invoke-WithoutClaritySettings { Start-Process -FilePath 'cmd.exe' -ArgumentList "/d /c node `"$server\lib\server.js`" > `"$log`" 2>&1" -WorkingDirectory $server -WindowStyle Hidden -PassThru }
    }
    # Ready when its own /health answers (the process ending first means it failed).
    $up = $false
    for ($i = 0; $i -lt 120 -and -not $up -and -not ($proc -and $proc.HasExited); $i++) {
        try { $up = (Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2).service -eq 'clarity-server' } catch { Start-Sleep -Milliseconds 500 }
    }
    if (-not $up) {
        # Its own last words first: a refusal (old settings, a bad setting) is one plain line.
        $last = if (Test-Path -LiteralPath $log) { @(Get-Content -LiteralPath $log -Tail 3) -join "`n" } else { '' }
        Write-Error "The server did not start. See $log`n$last"
        if ($ServiceName) { return $retrySetup } else { return $retryStart }
    }
    if ($proc) { Write-Detail "Clarity is running (process $($proc.Id)) on http://localhost:$Port." }
    else { Write-Detail "Clarity is running as the Windows service $ServiceName on http://localhost:$Port." }
    return $null
}

# The page, opened on this computer with the first pairing link, so it opens
# paired (decision 12) - or, with -PrintLink, the link printed for whoever runs
# this. Printed too when no one can see a page opened here (Test-CanShowPage).
# $null when it worked, else how to carry on.
function Open-FirstPage {
    param([string]$Path)
    $code = Join-Path $Path 'current'
    $pair = Join-Path $code 'clarity-server\bin\clarity-pair.mjs'
    $print = $PrintLink -or -not (Test-CanShowPage)
    $how = if ($print) { '--print' } else { '--open' }
    $said = Invoke-WithoutClaritySettings { Invoke-Native { & node $pair --first $how --port $Port } }
    $ok = ($LASTEXITCODE -eq 0)
    if ($print -or -not $ok) { Write-Host (@($said) -join "`n") } else { Write-Detail (@($said) -join "`n") }
    if (-not $ok) { return [pscustomobject]@{ Retry = "& `"$code\bin\clarity-pair.cmd`" $how$(Get-PortOption -ServerPort $Port)"; Admin = $false } }
    return $null
}

# Can someone see a browser this run opens? Not in session 0 - services, ssh
# (sshd is a service, so its sessions are too), tasks run whether signed in or
# not - which has no desktop anyone sees; and not where Windows says this is no
# interactive window station. An attached console says nothing: ssh has one.
function Test-CanShowPage {
    return [Environment]::UserInteractive -and ([Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0)
}

# WHERE TO LOOK FOR AN INSTALL (Brett, 2026-12-06), one place: -InstallPath if
# given; else the install this script was run from (<root>\current\install.ps1
# gives <root>); else C:\Clarity.
function Get-InstallPlace {
    param([string]$Given, [string]$ScriptPath)
    if ($Given) { return $Given }
    if ($ScriptPath) {
        $dir = Split-Path -Parent $ScriptPath
        $root = Split-Path -Parent $dir
        if ($root -and ((Split-Path -Leaf $dir) -ieq 'current') -and (Test-Path -LiteralPath (Join-Path $root 'versions'))) { return $root }
    }
    return 'C:\Clarity'
}

# WHERE CLARITY ALREADY IS (decision 14): its root, or ''. An install in the
# old layout throws the one line (Resolve-InstallRoot).
# AN INSTALL THAT FINISHED: its version in place and its own settings (.env),
# which the first run writes. One that stopped before that (npm refused on a work
# computer, 0.9.10) is not one: an update cannot keep settings it never had, and
# refused it, so the install is run again over it - its projects kept.
function Find-ExistingInstall {
    param([string]$Place)
    $root = Find-InstallRoot $Place
    if ($root -and (Test-Path -LiteralPath (Join-Path $root '.env'))) { return $root }
    return ''
}

# Where Clarity's files are, finished or not, or ''.
function Find-InstallRoot {
    param([string]$Place)
    if (-not $Place -or -not (Test-Path -LiteralPath $Place)) { return '' }
    try { $root = Resolve-InstallRoot $Place } catch { if ($_.Exception.Message -like '*is in the old layout*') { throw }; return '' }
    Repair-CurrentLink $root
    if (Test-Path -LiteralPath (Join-Path $root 'current\clarity-server')) { return $root }
    return ''
}

# THE CLOSING LINES (decision 10), in order; (4) and (5) only when they apply.
# The last line of an install that finished. The party popper is made from its
# code point: this file is read as ANSI when run from disk by Windows PowerShell.
function Say-Success {
    Say "$([char]::ConvertFromUtf32(0x1F389)) Success! Clarity is installed." 'Green'
}

function Get-ClosingLines {
    param([int]$ServerPort, [string[]]$NotSignedIn = @(), [string]$SignInCommand = '')
    $lines = @(
        "Clarity is installed and running at http://localhost:$ServerPort, open in your browser.",
        'Agents run commands and change files on this computer without asking you first.',
        'To limit what an agent may do in a project, set skip_permissions to false for that project in projects.json (Claude Code only, for now).'
    )
    if (@($NotSignedIn).Count) { $lines += "Still to sign in: $(@($NotSignedIn) -join ', '). Sign in from a terminal with each agent's own sign-in command." }
    if ($SignInCommand) { $lines += "To start Clarity when you sign in, run: $SignInCommand" }
    return , $lines
}

function Install-Clarity {
    # Setting up a Windows service needs an administrator terminal: said before
    # anything is asked, downloaded or changed.
    if ($ServiceName -and -not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Write-Error "-Service sets Clarity up as a Windows service, which needs an administrator terminal. Open PowerShell as administrator and run this again. Nothing was changed."
        return
    }

    # An install already here is updated (decisions 14, 17): an update repairs a broken one.
    try { $found = Find-ExistingInstall (Get-InstallPlace -Given $InstallPath -ScriptPath $InstallerFile) } catch { Say $_.Exception.Message 'Red'; $script:InstallExit = 1; return }
    if ($found) { $script:InstallExit = Update-Existing -Root $found; return }
    $named = @()
    if ($InstallAgentsGiven) { try { $named = Get-NamedAgents $InstallAgents } catch { Say $_.Exception.Message 'Red'; $script:InstallExit = 1; return } }

    # --- the questions, all before anything is done ---------------------------------
    $root = if ($InstallPathGiven) { $InstallPath } else { 'C:\Clarity' }
    if (-not $InstallPathGiven -and -not (Read-YesNo 'Install Clarity in C:\Clarity?' $true)) {
        $other = ''
        try { $other = Read-Host 'Which folder should Clarity be installed in?' } catch { }
        if (-not "$other".Trim()) { Say 'No folder was given. Nothing was changed.'; return }
        $root = "$other".Trim()
    }
    try { $root = Resolve-InstallRoot $root } catch { Say $_.Exception.Message 'Red'; $script:InstallExit = 1; return }
    $script:InstallPath = $root
    $current = Join-Path $root 'current'
    $projectsPath = if ($ProjectsPath) { $ProjectsPath.TrimEnd('\') } else { Join-Path $root 'Projects' }

    $installNode = $false
    if (-not (Test-NodeOk)) {
        if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Say 'Clarity needs Node.js 20 or later, and winget is not here to install it. Install Node.js from https://nodejs.org, then run this again. Nothing was changed.' 'Red'; $script:InstallExit = 1; return }
        if (-not (Read-YesNo 'Clarity needs Node.js 20 or later. Install Node.js?' $true)) { Say 'Clarity cannot run without Node.js. Install it from https://nodejs.org, then run this again. Nothing was changed.'; return }
        $installNode = $true
    }
    $installGit = $false
    if (-not (Test-GitOk)) {
        if (Get-Command winget -ErrorAction SilentlyContinue) { $installGit = Read-YesNo 'Agents use Git to work on your projects. Install Git?' $true }
        else { Say '[WARN] Git is not installed, and winget is not here to install it. Agents work best with it: https://git-scm.com/download/win' 'Yellow' }
    }

    # The agents (not with -NoSetup, which lays out Clarity only, not started).
    $have = @($InstallerAgents | Where-Object { Test-AgentInstalled $_ })
    $chosen = Get-ChosenAgents -Have $have -NoSetup:$NoSetup -Given:$InstallAgentsGiven -Named $named
    if ($null -eq $chosen) {
        Write-Error "No agent was picked, so nothing was installed. Clarity needs at least one: Claude Code, Codex, GitHub Copilot CLI or Grok. Name one with -InstallAgents, or run this again where you can answer the questions."
        return
    }
    # The Root Session's agent, unless the projects folder already has its projects.json.
    $rootAgent = $null
    if (-not (Test-Path -LiteralPath (Join-Path $projectsPath 'projects.json'))) {
        $rootAgents = if ($NoSetup) { @() } else { @($have) + @($chosen) }
        try { $rootAgent = Select-RootAgent -Agents $rootAgents -Given $RootAgent } catch { Say $_.Exception.Message 'Red'; $script:InstallExit = 1; return }
        if ($rootAgent) {
            Say 'The Root Session is a session to start with.'
            Say 'You can ask its agent to do work for you at any time, as you get started.'
            Say "The Root Session will run $($rootAgent.Label)."
            Say 'You can change its agent later in Clarity, with Change agent.'
        }
    }

    $withKokoro = Get-KokoroChoice

    $startAtSignIn = $false
    if (-not $NoSetup -and -not $ServiceName) {
        $startAtSignIn = if ($StartAtSignIn) { $true } else { Read-YesNo 'Start Clarity when you sign in?' $false }
    }

    # --- checks that refuse before anything changes -----------------------------------
    # A server already on the port holds the port the new one needs. Said before
    # anything changes; never stopped from here. With -NoSetup too: it writes
    # the access file for this port, which is that server's.
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
        Write-Error "Port $Port is already in use. Stop the server on it, then run this again. Nothing was changed."
        return
    }
    # An earlier server on this port (its access file, in this account's profile):
    # a new server here means pairing again. Asked, default No.
    if ((Test-ReplacesServer -AccessFile (Get-AccessFilePath -Account $script:ServerAccount -ServerPort $Port) -EnvFile (Join-Path $root '.env') -Id $ServerId) -and -not (Confirm-NewServer -ServerPort $Port)) {
        Say 'Nothing was changed.'
        return
    }

    # --- the quiet run (decision 9) -----------------------------------------------------
    Say 'Installing now. This can take a few minutes.'
    Say "I'll be back when it's done."
    Open-InstallLog $root
    Write-Detail "Install root $root; projects $projectsPath; port $Port; channel $Channel"

    if ($installNode) {
        Say 'Installing Node.js.'
        # winget's own answer says which of the two it was: Node's installer is
        # machine-wide, so a declined administrator prompt, an account that can't
        # install programs, or a winget still setting itself up after a first
        # sign-in all end here without Node.
        $wingetOk = Invoke-Winget -Verb install -Id 'OpenJS.NodeJS.LTS'
        if (-not (Test-NodeOk)) {
            if (-not $wingetOk) { Write-Error "Node.js was not installed: winget could not install it. This happens when the administrator prompt is declined, when this account can't install programs, or while winget is still setting itself up after a first sign-in. Install Node.js 20 or later from https://nodejs.org, then run this again. Details: $script:InstallLog"; return }
            Write-Error "Node.js was installed but is not on PATH yet. Close and reopen PowerShell, then run this again. Details: $script:InstallLog"; return
        }
    }
    if ($installGit) {
        Say 'Installing Git.'
        if (-not (Invoke-Winget -Verb install -Id 'Git.Git')) { Say "[WARN] Git was not installed. Details: $script:InstallLog" 'Yellow' }
    }

    # Download, and check it against its published fingerprint, BEFORE
    # anything of Clarity's changes: a refused package leaves it as it was. A
    # download is kept in $DownloadFolder until the install has finished, so
    # running the installer again carries on from it.
    Say 'Downloading Clarity.'
    $tempExtract = Join-Path $env:TEMP "clarity-extract"
    try {
        if ($PackagePath) {
            $tempZip = Join-Path $env:TEMP "clarity-download.zip"
            Copy-Item -LiteralPath $PackagePath -Destination $tempZip -Force   # TESTING ONLY: a local package
            Assert-PackageFingerprint -Zip $tempZip -Sha256 $PackageSha256
        } else {
            $tempZip = Save-ChannelPackage -ZipUrl $ZipUrl -Folder $DownloadFolder
        }
        Write-Detail "Downloaded $(if ($PackagePath) { $PackagePath } else { $ZipUrl })"
    } catch {
        Write-Error $_.Exception.Message
        Write-NotFinished -What 'install' -Retry (Get-InstallerCommand)
        return
    }

    # The version folder, named for the version: <root>\versions\<version>.
    $version = Get-PackageVersion $tempZip
    if (-not $version -or $version -eq 'unknown') { Write-Error "The package does not say its version, so it was not installed. Nothing was changed."; return }
    $folder = Join-Path $root "versions\$version"
    if (Test-Path -LiteralPath $folder) { Remove-TreeSafely $folder }   # left by a failed install
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    try {
        if (Test-Path $tempExtract) { Remove-Item -Recurse -Force $tempExtract }
        # Not Expand-Archive: it took 25 seconds for this package, this takes 4.
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $tempZip).ProviderPath, $tempExtract)
        # A single wrapper directory (GitHub archive style), or the contents directly.
        $topLevelItems = Get-ChildItem -Path $tempExtract
        $topLevelDirs = $topLevelItems | Where-Object { $_.PSIsContainer }
        $from = if ($topLevelDirs.Count -eq 1 -and $topLevelItems.Count -eq 1) { $topLevelDirs[0].FullName } else { $tempExtract }
        Get-ChildItem -Path $from | Move-Item -Destination $folder -Force
        if ($withKokoro) { Request-KokoroVoice -Folder $folder -Why 'install.ps1 -WithKokoro' }
        # Only now, with the version folder complete, does <root>\current point
        # at it - a failed install never leaves current naming a broken tree.
        Complete-InstallLayout -Root $root -Folder $folder
        Write-Detail "Files extracted to $folder, reached at $current"
    } catch {
        Write-Error "Extraction failed: $_"
        Write-NotFinished -What 'install' -Retry (Get-InstallerCommand)
        return
    } finally {
        # A local package's copy goes; a download stays until the install has finished.
        if ($PackagePath) { Remove-Item -Path $tempZip -Force -ErrorAction SilentlyContinue }
        Remove-Item -Path $tempExtract -Recurse -Force -ErrorAction SilentlyContinue
    }
    # The projects folder: <root>\Projects, or -ProjectsPath (written to .env as PROJECTS_ROOT).
    New-Item -ItemType Directory -Path $projectsPath -Force | Out-Null
    if ($rootAgent -and (Write-RootSession -ProjectsPath $projectsPath -Agent $rootAgent)) { Write-Detail "projects.json written: the Root Session runs $($rootAgent.Label)." }

    $agentsNow = @($have) + @(Install-ChosenAgents -Root $root -Agents $chosen)

    # The first run (TODO 023, D7): locked, this computer only, and started.
    # One that did not finish ends with the one line that says so.
    # -NoSetup: its settings written, and not started (Complete-FreshInstall).
    if (-not $NoSetup) { Say 'Starting Clarity.' }
    $unfinished = Complete-FreshInstall -Path $root -ProjectsPath $projectsPath
    if ($unfinished) {
        Write-NotFinished -What 'install' -Retry $unfinished.Retry -Admin:$unfinished.Admin
        return
    }
    if ($NoSetup) {
        if (-not $PackagePath) { Remove-Item -LiteralPath $DownloadFolder -Recurse -Force -ErrorAction SilentlyContinue }
        Say "Clarity is installed in $root. To start it, run: `"$root\start-clarity.bat`""
        Say-Success
        return
    }
    if ($startAtSignIn) {
        try { Register-SignInStart $root; Write-Detail "Clarity starts when $env:USERNAME signs in (task $(Get-SignInTaskName $root))" }
        catch { Say "[WARN] Clarity could not be set to start when you sign in: $($_.Exception.Message)" 'Yellow'; $startAtSignIn = $false }
    }

    # The sign-ins first (decision 7): the agents need signing in before Clarity is
    # any use. Then the page (decision 12), its pairing link made only now, so it
    # cannot expire during the sign-ins; they never end the installer, so the link
    # is always given (a laptop, rc30). Then the closing lines.
    $notSignedIn = Invoke-AgentSignIns -Agents $agentsNow
    # Then the Root Session's agent, which must be able to answer before the page opens.
    $rootNow = Get-RootSessionAgent -ProjectsPath $projectsPath -Written $rootAgent
    $rootState = Confirm-RootAgentReady -Agent $rootNow
    if ($rootState -ne 'ready') {
        Write-Error (Get-RootAgentNotReadyText -Agent $rootNow -State $rootState -OpenCommand "& `"$current\bin\clarity-pair.cmd`" --first --open$(Get-PortOption -ServerPort $Port)")
        return
    }
    $unfinished = Open-FirstPage -Path $root
    if ($unfinished) {
        Write-NotFinished -What 'install' -Retry $unfinished.Retry -Admin:$unfinished.Admin
        return
    }
    # Finished: the download is not needed again.
    if (-not $PackagePath) { Remove-Item -LiteralPath $DownloadFolder -Recurse -Force -ErrorAction SilentlyContinue }
    $signInCommand = if ($startAtSignIn -or $ServiceName) { '' } else { Get-SignInStartCommand $root }
    foreach ($line in (Get-ClosingLines -ServerPort $Port -NotSignedIn $notSignedIn -SignInCommand $signInCommand)) { Say $line }
    Say-Success
}

# AN INSTALL THAT IS ALREADY HERE (decisions 14, 17, 18): what would be updated
# is listed, and one question asked; No goes through the list one at a time.
# Returns the exit code.
function Update-Existing {
    param([string]$Root)
    $script:InstallPath = $Root
    $current = Join-Path $Root 'current'
    $local = Get-LocalVersion -Path $current
    $remote = if ($PackagePath) { Get-PackageVersion $PackagePath } else { Get-ChannelVersion -Silent }
    $items = @()
    if ($remote -and $remote -ne $local) { $items += [pscustomobject]@{ Key = 'clarity'; Text = "Clarity $local to $remote" } }
    foreach ($a in @($InstallerAgents | Where-Object { Test-AgentInstalled $_ })) { $items += [pscustomobject]@{ Key = $a.Key; Text = $a.Label; Agent = $a } }
    if (Test-WingetUpgrade 'Git.Git') { $items += [pscustomobject]@{ Key = 'git'; Text = 'Git' } }
    if (Test-WingetUpgrade 'OpenJS.NodeJS.LTS') { $items += [pscustomobject]@{ Key = 'node'; Text = 'Node.js' } }
    Say "Clarity $local is installed in $Root."
    if (-not $items.Count) { Say 'Everything is up to date. Nothing was changed.'; return 0 }
    Say 'These can be updated:'
    foreach ($i in $items) { Say "  $($i.Text)" }
    $picked = if (Read-YesNo 'Update all of these?' $true) { $items } else { @($items | Where-Object { Read-YesNo "Update $($_.Text)?" $true }) }
    if (-not @($picked).Count) { Say 'Nothing was changed.'; return 0 }

    Say 'Installing now. This can take a few minutes.'
    Say "I'll be back when it's done."
    Open-InstallLog $Root
    foreach ($w in @(@{ Key = 'git'; Id = 'Git.Git'; Name = 'Git' }, @{ Key = 'node'; Id = 'OpenJS.NodeJS.LTS'; Name = 'Node.js' })) {
        if (@($picked | Where-Object { $_.Key -eq $w.Key }).Count) {
            Say "Updating $($w.Name)."
            if (-not (Invoke-Winget -Verb upgrade -Id $w.Id)) { Say "[WARN] $($w.Name) was not updated. Details: $script:InstallLog" 'Yellow' }
        }
    }
    $agentNames = @($picked | Where-Object { $_.Agent } | ForEach-Object { $_.Agent.Names }) -join ','
    $withClarity = @($picked | Where-Object { $_.Key -eq 'clarity' }).Count -gt 0
    if (-not $withClarity -and -not $agentNames) { return 0 }
    $script:UpdateAgentsOnly = $agentNames
    $script:AgentsOnlyRun = -not $withClarity
    return (Invoke-SideBySideUpdate -Path $Root)
}
# Leave with an exit code. Run from a file, that is exit. Run as `irm ... | iex`,
# exit would close the person's PowerShell window, and with it the message that
# says what went wrong: the code is left in $LASTEXITCODE and the block returns.
function Stop-Installer {
    param([int]$Code)
    if ($PSCommandPath) { exit $Code }
    $global:LASTEXITCODE = $Code
}

# Run: self-test, start at sign-in, update, or install.
if ($SelfTest) {
    Stop-Installer (Invoke-InstallerSelfTest); return
}
if ($StartAtSignIn -and -not $Update) {
    # On an install that is already there, -StartAtSignIn only turns that on.
    try { $found = Find-ExistingInstall (Get-InstallPlace -Given $InstallPath -ScriptPath $InstallerFile) } catch { Say $_.Exception.Message 'Red'; Stop-Installer 1; return }
    if ($found) {
        try { Register-SignInStart $found } catch { Say "[ERROR] Clarity could not be set to start when you sign in: $($_.Exception.Message)" 'Red'; Stop-Installer 1; return }
        Say "Clarity in $found will start when you sign in."
        Stop-Installer 0; return
    }
}
if ($Update -or $AgentsOnly) {
    # The side-by-side updater is always fetched fresh from the channel (or taken
    # from -PackagePath), so an old copy of this script still updates with the
    # current logic.
    $place = Get-InstallPlace -Given $InstallPath -ScriptPath $InstallerFile
    try { $found = Find-ExistingInstall $place; $files = Find-InstallRoot $place } catch { Say $_.Exception.Message 'Red'; Stop-Installer 1; return }
    if ($found) {
        if ($AgentsOnly) { $script:AgentsOnlyRun = $true }
        Stop-Installer (Invoke-SideBySideUpdate -Path $found); return
    }
    # One that never finished is installed again (Find-ExistingInstall), below.
    if (-not $files -or $AgentsOnly) { Say "No Clarity install at $place. If yours is elsewhere, run again with -InstallPath <folder>. Nothing was changed." 'Red'; Stop-Installer 1; return }
    $InstallPath = $files
    # -UPDATE ASKS NOTHING (Brett, 2026-12-17: "if the -Update path does things
    # that are going to trigger questions then we are not just doing the update"):
    # the install is finished with the defaults, and no agent added.
    $Yes = $true
    if (-not $InstallAgentsGiven) { $InstallAgentsGiven = $true; $InstallAgents = '' }
}
$script:InstallExit = 0
Install-Clarity
Stop-Installer $script:InstallExit

} $PSBoundParameters

@echo off
setlocal enabledelayedexpansion

REM Start Clarity. start-servers.bat --help says how. It never opens another
REM window. Started by a person (no mode, or local), Clarity runs in the
REM background and this says ONE line when it is up, then returns: the window
REM is the person's again (issue #57). stop stops it. Service, dev and test
REM run in the foreground, in this console. The detail is in the log files.

REM Get the directory where this batch file is located (removes trailing backslash)
set "SCRIPT_DIR=%~dp0"
set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"

REM THE INSTALL ROOT. An install runs from <root>\current (a junction) or
REM <root>\versions\<version>; this machine's settings (.env, the service's .exe),
REM its logs and its Projects folder are at <root>. Anything else (a repo
REM checkout) keeps them in this folder.
set "ENV_DIR=%SCRIPT_DIR%"
set "LOG_DIR=%SCRIPT_DIR%\logs"
set "DEFAULT_PROJECTS=%SCRIPT_DIR%"
for %%R in ("%SCRIPT_DIR%\..") do set "UP1=%%~fR"
for %%R in ("%SCRIPT_DIR%\..\..") do set "UP2=%%~fR"
for %%R in ("%SCRIPT_DIR%\..") do set "UP1_NAME=%%~nxR"
set "INSTALL_ROOT="
for %%R in ("%SCRIPT_DIR%") do set "HERE_NAME=%%~nxR"
if /i "%UP1_NAME%"=="versions" set "INSTALL_ROOT=%UP2%"
if /i "%HERE_NAME%"=="current" if exist "%UP1%\versions\" set "INSTALL_ROOT=%UP1%"
if defined INSTALL_ROOT (
    set "ENV_DIR=%INSTALL_ROOT%"
    set "LOG_DIR=%INSTALL_ROOT%\logs"
    set "DEFAULT_PROJECTS=%INSTALL_ROOT%\Projects"
)

REM Determine PROJECTS_ROOT (where projects.json lives)
REM Priority: 1) PROJECTS_ROOT from .env  2) <root>\Projects in an install, this folder otherwise
set "PROJECTS_ROOT="
set "SVC_NAME="

REM Check for the .env file
if exist "%ENV_DIR%\.env" (
    REM First check for PROJECTS_ROOT
    for /f "tokens=1,* delims==" %%a in ('type "%ENV_DIR%\.env" ^| findstr /i "^PROJECTS_ROOT="') do (
        set "PROJECTS_ROOT=%%b"
    )
    REM Load CORS_ORIGINS from .env
    for /f "tokens=1,* delims==" %%a in ('type "%ENV_DIR%\.env" ^| findstr /i "^CORS_ORIGINS="') do (
        set "CORS_ORIGINS=%%b"
    )
    REM The install's declared role (prod/dev/test). Read HERE, before any mode
    REM applies its default - otherwise the mode's "set CLARITY_ROLE=prod" runs
    REM first, node inherits it, dotenv will not override an already-set value,
    REM and a .env saying test is silently ignored. A role already set in the
    REM environment (e.g. by the service definition) still wins over .env.
    if not defined CLARITY_ROLE (
        for /f "tokens=1,* delims==" %%a in ('type "%ENV_DIR%\.env" ^| findstr /i "^CLARITY_ROLE="') do (
            set "CLARITY_ROLE=%%~b"
        )
    )
    REM This install's own Windows service (setup-service.bat records it).
    for /f "tokens=1,* delims==" %%a in ('type "%ENV_DIR%\.env" ^| findstr /i "^CLARITY_SERVICE_NAME="') do (
        set "SVC_NAME=%%~b"
    )
)
REM An install from before the name was recorded: production's ClarityServer.
if not defined SVC_NAME set "SVC_NAME=ClarityServer"
set "SVC_EXE=%ENV_DIR%\%SVC_NAME%.exe"

if not defined PROJECTS_ROOT set "PROJECTS_ROOT=%DEFAULT_PROJECTS%"

REM THE ARGUMENTS: [mode] [service command] [-LogLevel <level>], -LogLevel
REM anywhere. -LogLevel sets the server's LOG_LEVEL for this run: at debug or
REM trace the console shows every line, not only the one start-up line.
set "MODE="
set "VERB="
:read_args
if "%~1"=="" goto :args_read
if /i "%~1"=="-LogLevel" (
    set "LOG_LEVEL=%~2"
    shift
    shift
    goto :read_args
)
if not defined MODE (set "MODE=%~1") else if not defined VERB (set "VERB=%~1")
shift
goto :read_args
:args_read

if /i "%MODE%"=="--help" goto :show_help
if /i "%MODE%"=="-h" goto :show_help
if /i "%MODE%"=="/?" goto :show_help
if /i "%MODE%"=="service" goto :service
if /i "%MODE%"=="stop" goto :stop_server
if /i "%MODE%"=="frontend" goto :start_frontend_only
if /i "%MODE%"=="local" goto :start_local_server
if /i "%MODE%"=="dev" goto :start_dev_server
if /i "%MODE%"=="test" goto :start_test_server
if "%MODE%"=="" goto :start_local_server
echo [ERROR] Unknown command "%MODE%". Run start-servers.bat --help to see the commands.
exit /b 1

REM ================================================
REM HELP
REM ================================================
:show_help
echo Usage: start-servers.bat [mode] [-LogLevel error^|warn^|info^|debug^|trace]
echo.
echo   (none), local   Start Clarity in the background and open its page
echo   stop            Stop this install's Clarity
echo   test            A test server on 3003/3403, in this console
echo   dev             A dev server on 3002/3402 with the Vite page on 5174, in this console
echo   frontend        Only the Vite page on 5174, for a server already running
echo   service         What the Windows service runs (no page is opened)
echo   service --start ^| --stop ^| --restart ^| --status
echo                   Control this install's Windows service (%SVC_NAME%)
echo.
echo   -LogLevel debug shows every line in the console, not only the start-up line.
echo   The full log is always in %LOG_DIR%\clarity-server.log
exit /b 0

REM ================================================
REM SERVICE CONTROL COMMANDS
REM ================================================
:service
if /i "%VERB%"=="--start" goto :service_start
if /i "%VERB%"=="--stop" goto :service_stop
if /i "%VERB%"=="--restart" goto :service_restart
if /i "%VERB%"=="--status" goto :service_status
if "%VERB%"=="" goto :start_service_mode
echo [ERROR] Unknown service command "%VERB%". Run start-servers.bat --help to see the commands.
exit /b 1

:service_start
"%SVC_EXE%" start
if errorlevel 1 (
    echo [ERROR] The %SVC_NAME% service did not start. Its logs are in %LOG_DIR%
    exit /b 1
)
goto :eof

:service_stop
"%SVC_EXE%" stop
goto :eof

:service_restart
"%SVC_EXE%" stop
timeout /t 2 /nobreak > nul
"%SVC_EXE%" start
if errorlevel 1 (
    echo [ERROR] The %SVC_NAME% service did not start. Its logs are in %LOG_DIR%
    exit /b 1
)
goto :eof

:service_status
"%SVC_EXE%" status
goto :eof

REM ================================================
REM SERVICE MODE (what WinSW runs: the server in the foreground, no page)
REM ================================================
:start_service_mode
REM WHAT THIS INSTALL IS (2026-10-18). Declared here so nothing downstream has
REM to infer it from a port number - the server reports it on /health, the
REM updater refuses prod unless told, and test tooling targets a role. Already
REM set in the environment wins, so a second install can say what it is
REM without editing this file.
if not defined CLARITY_ROLE set CLARITY_ROLE=prod

REM THE PORTS ARE THIS INSTALL'S OWN (2026-11-21): from the service definition's
REM <env>, else the install's .env; production's 3001/3401 only for production.
REM A dev service whose definition named no port started on 3001 and killed
REM production. scripts\server-ports.ps1 decides, and frees a port only from
REM this install's own earlier server (how a crashed server recovers) - never
REM from anything else, which it names and refuses.
call :resolve_ports
if errorlevel 1 exit /b 1

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is not on this account's PATH, so Clarity cannot start.
    exit /b 1
)

REM Wait for a port freed above to be released
REM Use ping instead of timeout (works in service context without input redirection)
ping -n 5 127.0.0.1 > nul

if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"
pushd "%SCRIPT_DIR%\clarity-server"
REM Run Node in foreground - this is what WinSW monitors. By its full path, so
REM its command line shows it is this install's server (scripts\server-ports.ps1).
node "%SCRIPT_DIR%\clarity-server\lib\server.js"
set "CODE=%errorlevel%"
echo [%date% %time%] Node server exited with code %CODE%
popd
exit /b %CODE%

REM ================================================
REM FRONTEND ONLY MODE (just the Vite dev server, for a server already running)
REM ================================================
:start_frontend_only
REM The backend must list this page's address (http://localhost:5174) in its
REM CORS_ORIGINS: a server without an enforced key trusts only its own page and
REM those (lib/requestGuard.js).
if not defined SERVER_PORT set SERVER_PORT=3001
if not defined FRONTEND_PORT set FRONTEND_PORT=5174
cd /d "%SCRIPT_DIR%\frontend"
set "VITE_SERVER_PORT=%SERVER_PORT%"
npm run dev -- --port %FRONTEND_PORT%
goto :eof

REM ================================================
REM LOCAL SERVER MODE (default): the server serves the built app itself
REM ================================================
:start_local_server
REM Declared role for this mode (see the note in service mode).
if not defined CLARITY_ROLE set CLARITY_ROLE=prod
REM A PERSON STARTED IT: the server opens its page once it is up (lib/startup.js
REM decides; never as a service, from the updater or in a test run).
set "CLARITY_OPEN_PAGE=1"
REM THE SERVER SERVES THE APP ITSELF (0.7.51): no second process, and no
REM Vite on an installed machine. A checkout with no built app builds it once.
REM In the background (scripts\start-background.ps1).
set "IN_BACKGROUND=1"
if not exist "%SCRIPT_DIR%\frontend\dist\index.html" (
    echo Building the app once - this checkout has no built copy yet.
    pushd "%SCRIPT_DIR%\frontend"
    call npm run build > nul
    popd
)
goto :start_main_server

REM ================================================
REM DEV SERVER MODE: the server, and the Vite page (HMR) in this same console
REM ================================================
:start_dev_server
REM Declared role for this mode (see the note in service mode).
if not defined CLARITY_ROLE set CLARITY_ROLE=dev
set SERVER_PORT=3002
set HTTPS_PORT=3402
set FRONTEND_PORT=5174
REM The dev server trusts its Vite page only because it is named here: a server
REM without an enforced key trusts its own page and CORS_ORIGINS, nothing else.
if not defined CORS_ORIGINS set "CORS_ORIGINS=http://localhost:%FRONTEND_PORT%"
set "START_VITE=1"
goto :start_main_server

REM ================================================
REM TEST SERVER MODE
REM ================================================
:start_test_server
REM Declared role for this mode (see the note in service mode).
if not defined CLARITY_ROLE set CLARITY_ROLE=test
REM Fixed ports for this mode; anything on them that is not this install's own
REM earlier server is left running and the start refused (see service mode).
set SERVER_PORT=3003
set HTTPS_PORT=3403
set "PROJECTS_ROOT=%PROJECTS_ROOT%\test-projects"
goto :start_main_server

REM ================================================
REM STOP: this install's own server on its ports, by scripts\server-ports.ps1's
REM rule - a process that is not this install's server is named, never stopped.
REM ================================================
:stop_server
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\scripts\server-ports.ps1" -Install "%SCRIPT_DIR%" -EnvFile "%ENV_DIR%\.env" -Stop
exit /b %errorlevel%

REM ================================================
REM MAIN SERVER STARTUP (local in the background; dev and test in the
REM foreground, in this console)
REM ================================================
:start_main_server
REM The ports, and this install's own earlier server stopped - nothing else
REM (see the note in service mode).
call :resolve_ports
if errorlevel 1 exit /b 1

REM HTTPS certificates, so the server binds BOTH HTTP and HTTPS side by side.
REM Made once, quietly; what the generator said is in the log folder.
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"
if not exist "%USERPROFILE%\.clarity-server\server.crt" (
    pushd "%SCRIPT_DIR%\clarity-server"
    node bin\generate-cert.js > "%LOG_DIR%\generate-cert.log" 2>&1
    popd
)

REM DEV: the Vite page runs in THIS console, in the background (start /b), so
REM Ctrl+C here ends it with the server - no second window.
if defined START_VITE (
    pushd "%SCRIPT_DIR%\frontend"
    set "VITE_SERVER_PORT=%SERVER_PORT%"
    start "" /b cmd /d /c npm run dev -- --port %FRONTEND_PORT%
    popd
)

REM LOCAL: in the background, and the window is the person's again once it is up.
if defined IN_BACKGROUND (
    "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\scripts\start-background.ps1" -Install "%SCRIPT_DIR%" -Port !SERVER_PORT! -LogDir "%LOG_DIR%"
    exit /b !errorlevel!
)

pushd "%SCRIPT_DIR%\clarity-server"
REM By its full path, so its command line shows it is this install's server
REM (scripts\server-ports.ps1).
node "%SCRIPT_DIR%\clarity-server\lib\server.js"
set "CODE=%errorlevel%"
popd
exit /b %CODE%

REM ================================================
REM The ports this start uses, into SERVER_PORT and HTTPS_PORT, with this
REM install's own earlier server stopped (scripts\server-ports.ps1). Exit code 1,
REM with the reason already said, when it must not start: a non-production
REM install with no port of its own, or a port held by anything else.
REM ================================================
:resolve_ports
set "PORTS_OK="
REM PowerShell by its full path: a service's PATH may not hold its folder, and
REM without the port decision the service would not start (code review, 2026-11-22).
set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
for /f "tokens=1,2" %%p in ('""%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\scripts\server-ports.ps1" -Install "%SCRIPT_DIR%" -EnvFile "%ENV_DIR%\.env""') do (
    set "SERVER_PORT=%%p"
    set "HTTPS_PORT=%%q"
    set "PORTS_OK=1"
)
if not defined PORTS_OK exit /b 1
exit /b 0

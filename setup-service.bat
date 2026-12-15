@echo off
REM ============================================================
REM Clarity Server - Windows Service Setup
REM ============================================================
REM Sets this install up as its own Windows service. Run it from an
REM administrator terminal. The work is done by scripts\setup-service.ps1:
REM
REM   setup-service.bat                               the install's own name
REM   setup-service.bat -ServiceName ClarityServer-dev
REM
REM The service is named by the install: -ServiceName, else CLARITY_SERVICE_NAME
REM in .env, else ClarityServer (prod), ClarityServer-dev or ClarityServer-test
REM by its role. See docs\WINDOWS-SERVICE-SETUP.md.
REM ============================================================

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-service.ps1" %*
set "CODE=%errorlevel%"
echo.
REM A setup that did not finish ends with one line: how to carry on.
if not "%CODE%"=="0" echo [ERROR] The service setup did NOT finish. To carry on, run this in an administrator terminal: "%~f0" %*  (files already downloaded are kept, so they are not downloaded again)
pause
exit /b %CODE%

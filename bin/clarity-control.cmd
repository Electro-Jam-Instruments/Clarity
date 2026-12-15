@echo off
REM A session controlling another session, with its pass (TODO 023, 4.5). See clarity-server\bin\clarity-control.mjs.
node "%~dp0..\clarity-server\bin\clarity-control.mjs" %*

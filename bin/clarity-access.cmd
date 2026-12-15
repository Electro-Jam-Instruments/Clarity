@echo off
REM Locking this Clarity server, step by step (TODO 023). See clarity-server\bin\clarity-access.mjs.
node "%~dp0..\clarity-server\bin\clarity-access.mjs" %*

@echo off
REM A pairing link for this machine's locked Clarity server (TODO 023). See clarity-server\bin\clarity-pair.mjs.
node "%~dp0..\clarity-server\bin\clarity-pair.mjs" %*

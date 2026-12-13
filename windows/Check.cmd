@echo off
setlocal
cd /d "%~dp0"
"runtime\node.exe" check.mjs
set "result=%errorlevel%"
if not "%result%"=="0" echo Check failed.
pause
exit /b %result%

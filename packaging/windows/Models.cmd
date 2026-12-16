@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
"%~dp0runtime\node\node.exe" "%~dp0runtime\models.mjs" %*
set "status=%errorlevel%"
if "%~1"=="" pause
exit /b %status%

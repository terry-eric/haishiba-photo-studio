@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
set "PYTHONDONTWRITEBYTECODE=1"
set "PHOTO_STUDIO_PORT=47916"
set "PHOTO_STUDIO_PYTHON=%~dp0runtime\python\python.exe"
"%~dp0runtime\node\node.exe" "%~dp0outputs\studio\cli.mjs" %*
exit /b %errorlevel%

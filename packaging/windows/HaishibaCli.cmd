@echo off
set "PHOTO_STUDIO_PORT=47197"
set "PHOTO_STUDIO_PYTHON=%~dp0runtime\python\python.exe"
"%~dp0runtime\node\node.exe" "%~dp0outputs\studio\cli.mjs" %*
exit /b %errorlevel%

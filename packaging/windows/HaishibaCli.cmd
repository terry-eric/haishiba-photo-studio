@echo off
set "PHOTO_STUDIO_PORT=47197"
"%~dp0runtime\node\node.exe" "%~dp0outputs\studio\cli.mjs" %*
exit /b %errorlevel%

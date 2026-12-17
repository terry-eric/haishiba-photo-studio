@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "%~dp0runtime\node\node.exe" (
  echo Please extract the complete ZIP before installing the Codex skill.
  if /I not "%~1"=="--batch" pause
  exit /b 1
)
if /I "%~1"=="--batch" (
  "%~dp0runtime\node\node.exe" "%~dp0runtime\install-skill.mjs" --batch
) else (
  "%~dp0runtime\node\node.exe" "%~dp0runtime\install-skill.mjs"
)
set "result=%errorlevel%"
if /I not "%~1"=="--batch" pause
exit /b %result%

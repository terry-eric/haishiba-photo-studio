@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
echo Checking Haishiba public release files...
"%~dp0runtime\node\node.exe" "%~dp0runtime\verify.mjs"
set "result=%errorlevel%"
if /I not "%~1"=="--batch" pause
exit /b %result%

@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
set "landing_exit=%errorlevel%"
if not "%landing_exit%"=="0" echo Installation did not complete. Please read the message above.
pause
exit /b %landing_exit%

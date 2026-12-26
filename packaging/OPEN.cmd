@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0soft-landing\open.ps1"
set "landing_exit=%errorlevel%"
if not "%landing_exit%"=="0" pause
exit /b %landing_exit%

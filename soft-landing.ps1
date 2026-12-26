# Optional Windows launcher. No installation, registry writes or ExecutionPolicy changes.
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'Node.js 22+ is required. Install Node, reopen PowerShell and try again.'
}
& node.exe (Join-Path $PSScriptRoot 'src\cli.js') @args
exit $LASTEXITCODE

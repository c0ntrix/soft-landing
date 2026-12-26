# Optional Windows launcher. No installation, registry writes or ExecutionPolicy changes.
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'Node.js 22+ is required. Install Node, reopen PowerShell and try again.'
}
$landingCli = Join-Path $PSScriptRoot 'src\cli.js'
if ($MyInvocation.ExpectingInput) {
    # Windows PowerShell 5.1 otherwise sends native programs ASCII, losing notes and filenames.
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $input | & node.exe $landingCli @args
} else {
    # Leave interactive and redirected stdin attached directly to Node.
    & node.exe $landingCli @args
}
exit $LASTEXITCODE

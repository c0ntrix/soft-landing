# Optional Windows launcher. No installation, registry writes or ExecutionPolicy changes.
$ErrorActionPreference = 'Stop'
$landingCli = [IO.Path]::Combine($PSScriptRoot, 'src\cli.js')
try {
    if ($MyInvocation.ExpectingInput) {
        # PowerShell 5.1 otherwise encodes a native pipeline as ASCII. Look up
        # the enumerator here so -File does not pre-read redirected stdin.
        $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $ExecutionContext.SessionState.PSVariable.GetValue('input') | & node.exe $landingCli @args
    } else {
        & node.exe $landingCli @args
    }
    exit $LASTEXITCODE
} catch [System.Management.Automation.CommandNotFoundException] {
    throw 'Node.js 22+ is required. Install Node, reopen PowerShell and try again.'
}

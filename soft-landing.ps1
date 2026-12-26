# Optional Windows launcher. No installation, registry writes or ExecutionPolicy changes.
$ErrorActionPreference = 'Stop'
$landingCli = [IO.Path]::Combine($PSScriptRoot, 'src\cli.js')
try {
    # Reading the enumerator by name keeps -File from decoding redirected
    # stdin with the console code page. A host stream can be open but empty.
    $piped = @($ExecutionContext.SessionState.PSVariable.GetValue('input'))
    if ($piped.Count -gt 0) {
        $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $piped | & node.exe $landingCli @args
    } else {
        & node.exe $landingCli @args
    }
    exit $LASTEXITCODE
} catch [System.Management.Automation.CommandNotFoundException] {
    throw 'Node.js 22+ is required. Install Node, reopen PowerShell and try again.'
}

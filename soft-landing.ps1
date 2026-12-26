# Optional Windows launcher. No installation, registry writes or ExecutionPolicy changes.
$ErrorActionPreference = 'Stop'
$landingCli = [IO.Path]::Combine($PSScriptRoot, 'src\cli.js')
try {
    if ($MyInvocation.PipelinePosition -gt 1) {
        # Only re-encode objects from an upstream PowerShell command.
        # A -File invocation may expect input too. Leave those bytes to Node.
        # Looking up the enumerator here avoids the host's automatic stdin reader.
        $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $ExecutionContext.SessionState.PSVariable.GetValue('input') | & node.exe $landingCli @args
    } else {
        & node.exe $landingCli @args
    }
    exit $LASTEXITCODE
} catch [System.Management.Automation.CommandNotFoundException] {
    throw 'Node.js 22+ is required. Install Node, reopen PowerShell and try again.'
}

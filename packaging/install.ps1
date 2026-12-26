param(
    [string]$SkillRoot,
    [string]$ShortcutDirectory,
    [switch]$NoCheck
)
$ErrorActionPreference = 'Stop'
try {
    if ($env:PROCESSOR_ARCHITEW6432 -eq 'ARM64' -or $env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { throw 'This package requires Windows x64. Windows ARM is not yet supported.' }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'This package requires Windows x64.' }
    if (-not $SkillRoot) {
        $landingCodexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
        $SkillRoot = Join-Path $landingCodexHome 'skills'
    }
    if ($SkillRoot -notmatch '^(?:[a-z]:[\\/]|\\\\)') { throw 'The skill folder must be an absolute path.' }
    $SkillRoot = [System.IO.Path]::GetFullPath($SkillRoot)
    $landingTarget = Join-Path $SkillRoot 'soft-landing'
    $landingInstaller = Join-Path $PSScriptRoot 'soft-landing\install.cjs'
    $landingRuntime = Join-Path $PSScriptRoot 'soft-landing\skills\soft-landing\app\runtime'
    $landingNode = Join-Path $landingRuntime 'node.exe'
    $landingPin = Join-Path $landingRuntime 'runtime.json'
    foreach ($file in @($landingInstaller, $landingNode, $landingPin)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Extract the entire Windows release ZIP into a new folder, then open INSTALL.cmd.' }
    }
    # A launcher may inherit a module path without the Get-FileHash cmdlet.
    $landingHasher = [System.Security.Cryptography.SHA256]::Create()
    $landingStream = [System.IO.File]::OpenRead($landingNode)
    try { $landingHash = [BitConverter]::ToString($landingHasher.ComputeHash($landingStream)).Replace('-', '') }
    finally { $landingStream.Dispose(); $landingHasher.Dispose() }
    $landingExpected = (Get-Content -LiteralPath $landingPin -Raw | ConvertFrom-Json).sha256
    if (-not $landingHash -or $landingHash -ne $landingExpected) { throw 'The bundled runtime is damaged. Download and extract the entire ZIP again.' }
    & $landingNode $landingInstaller $SkillRoot
    if ($LASTEXITCODE -ne 0) { exit 1 }

    $landingMenu = Join-Path $landingTarget 'app\Start-Soft-Landing.ps1'
    $landingArguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $landingMenu + '"'
    try {
        if (-not $ShortcutDirectory) { $ShortcutDirectory = [Environment]::GetFolderPath('Desktop') }
        [System.IO.Directory]::CreateDirectory($ShortcutDirectory) | Out-Null
        $landingShortcutPath = Join-Path $ShortcutDirectory 'Soft Landing.lnk'
        if (Test-Path -LiteralPath $landingShortcutPath) { throw 'A shortcut with this name already exists.' }
        $landingShell = New-Object -ComObject WScript.Shell
        $landingShortcut = $landingShell.CreateShortcut($landingShortcutPath)
        $landingShortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $landingShortcut.Arguments = $landingArguments
        $landingShortcut.WorkingDirectory = Join-Path $landingTarget 'app'
        $landingShortcut.Description = 'Soft Landing - Graceful checkpoints for Codex tasks'
        $landingShortcut.Save()
        Write-Host ('Open the menu by double-clicking ' + $landingShortcutPath)
    } catch {
        Write-Host ('Desktop launcher unavailable. ' + $_.Exception.Message) -ForegroundColor Yellow
        Write-Host ('Open the menu with Win+R and run' + [Environment]::NewLine + '  powershell.exe ' + $landingArguments)
    }
    if (-not $NoCheck) {
        Write-Host "`nChecking Codex setup without starting a task..."
        & (Join-Path $landingTarget 'app\runtime\node.exe') (Join-Path $landingTarget 'app\src\cli.js') doctor
        if ($LASTEXITCODE -ne 0) { Write-Host 'After fixing the issue above, choose Check setup in the menu.' -ForegroundColor Yellow }
    }
    Write-Host ''
    Write-Host 'Try the menu option "View a paused example (offline)" without a Codex account.'
    Write-Host 'In a new Codex task, type "Use $soft-landing to check my setup."'
    exit 0
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}

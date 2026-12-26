# INSTALL dot-sources this file to reuse the verification step only.
param([switch]$VerifyOnly)
$ErrorActionPreference = 'Stop'

$landingPackage = [IO.Path]::GetDirectoryName($PSScriptRoot)

function Get-VerifiedLandingFile($Manifest, [string]$Name) {
    $path = Join-Path $landingPackage $Name
    $problem = "The file $Name is missing or damaged. Download and extract the entire ZIP again."
    if (-not [IO.File]::Exists($path) -or ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)) { throw $problem }
    # A launcher may inherit a module path without the Get-FileHash cmdlet.
    $hasher = [System.Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($path)
    try { $hash = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $hasher.Dispose() }
    if ($Manifest.$Name -isnot [string] -or $hash -ne $Manifest.$Name) { throw $problem }
    return $path
}

try {
    if ($env:PROCESSOR_ARCHITEW6432 -eq 'ARM64' -or $env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { throw 'This package requires Windows x64. Windows ARM is not yet supported.' }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'This package requires Windows x64.' }
    try {
        $landingManifest = Get-Content -LiteralPath (Join-Path $landingPackage 'CONTENTS.sha256.json') -Raw | ConvertFrom-Json
    } catch { throw 'The package file list is missing or damaged. Download and extract the entire ZIP again.' }
    $landingOpen = Get-VerifiedLandingFile $landingManifest 'soft-landing/open.cjs'
    $landingInstaller = Get-VerifiedLandingFile $landingManifest 'soft-landing/install.cjs'
    $landingNode = Get-VerifiedLandingFile $landingManifest 'soft-landing/skills/soft-landing/app/runtime/node.exe'
    if (-not $VerifyOnly) {
        & $landingNode $landingOpen
        exit $LASTEXITCODE
    }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}

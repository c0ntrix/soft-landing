param(
    [string]$SkillRoot,
    [string]$ShortcutDirectory,
    [switch]$NoCheck
)
$ErrorActionPreference = 'Stop'

function Get-VerifiedLandingFile($Manifest, [string]$Name) {
    $path = Join-Path $PSScriptRoot $Name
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
    if (-not $SkillRoot) {
        $landingCodexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
        $SkillRoot = Join-Path $landingCodexHome 'skills'
    }
    if ($SkillRoot -notmatch '^(?:[a-z]:[\\/]|\\\\)') { throw 'The skill folder must be an absolute path.' }
    $SkillRoot = [System.IO.Path]::GetFullPath($SkillRoot)
    $landingTarget = Join-Path $SkillRoot 'soft-landing'
    try {
        $landingManifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'CONTENTS.sha256.json') -Raw | ConvertFrom-Json
    } catch { throw 'The installation file list is missing or damaged. Download and extract the entire ZIP again.' }
    $landingInstaller = Get-VerifiedLandingFile $landingManifest 'soft-landing/install.cjs'
    $landingNode = Get-VerifiedLandingFile $landingManifest 'soft-landing/skills/soft-landing/app/runtime/node.exe'
    & $landingNode $landingInstaller $SkillRoot
    if ($LASTEXITCODE -ne 0) { exit 1 }

    $landingApp = Join-Path $landingTarget 'app'
    $landingArguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "{0}\Start-Soft-Landing.ps1"'
    try {
        # Resolve junctions once. Base64 preserves Unicode through PowerShell 5.1's console code page.
        $landingEncoded = & $landingNode -p "Buffer.from(require('node:fs').realpathSync.native(process.argv[1])).toString('base64')" $landingApp
        if ($LASTEXITCODE -ne 0 -or -not $landingEncoded) { throw 'Could not resolve the installed app folder.' }
        $landingApp = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($landingEncoded))
        if (-not $ShortcutDirectory) { $ShortcutDirectory = [Environment]::GetFolderPath('Desktop') }
        [System.IO.Directory]::CreateDirectory($ShortcutDirectory) | Out-Null
        $landingShortcutPath = Join-Path $ShortcutDirectory 'Soft Landing.lnk'
        if (Test-Path -LiteralPath $landingShortcutPath) { throw 'A shortcut with this name already exists.' }
        # WScript.Shell loses characters outside the system code page. Use
        # the Unicode Shell Link interface and publish without replacing a file.
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class LandingShortcut {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink {}

    // COM method order follows IShellLinkW in ShObjIdl_core.h.
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW {
        void GetPath(IntPtr path, int length, IntPtr findData, int flags);
        void GetIDList(out IntPtr id);
        void SetIDList(IntPtr id);
        void GetDescription(IntPtr text, int length);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory(IntPtr path, int length);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
        void GetArguments(IntPtr text, int length);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetHotkey(out short key);
        void SetHotkey(short key);
        void GetShowCmd(out int mode);
        void SetShowCmd(int mode);
        void GetIconLocation(IntPtr file, int length, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string file, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, int reserved);
        void Resolve(IntPtr window, int flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }

    public static void Save(string file, string exe, string arguments, string folder) {
        IShellLinkW link = (IShellLinkW)new ShellLink();
        try {
            link.SetPath(exe);
            link.SetArguments(arguments);
            link.SetWorkingDirectory(folder);
            link.SetDescription("Soft Landing - Save and resume Codex tasks");
            ((IPersistFile)link).Save(file, true);
        } finally { Marshal.ReleaseComObject(link); }
    }
}
'@
        $landingPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $landingTemp = Join-Path $ShortcutDirectory ([Guid]::NewGuid().ToString() + '.lnk')
        try {
            [LandingShortcut]::Save($landingTemp, $landingPowerShell, ($landingArguments -f $landingApp), $landingApp)
            [System.IO.File]::Move($landingTemp, $landingShortcutPath)
        } finally { [System.IO.File]::Delete($landingTemp) }
        Write-Host ('Open the menu by double-clicking ' + $landingShortcutPath)
    } catch {
        Write-Host ('Desktop launcher unavailable. ' + $_.Exception.Message) -ForegroundColor Yellow
        Write-Host ('Open the menu with Win+R and run' + [Environment]::NewLine + '  powershell.exe ' + ($landingArguments -f $landingApp))
    }
    Write-Host ''
    Write-Host 'Installation finished offline. Choose option 1 (Check setup) in the menu to verify Codex sign-in and quota.'
    Write-Host 'Try the menu option "View a paused example (offline)" without a Codex account.'
    Write-Host 'In a new Codex task, type "Use $soft-landing to check my setup."'
    exit 0
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}

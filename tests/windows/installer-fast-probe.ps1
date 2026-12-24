# Compile the production NSIS hook against a read-only probe stub in a temporary install.
$ErrorActionPreference = 'Stop'
$hook = (Resolve-Path (Join-Path $PSScriptRoot '../../apps/desktop/src-tauri/nsis/manager-lifecycle.nsh')).Path
$makensis = (Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
if (!$makensis) {
    $makensis = Get-ChildItem -Path "$env:LOCALAPPDATA\tauri\NSIS*\makensis.exe" -File |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (!$makensis) { throw 'Build the NSIS installer before running the probe.' }
$root = Join-Path ([IO.Path]::GetTempPath()) ('multi-awe-probe-' + [guid]::NewGuid())
$install = Join-Path $root 'Install With Spaces'
$marker = Join-Path $install 'fallback.txt'
$harness = Join-Path $root 'harness.exe'
$children = @()

function Assert-Probe([bool]$expectFallback) {
    if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker }
    $run = Start-Process -FilePath $harness -WindowStyle Hidden -PassThru
    try {
        if (!$run.WaitForExit(25000)) { $run.Kill(); throw 'Probe harness timed out.' }
        if ($run.ExitCode -ne 0 -or (Test-Path -LiteralPath $marker) -ne $expectFallback) {
            throw "Unexpected probe result (expected PowerShell fallback=$expectFallback, exit=$($run.ExitCode))."
        }
    } finally { $run.Dispose() }
}

try {
    foreach ($folder in @('nsis', 'scripts', 'other', 'Install With Spaces/cli', 'Install With Spaces/assistant-runtime')) {
        $null = New-Item -Path (Join-Path $root $folder) -ItemType Directory -Force
    }
    Copy-Item -LiteralPath $hook -Destination (Join-Path $root 'nsis')
    Copy-Item -LiteralPath "$PSScriptRoot/../../apps/desktop/src-tauri/scripts/installer-identity.ps1" -Destination "$root\scripts"
    @'
param([string] $InstallDir, [switch] $CheckOnly)
if ($CheckOnly) { exit 1 } # Silent setup must use a single verified close pass.
[IO.File]::WriteAllText([IO.Path]::Combine($InstallDir, 'fallback.txt'), 'check')
exit 0
'@ | Set-Content -LiteralPath (Join-Path $root 'scripts/stop-installed-manager.ps1') -Encoding ASCII
    @'
Unicode true
RequestExecutionLevel user
Name "MultiAWE probe fixture"
OutFile "harness.exe"
SilentInstall silent
!include LogicLib.nsh
!include FileFunc.nsh
!include "nsis\manager-lifecycle.nsh"
Section
  StrCpy $MultiAweTarget "$EXEDIR\Install With Spaces"
  Call MultiAweReleaseDirectory
SectionEnd
'@ | Set-Content -LiteralPath (Join-Path $root 'harness.nsi') -Encoding ASCII
    & $makensis /INPUTCHARSET UTF8 /V2 (Join-Path $root 'harness.nsi')
    if ($LASTEXITCODE -ne 0) { throw 'NSIS probe fixture build failed.' }
    Assert-Probe $false

    $fixture = Join-Path $root 'other/multi-awe.exe'
    Add-Type -TypeDefinition 'class Fixture { static void Main() { System.Threading.Thread.Sleep(120000); } }' -OutputAssembly $fixture -OutputType ConsoleApplication
    $children += Start-Process -FilePath $fixture -WindowStyle Hidden -PassThru
    $images = @('multi-awe.exe', 'multi-gpt.exe', 'cli/mawe.exe', 'assistant-runtime/node.exe', 'assistant-runtime/assistant.exe') | ForEach-Object { Join-Path $install $_ }
    foreach ($image in $images) { Copy-Item -LiteralPath $fixture -Destination $image }
    $before = foreach ($image in $images) { (Get-Item -LiteralPath $image).LastWriteTimeUtc; (Get-FileHash -LiteralPath $image).Hash }
    Assert-Probe $false
    $after = foreach ($image in $images) { (Get-Item -LiteralPath $image).LastWriteTimeUtc; (Get-FileHash -LiteralPath $image).Hash }
    if (Compare-Object $before $after -SyncWindow 0) { throw 'Fast probe changed installation files.' }
    foreach ($image in $images) {
        $process = Start-Process -FilePath $image -WindowStyle Hidden -PassThru
        $children += $process
        Assert-Probe $true
        if ($process.HasExited) { throw 'Probe terminated a running image.' }
        $process.Kill()
        $process.WaitForExit()
    }
    $locked = [IO.File]::Open($images[0], 'Open', 'Read', 'Read')
    try { Assert-Probe $true } finally { $locked.Dispose() }
    Assert-Probe $false
    if ($children[0].HasExited) { throw 'Probe affected a process from another directory.' }
    Write-Output 'NSIS fast probe skipped idle images and deferred every mapped image or ambiguous lock.'
} finally {
    foreach ($child in $children) {
        if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }
        $child.Dispose()
    }
    if (Test-Path -LiteralPath $root) {
        $resolved = (Resolve-Path -LiteralPath $root).Path
        if ([IO.Path]::GetDirectoryName($resolved) -ine [IO.Path]::GetTempPath().TrimEnd('\') -or
            [IO.Path]::GetFileName($resolved) -notmatch '^multi-awe-probe-[0-9a-f-]{36}$') {
            throw "Unexpected probe test directory: $resolved"
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

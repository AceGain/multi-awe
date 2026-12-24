param([string] $SevenZip = '7z.exe')
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'installer-package.ps1') -SevenZip $SevenZip
& (Join-Path $PSScriptRoot 'installer-flow.ps1')
# The production hooks and Add-Type process fixtures use Windows PowerShell.
foreach ($test in 'installer-files', 'installer-fast-probe', 'installer-shutdown') {
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "$test.ps1")
    if ($LASTEXITCODE) { throw "$test failed with exit code $LASTEXITCODE" }
}

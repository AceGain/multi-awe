param([string] $SevenZip = '7z.exe')
$ErrorActionPreference = 'Stop'
# Use the runner's private workspace so NSIS, CIM and Windows PowerShell
# agree on paths even when the profile's TEMP contains an 8.3 alias.
if ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_TEMP) {
    $env:TEMP = $env:TMP = (Get-Item -LiteralPath $env:RUNNER_TEMP).FullName
}
& (Join-Path $PSScriptRoot 'installer-package.ps1') -SevenZip $SevenZip
& (Join-Path $PSScriptRoot 'installer-flow.ps1')
# The production hooks and Add-Type process fixtures use Windows PowerShell.
foreach ($test in 'installer-files', 'installer-fast-probe', 'installer-shutdown') {
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "$test.ps1")
    if ($LASTEXITCODE) { throw "$test failed with exit code $LASTEXITCODE" }
}

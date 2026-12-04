[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string] $Version,
    [Parameter(Mandatory)][string] $OutputDirectory,
    [Parameter(Mandatory)][uri] $DownloadUrl,
    [string] $NotesFile,
    [string] $Config
)

$ErrorActionPreference = 'Stop'
if (!$Config) { $Config = Join-Path $PSScriptRoot '../src-tauri/tauri.conf.json' }
$output = (Resolve-Path -LiteralPath $OutputDirectory).Path
$installer = Join-Path $output "$Version/MultiAWE_${Version}_x64-setup.exe"
$signature = [IO.File]::ReadAllText("$installer.sig").Trim()
if (!$signature) { throw 'The installer signature is empty.' }
# In Windows PowerShell 5.1 ConvertTo-Json also serializes Get-Content's
# provider metadata, including local paths. Only publish the actual text.
$notes = if ($NotesFile) { [IO.File]::ReadAllText((Resolve-Path -LiteralPath $NotesFile).Path) } else { '' }
$manifest = @{
    version = $Version
    pub_date = [DateTime]::UtcNow.ToString('o')
    notes = $notes
    platforms = @{
        'windows-x86_64' = @{
            url = $DownloadUrl.AbsoluteUri
            signature = $signature
        }
    }
}
$path = Join-Path $output 'latest.json'
[IO.File]::WriteAllText($path, (ConvertTo-Json -InputObject $manifest -Depth 6))
$previousDir = $env:MULTIAWE_RELEASE_DIR
$previousConfig = $env:MULTIAWE_RELEASE_CONFIG
$env:MULTIAWE_RELEASE_CONFIG = (Resolve-Path -LiteralPath $Config).Path
$env:MULTIAWE_RELEASE_DIR = $output
Push-Location -LiteralPath (Join-Path $PSScriptRoot '../../..')
try {
    & cargo test --locked --release --target x86_64-pc-windows-msvc -p multi-awe --test updater verify_release -- --ignored --exact
    if ($LASTEXITCODE -ne 0) { throw 'The desktop updater rejected the release.' }
    Write-Output "Update manifest: $path"
} finally {
    Pop-Location
    $env:MULTIAWE_RELEASE_DIR = $previousDir
    $env:MULTIAWE_RELEASE_CONFIG = $previousConfig
}

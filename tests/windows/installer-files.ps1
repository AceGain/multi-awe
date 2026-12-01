$ErrorActionPreference = 'Stop'
$script = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../apps/desktop/src-tauri/scripts/install-files.ps1')).Path
$id = "multiawe-files-" + [guid]::NewGuid()
$testRoot = Join-Path ([IO.Path]::GetTempPath()) $id
$install = Join-Path $testRoot 'App Folder'
$work = Join-Path $install '.multiawe-install'
$product = "MultiAWE $id"
$registry = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product"

function Run-Installer([string] $action, [int] $expected = 0) {
    $ErrorActionPreference = 'Continue'
    $lines = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Action $action -InstallDir $install -Product $product -Publisher $id -BundleId $id 2>&1
    if ($LASTEXITCODE -ne $expected) { throw "$action returned $LASTEXITCODE (expected $expected): $lines" }
}

function Put([string] $path, [string] $data) {
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
    [IO.File]::WriteAllText($path, $data)
}

function Assert-Content([string] $path, [string] $expected) {
    if ([IO.File]::ReadAllText($path) -ne $expected) { throw "Unexpected contents: $path" }
}

function Stage-Version([string] $version, [switch] $extraFile) {
    Run-Installer Prepare
    $payload = Join-Path $work 'payload'
    Put (Join-Path $payload 'multi-awe.exe') $version
    Put (Join-Path $payload 'uninstall.exe') $version
    Put (Join-Path $payload 'assistant-runtime/node.exe') $version
    Put (Join-Path $payload 'assistant-runtime/server/dist/index.mjs') $version
    if ($extraFile) { Put (Join-Path $payload 'assistant-runtime/server/obsolete.mjs') $version }
}

try {
    $main = Join-Path $install 'multi-awe.exe'
    $profile = Join-Path $install 'Profiles/A/desktop-data/session'
    $extra = Join-Path $install 'assistant-runtime/server/obsolete.mjs'
    Put $profile 'profile sentinel'
    Put $main 'legacy'
    $null = New-Item -Path $registry
    Set-ItemProperty -LiteralPath $registry -Name DisplayVersion -Value '1.7.11'

    Stage-Version '1.8.0' -extraFile
    Run-Installer Apply
    Assert-Content $main '1.8.0'
    Set-ItemProperty -LiteralPath $registry -Name DisplayVersion -Value '1.8.0'
    # Leave the journal in place to simulate interruption before publishing.
    Run-Installer Recover
    Assert-Content $main 'legacy'
    Assert-Content $profile 'profile sentinel'
    if (Test-Path -LiteralPath $extra) { throw 'Rollback left a new program file.' }
    if ((Get-ItemPropertyValue -LiteralPath $registry -Name DisplayVersion) -ne '1.7.11') {
        throw 'Rollback did not restore the installed version.'
    }

    Stage-Version '1.8.0' -extraFile
    Run-Installer Apply
    Run-Installer Complete
    Stage-Version '1.8.1'
    Run-Installer Apply
    Run-Installer Complete
    Run-Installer Recover
    Assert-Content $main '1.8.1'
    Assert-Content $profile 'profile sentinel'
    if (Test-Path -LiteralPath $extra) { throw 'The previous inventory file was not retired.' }

    Stage-Version '1.8.2'
    $outside = Join-Path $testRoot 'outside'
    Put (Join-Path $outside 'keep.txt') 'outside sentinel'
    $junction = Join-Path $install 'assistant-runtime/linked'
    $null = New-Item -ItemType Junction -Path $junction -Target $outside
    try {
        Put (Join-Path $work 'payload/assistant-runtime/linked/keep.txt') 'replacement'
        Run-Installer Apply 1
        Assert-Content $main '1.8.1'
        Assert-Content (Join-Path $outside 'keep.txt') 'outside sentinel'
    } finally { [IO.Directory]::Delete($junction) }
    Run-Installer Recover
    Write-Output 'File inventory, interrupted replacement, registry rollback and profile isolation passed.'
} finally {
    if (Test-Path -LiteralPath $registry) { Remove-Item -LiteralPath $registry }
    if (Test-Path -LiteralPath $testRoot) {
        $resolved = (Resolve-Path -LiteralPath $testRoot).Path
        if ([IO.Path]::GetDirectoryName($resolved) -ne [IO.Path]::GetTempPath().TrimEnd('\') -or
                [IO.Path]::GetFileName($resolved) -notmatch '^multiawe-files-[0-9a-f-]{36}$') {
            throw "Refusing to clean an unexpected test directory: $resolved"
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

$ErrorActionPreference = 'Stop'
$sourceScript = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../apps/desktop/src-tauri/scripts/install-files.ps1')).Path
$id = "multiawe-files-" + [guid]::NewGuid()
$testRoot = Join-Path ([IO.Path]::GetTempPath()) $id
$install = Join-Path $testRoot 'App Folder'
$work = Join-Path $install '.multiawe-install'
$product = "MultiAWE $id"
$registry = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product"

function Run-Installer([string] $action, [int] $expected = 0) {
    $ErrorActionPreference = 'Continue'
    $lines = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installerScript -Action $action -InstallDir $install -Product $product -Publisher $id -BundleId $id 2>&1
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
    $script:plugins = Join-Path $testRoot ([guid]::NewGuid().ToString())
    $script:installerScript = Join-Path $plugins 'install-files.ps1'
    $null = [IO.Directory]::CreateDirectory($plugins)
    Copy-Item -LiteralPath $sourceScript -Destination $installerScript
    Copy-Item -LiteralPath (Join-Path (Split-Path $sourceScript) 'installer-identity.ps1') -Destination $plugins
    $payload = Join-Path $plugins 'payload'
    Put (Join-Path $payload 'multi-awe.exe') $version
    Put (Join-Path $payload 'uninstall.exe') $version
    Put (Join-Path $payload 'cli/mawe.exe') $version
    Put (Join-Path $payload 'skills/multiawe/SKILL.md') $version
    Put (Join-Path $payload 'licenses/figtree.txt') $version
    if ($extraFile) {
        Put (Join-Path $payload 'licenses/multiawe.txt') $version
    }
}

try {
    $main = Join-Path $install 'multi-awe.exe'
    $launcher = Join-Path $install 'multi-gpt.exe'
    $profile = Join-Path $install 'Profiles/A/desktop-data/session'
    $runtime = Join-Path $install 'assistant-runtime'
    $font = Join-Path $install 'licenses/figtree.txt'
    $oldFonts = @('licenses\geist.txt', 'licenses\inter.txt')
    $extra = Join-Path $install 'assistant-runtime/server/pnpm-lock.yaml'
    Put $profile 'profile sentinel'
    Put $main 'legacy'
    Stage-Version '1.8.0'
    Run-Installer Install 1
    Run-Installer Recover
    Assert-Content $main 'legacy'
    Assert-Content $profile 'profile sentinel'
    $null = New-Item -Path $registry
    Set-ItemProperty -LiteralPath $registry -Name DisplayVersion -Value '1.7.11'
    Set-ItemProperty -LiteralPath $registry -Name InstallLocation -Value $install

    # A missing or incomplete inventory can only be supplemented by identified
    # MultiAWE artifacts. The fixture is never executed.
    $image = Join-Path $testRoot 'old-manager.exe'
    Add-Type -TypeDefinition @'
using System.Reflection;
[assembly: AssemblyCompany("acegain")]
[assembly: AssemblyProduct("MultiAWE")]
class OldManager { static void Main() {} }
'@ -OutputAssembly $image -OutputType WindowsApplication
    $inventory = Join-Path $install '.multiawe-files.json'
    $sidecar = Join-Path $runtime 'assistant.exe'
    $unmanaged = Join-Path $runtime 'server/node_modules/notes.txt'
    $foreign = Join-Path $runtime 'node.exe'
    # Recovery must check the complete backup set before changing anything.
    Stage-Version '1.8.0'
    Run-Installer Install
    Put "$work\backup\multi-awe.exe" 'broken backup'
    Run-Installer Recover 1
    Assert-Content $main '1.8.0'
    Assert-Content $profile 'profile sentinel'
    Put "$work\backup\multi-awe.exe" 'legacy'
    $valid = [IO.File]::ReadAllText("$work\journal.json")
    $damaged = ConvertFrom-Json -InputObject $valid
    $damaged.files[-1].name = 'Profiles\A\desktop-data\session'
    Put "$work\journal.json" (ConvertTo-Json -InputObject $damaged -Depth 8)
    Run-Installer Recover 1
    Assert-Content $main '1.8.0'
    Assert-Content $profile 'profile sentinel'
    Put "$work\journal.json" $valid
    Put $font 'written after interruption'
    Run-Installer Recover 1
    Assert-Content $font 'written after interruption'
    Put $font '1.8.0'
    Set-ItemProperty -LiteralPath $registry -Name UserNote -Value 'keep this'
    Run-Installer Recover
    Assert-Content $main 'legacy'
    if ((Get-ItemPropertyValue -LiteralPath $registry -Name UserNote) -ne 'keep this') {
        throw 'Recovery removed an unrelated registry value.'
    }
    # Older installers wrote only name/existed. An interruption can also
    # leave an empty staging directory before the marker is created.
    $null = [IO.Directory]::CreateDirectory($work)
    Stage-Version '1.8.0'
    Run-Installer Install
    $record = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText("$work\journal.json"))
    $previousJournal = @{
        registry = $record.registry
        files = @($record.files | Select-Object name, existed)
    }
    Put "$work\journal.json" (ConvertTo-Json -InputObject $previousJournal -Depth 8)
    Run-Installer Recover
    Assert-Content $main 'legacy'
    Assert-Content $profile 'profile sentinel'
    Put $inventory '["assistant-runtime\\personal\\notes.txt"]'
    $note = Join-Path $runtime 'personal/notes.txt'
    Put $note 'not a program file'
    Stage-Version '1.8.0'
    Run-Installer Install 1
    Run-Installer Recover
    Assert-Content $note 'not a program file'
    Remove-Item -LiteralPath $inventory,$note
    # A complete owned dependency tree takes a single journaled rename.
    # Simulate both interruption and a failed recovery with a colliding tree.
    Copy-Item -LiteralPath $image -Destination $main -Force
    $tree = Join-Path $runtime 'server/node_modules'
    $tracked = @(foreach ($i in 1..512) {
        $relative = "assistant-runtime\server\node_modules\fixture\file-$i"
        Put (Join-Path $install $relative) "tracked-$i"
        $relative
    })
    Put $inventory (ConvertTo-Json -InputObject $tracked -Compress)
    Stage-Version '1.8.0'
    Run-Installer Install
    if (!(Test-Path -LiteralPath "$work\retired-modules\fixture\file-512") -or
            (Test-Path -LiteralPath $tree) -or (Get-Item "$work\journal.json").Length -gt 16384) {
        throw 'Bulk upgrade regressed to per-file backup.'
    }
    Put $unmanaged 'new user file'
    Run-Installer Recover 1
    Assert-Content $unmanaged 'new user file'
    Assert-Content "$work\retired-modules\fixture\file-1" 'tracked-1'
    Remove-Item -LiteralPath $unmanaged
    [IO.Directory]::Delete($tree)
    Run-Installer Recover
    foreach ($i in 1..512) { Assert-Content "$tree\fixture\file-$i" "tracked-$i" }
    Stage-Version '1.8.0'
    Run-Installer Install
    $late = "$work\retired-modules\late.txt"
    Put $late 'late addition'
    Run-Installer Complete
    Assert-Content $late 'late addition'
    Run-Installer Recover 1
    Assert-Content $late 'late addition'
    Remove-Item -LiteralPath $late
    Run-Installer Recover
    if (Test-Path -LiteralPath $work) { throw 'Cleanup did not resume after removing unknown file.' }
    Copy-Item -LiteralPath $image -Destination $main -Force
    foreach ($i in 1..512) { Put "$tree\fixture\file-$i" "tracked-$i" }
    Put $inventory (ConvertTo-Json -InputObject $tracked -Compress)
    Put $unmanaged 'foreign'
    Stage-Version '1.8.0'
    Run-Installer Install
    if (Test-Path -LiteralPath "$work\retired-modules") { throw 'Moved a mixed tree.' }
    Assert-Content $unmanaged 'foreign'
    Run-Installer Complete
    Assert-Content $unmanaged 'foreign'
    Assert-Content $profile 'profile sentinel'
    Remove-Item -LiteralPath $inventory
    $oldLicense = Join-Path $runtime 'licenses/tauri-installer.txt'
    $licenseText = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../../apps/desktop/src-tauri/nsis/TAURI-LICENSE-MIT'))
    # Reproduce the shipped bytes regardless of the runner's Git checkout settings.
    Put $oldLicense ($licenseText.Replace("`r`n", "`n").Replace("`n", "`r`n"))
    Put $foreign 'unrelated node executable'
    Put $unmanaged 'user notes'
    Put (Join-Path $install $oldFonts[0]) 'custom notice'
    Copy-Item -LiteralPath $image -Destination $main -Force
    Copy-Item -LiteralPath $image -Destination $launcher
    [IO.File]::AppendAllText($launcher, 'multi-awe.exe')
    Put $sidecar ('MZ' + ('x' * 65530) + 'MULTIAWE_ASSISTANT_READY MULTIAWE_ASSISTANT_TOKEN')
    foreach ($partial in @($false, $true)) {
        if ($partial) { Put $inventory '["multi-awe.exe"]' }
        Stage-Version '1.8.0'
        Run-Installer Install
        foreach ($file in @($launcher, $sidecar, $oldLicense)) {
            if (Test-Path -LiteralPath $file) { throw "Unlisted program file remains: $file" }
        }
        Assert-Content $foreign 'unrelated node executable'
        Assert-Content $unmanaged 'user notes'
        Assert-Content (Join-Path $install $oldFonts[0]) 'custom notice'
        Run-Installer Recover
        foreach ($file in @($launcher, $sidecar, $oldLicense)) {
            if (!(Test-Path -LiteralPath $file)) { throw "Unlisted program file was not restored: $file" }
        }
        if ((Test-Path -LiteralPath $inventory) -ne $partial) { throw 'Rollback changed inventory presence.' }
    }
    Put $launcher 'unrelated file named multi-gpt.exe'
    Stage-Version '1.8.0'
    Run-Installer Install
    Run-Installer Complete
    Assert-Content $launcher 'unrelated file named multi-gpt.exe'
    Assert-Content $unmanaged 'user notes'
    if ((Test-Path -LiteralPath $oldLicense) -or (Test-Path -LiteralPath $sidecar)) { throw 'Unlisted runtime survived commit.' }
    Remove-Item -LiteralPath $launcher, $unmanaged, $foreign, $inventory, (Join-Path $install $oldFonts[0])
    Put $main 'legacy'

    Stage-Version '1.8.0' -extraFile
    Run-Installer Install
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
    Run-Installer Install
    Run-Installer Complete
    if (Test-Path -LiteralPath $launcher) { throw 'New install included the retired launcher.' }
    Assert-Content $font '1.8.0'
    # Simulate the old inventory rather than permitting old payloads in a new installer.
    $files = (ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($inventory)))
    Remove-Item -LiteralPath $font
    $files = @($files | Where-Object { $_ -ne 'licenses\figtree.txt' }) + $oldFonts + 'multi-gpt.exe'
    foreach ($name in $oldFonts) { Put (Join-Path $install $name) 'old font license' }
    Put $launcher 'old launcher'
    foreach ($old in @('assistant.exe', 'node.exe', 'server\dist\index.mjs', 'server\pnpm-lock.yaml')) {
        $files += "assistant-runtime\$old"
        Put (Join-Path $install "assistant-runtime\$old") 'old'
    }
    Put $inventory (ConvertTo-Json -InputObject $files)
    Stage-Version '1.8.1'
    Run-Installer Install
    if (Test-Path -LiteralPath $launcher) { throw 'Upgrade left the retired launcher.' }
    Run-Installer Recover
    Assert-Content $launcher 'old launcher'
    if (Test-Path -LiteralPath $font) { throw 'Rollback left the new license.' }
    foreach ($name in $oldFonts) { Assert-Content (Join-Path $install $name) 'old font license' }
    Assert-Content $extra 'old'
    Stage-Version '1.8.1'
    Run-Installer Install
    Run-Installer Complete
    Run-Installer Recover
    Assert-Content $main '1.8.1'
    if ((Test-Path -LiteralPath $launcher) -or 'multi-gpt.exe' -in (Get-Content -LiteralPath $inventory -Raw | ConvertFrom-Json)) {
        throw 'The retired launcher remains in the installation or inventory.'
    }
    Assert-Content (Join-Path $install 'cli/mawe.exe') '1.8.1'
    Assert-Content (Join-Path $install 'skills/multiawe/SKILL.md') '1.8.1'
    Assert-Content $font '1.8.1'
    foreach ($name in $oldFonts) {
        if (Test-Path -LiteralPath (Join-Path $install $name)) { throw "Stale license: $name" }
    }
    if (Test-Path -LiteralPath $runtime) { throw 'Upgrade left empty runtime directories.' }
    Assert-Content $profile 'profile sentinel'
    if (Test-Path -LiteralPath $extra) { throw 'The previous inventory file was not retired.' }

    Stage-Version '1.8.2'
    Put (Join-Path $plugins 'payload/multi-gpt.exe') 'unexpected launcher'
    Run-Installer Install 1
    Run-Installer Recover
    Assert-Content $main '1.8.1'
    if (Test-Path -LiteralPath $launcher) { throw 'Installer accepted the retired launcher.' }

    Stage-Version '1.8.2'
    Remove-Item -LiteralPath (Join-Path $plugins 'payload/licenses/figtree.txt')
    Run-Installer Install 1
    Run-Installer Recover
    Assert-Content $font '1.8.1'

    # Deny replacement after the journal is durable, while permitting backup.
    # Recovery must succeed even while the original is still locked.
    Stage-Version '1.8.2'
    $lock = [IO.File]::Open($font, 'Open', 'Read', 'Read')
    try {
        Run-Installer Install 1
        if (!(Test-Path -LiteralPath "$work\journal.json")) { throw 'Did not reach replacement.' }
        Run-Installer Recover
        Assert-Content $main '1.8.1'
        Assert-Content $profile 'profile sentinel'
        Assert-Content $font '1.8.1'
    } finally { $lock.Dispose() }

    Stage-Version '1.8.1'
    Run-Installer Install
    $lock = [IO.File]::Open("$work\backup\multi-awe.exe", 'Open', 'Read', 'Read')
    try {
        Run-Installer Complete
        Assert-Content "$work\owner" $id
        if (!(Test-Path -LiteralPath "$work\complete")) { throw 'Lost commit marker on deferred cleanup.' }
    } finally { $lock.Dispose() }
    Run-Installer Recover
    if (Test-Path -LiteralPath $work) { throw 'Deferred cleanup did not resume.' }

    # A previous upgrade may already have removed all runtime inventory entries.
    $empty = Join-Path $runtime 'server/dist/empty'
    $emptyProfile = Join-Path $install 'Profiles/A/empty'
    $null = [IO.Directory]::CreateDirectory($emptyProfile)
    # Model the large collection of empty package directories left by Node.
    foreach ($index in 1..861) {
        $null = [IO.Directory]::CreateDirectory((Join-Path $runtime "package-$index/dist"))
    }
    Stage-Version '1.8.2'
    Run-Installer Install
    if (!(Test-Path -LiteralPath $runtime)) { throw 'Cleanup ran before commit.' }
    Run-Installer Complete
    if (Test-Path -LiteralPath $runtime) { throw 'Unlisted empty runtime tree was not removed.' }
    if (!(Test-Path -LiteralPath $emptyProfile)) { throw 'Cleanup removed an empty profile directory.' }

    Stage-Version '1.8.2'
    $outside = Join-Path $testRoot 'outside'
    Put (Join-Path $outside 'keep.txt') 'outside sentinel'
    $externalEmpty = Join-Path $outside 'empty'
    $null = [IO.Directory]::CreateDirectory($externalEmpty)
    $local = Join-Path $runtime 'server/keep.txt'
    Put $local 'local sentinel'
    $null = [IO.Directory]::CreateDirectory($empty)
    $junction = Join-Path $install 'assistant-runtime/linked'
    $null = New-Item -ItemType Junction -Path $junction -Target $outside
    try {
        Put (Join-Path $plugins 'payload/assistant-runtime/linked/keep.txt') 'replacement'
        Run-Installer Install 1
        Assert-Content $main '1.8.2'
        Run-Installer Recover
        # A recognized installation must not infer ownership through a link,
        # even when the file on the other side exactly matches a shipped file.
        Copy-Item -LiteralPath $image -Destination $main -Force
        $outsideLicense = Join-Path $outside 'tauri-installer.txt'
        Put $outsideLicense ($licenseText.Replace("`r`n", "`n").Replace("`n", "`r`n"))
        $licenseLink = Join-Path $runtime 'licenses'
        $null = New-Item -ItemType Junction -Path $licenseLink -Target $outside
        Stage-Version '1.8.3'
        Run-Installer Install
        Run-Installer Complete
        Assert-Content $local 'local sentinel'
        Assert-Content $profile 'profile sentinel'
        Assert-Content (Join-Path $outside 'keep.txt') 'outside sentinel'
        if (!(Test-Path -LiteralPath $outsideLicense)) { throw 'Inferred a file through a junction.' }
        if (!(Test-Path -LiteralPath $externalEmpty)) { throw 'Cleanup followed a directory junction.' }
        if (Test-Path -LiteralPath (Join-Path $runtime 'server/dist')) { throw 'Empty sibling was not removed.' }
    } finally {
        [IO.Directory]::Delete($junction)
        if ($licenseLink -and (Test-Path -LiteralPath $licenseLink)) { [IO.Directory]::Delete($licenseLink) }
    }
    Run-Installer Recover
    # A power loss after msiexec committed must not roll back the only
    # remaining installation. Emulate an absent, random MSI product here.
    Stage-Version '1.8.4'
    Run-Installer Install
    $record = Get-Content -LiteralPath "$work\journal.json" -Raw | ConvertFrom-Json
    $record | Add-Member -Force NoteProperty msiProduct ([guid]::NewGuid().ToString('B'))
    Put "$work\journal.json" (ConvertTo-Json -InputObject $record -Depth 8)
    Put $font 'unexpected file'
    Run-Installer Recover 1
    Assert-Content $font 'unexpected file'
    Put $font '1.8.4'
    Run-Installer Recover
    Assert-Content $main '1.8.4'
    Assert-Content $profile 'profile sentinel'
    if (Test-Path -LiteralPath $work) { throw 'Post-MSI recovery left a pending transaction.' }
    Write-Output 'File inventory, font licenses, empty runtime cleanup, rollback and data isolation passed.'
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

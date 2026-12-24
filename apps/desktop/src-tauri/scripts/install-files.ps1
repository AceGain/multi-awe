[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('Install', 'Complete', 'Recover', 'CheckUninstall')][string] $Action,
    [Parameter(Mandatory = $true)][string] $InstallDir,
    [Parameter(Mandatory = $true)][string] $Product,
    [Parameter(Mandatory = $true)][string] $Publisher,
    [Parameter(Mandatory = $true)][string] $BundleId,
    [string] $TimingFile,
    [string] $MsiProduct
)

$ErrorActionPreference = 'Stop'
$manifestName = '.multiawe-files.json'
$workName = '.multiawe-install'
$registryPaths = @("Software\$Publisher\$Product", "Software\Microsoft\Windows\CurrentVersion\Uninstall\$Product")
$checked = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$timer = [Diagnostics.Stopwatch]::StartNew()
$fileHash = [Security.Cryptography.SHA256]::Create()

function Measure-Phase([string] $phase) {
    if (!$TimingFile) { return }
    try {
        $ms = $timer.ElapsedMilliseconds
        [IO.File]::AppendAllText($TimingFile, "detail $phase $ms" + [Environment]::NewLine)
    } catch { } # Diagnostics must not interrupt a transaction.
    $timer.Restart()
}

function Get-Attributes([string] $path) {
    try { [IO.File]::GetAttributes($path) }
    catch [IO.FileNotFoundException] {}
    catch [IO.DirectoryNotFoundException] {}
}

function Assert-Directory([string] $path) {
    if ($checked.Contains($path)) { return }
    $parent = [IO.Path]::GetDirectoryName($path)
    if ($parent) { Assert-Directory $parent }
    $attributes = Get-Attributes $path
    if ($null -ne $attributes -and ($attributes -band [IO.FileAttributes]::ReparsePoint -or
            !($attributes -band [IO.FileAttributes]::Directory))) {
        throw "Expected an ordinary directory: $path"
    }
    $null = $checked.Add($path)
}

function Assert-PlainFile([string] $path) {
    $attributes = Get-Attributes $path
    if ($null -ne $attributes -and $attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected an ordinary file: $path"
    }
}

function Get-ManagedPath([string] $base, [string] $name) {
    # Old inventories and rollback journals also include retired binaries and licenses.
    if ($name -notmatch '^(?:multi-awe\.exe|multi-gpt\.exe|uninstall\.exe|\.multiawe-files\.json|cli\\mawe\.exe|skills\\multiawe\\(?:SKILL\.md|references\\(?:commands|errors|workflows)\.md)|licenses\\(?:multiawe|tauri-installer|astryx|lobe-icons|figtree|geist|inter)\.txt|assistant-runtime\\.+)$' -or
            $name -match '[/:*?"<>|\x00-\x1f]|(?:^|\\)(?:\.{1,2}|[^\\]*[. ])(?:\\|$)|\\\\') {
        throw "Unexpected installer file: $name"
    }
    if ($name.StartsWith('assistant-runtime\', [StringComparison]::OrdinalIgnoreCase) -and
            $name -notmatch '^assistant-runtime\\(?:assistant\.exe|node\.exe|node-license\.txt|\.gitignore|licenses\\(?:astryx|geist|inter|lobe-icons|multiawe|tauri-installer)\.txt|server\\(?:dist\\index\.mjs|package\.json|pnpm-(?:lock|workspace)\.yaml|node_modules\\.+))$') {
        throw "Unexpected retired file: $name"
    }
    $path = [IO.Path]::GetFullPath([IO.Path]::Combine($base, $name))
    if (!$path.StartsWith("$base\", [StringComparison]::OrdinalIgnoreCase)) { throw "Relative path escaped $base" }
    Assert-Directory ([IO.Path]::GetDirectoryName($path))
    Assert-PlainFile $path
    $path
}

function Get-Files([string] $directory) {
    foreach ($path in [IO.Directory]::EnumerateFileSystemEntries($directory)) {
        $attributes = [IO.File]::GetAttributes($path)
        if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Installation contains a link: $path" }
        if ($attributes -band [IO.FileAttributes]::Directory) { Get-Files $path }
        else { $path }
    }
}

. (Join-Path $PSScriptRoot 'installer-identity.ps1')

# Pre-inventory installs and upgrades with a missing entry must not turn
# arbitrary user files into managed files. Identify the old shipped artifacts
# by their contents and feed only matches into the normal backup journal.
function Get-UnlistedRetiredFiles($known, [ref] $wholeTree) {
    if (!(Test-MultiAweImage (Get-ManagedPath $root 'multi-awe.exe'))) { return }
    $geist = '71609CBB5C78B5870D712EAB73A31D76622635C6ED034AB5CEE3B9ECBDA8685F'
    $inter = '3B0A5FCA3D17942CDE889069889DEDBBBD075E9B599968C82A95F4D944E9B345'
    # Windows x64 payloads from 1.10.0 and 2.0.0, plus the 2.2.0 licenses.
    $digests = @{
        'licenses\geist.txt' = $geist
        'licenses\inter.txt' = $inter
        'assistant-runtime\licenses\geist.txt' = $geist
        'assistant-runtime\licenses\inter.txt' = $inter
        'assistant-runtime\licenses\astryx.txt' = 'A6855BE541FC8F446ACD1BC4F2F8EFCE1ACE6DCE71DBA32FCD8DA553EE54B473'
        'assistant-runtime\licenses\lobe-icons.txt' = '498923BF779FA940D533F4741F41E407AF018369276DC5F0E3D9067A403EAEB4'
        'assistant-runtime\licenses\multiawe.txt' = '79E144CB52BD287D150035AA1F610C8C10357026EB9BEB15838299EDA4C4481F'
        'assistant-runtime\licenses\tauri-installer.txt' = '4F11AB0631FBB692369790E50616579407C117C6D4DF3DE99D399CF433A1AB31'
        'assistant-runtime\.gitignore' = '4BB38BE6D6D9EF0D2F9BCC339850FF48D821ECCFA739369402B354C9BA946EA2'
        'assistant-runtime\node-license.txt' = 'ED34DD8E3F0A78DBAF00D0444CE8E285B015B765379C2E17880455F70370F8E9'
        'assistant-runtime\node.exe' = $legacyNodeDigest
        'assistant-runtime\server\dist\index.mjs' = $legacyServerDigest
        'assistant-runtime\server\package.json' = @(
            '5896DF690010BE94FA7B4A0D1F7F5BD9D78E1E2E3DF5A329BC8285C42A7737BD'
            '5610CE73826D3B7FAEF2DFB0BE2C730C67FC6A39919AD81BEF2B2E00B143BF5F'
        )
        'assistant-runtime\server\pnpm-lock.yaml' = '265A187F6905B8F1BFB7F8E30C87C0767CD05A61112C874FC7F5B9233B19B804'
        'assistant-runtime\server\pnpm-workspace.yaml' = '5E731BA8BEECE0ED88418B93B82CB6F4155D604C9495B1293BE388F174F1B249'
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($name in (@($digests.Keys) + 'multi-gpt.exe' + 'assistant-runtime\assistant.exe')) {
            if ($known.Contains($name)) { continue }
            try {
                $path = Get-ManagedPath $root $name
                if (![IO.File]::Exists($path)) { continue }
                if ($digests.ContainsKey($name)) {
                    if ((Get-FileDigest $path $sha) -in $digests[$name]) { $name }
                    continue
                }
                # The launcher was rebuilt per release. Check its PE metadata
                # and the embedded target instead of relying on its filename.
                $size = ([IO.FileInfo] $path).Length
                if ($name -eq 'multi-gpt.exe') {
                    if ($size -le 2MB -and (Test-MultiAweImage $path) -and
                            [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($path)).Contains('multi-awe.exe')) { $name }
                } elseif ($size -le 256MB -and (Test-AssistantImage $path)) {
                    $name
                }
            } catch { continue } # An unreadable or linked candidate is never inferred.
        }

        # Verify the entire dependency tree, including filenames. Any extra,
        # changed or linked file prevents adoption of an unknown tree.
        try {
            Assert-Directory $modules
            if (![IO.Directory]::Exists($modules)) { return }
            [string[]] $paths = @(Get-Files $modules)
            $missing = @($paths | Where-Object { !$known.Contains($_.Substring($root.Length + 1)) })
            if (!$missing.Count) {
                # Only move a nonempty tree when every file belongs to the old
                # inventory. Get-Files rejects junctions and symbolic links.
                if ($paths.Count) { $wholeTree.Value = $paths }
                return
            }
            [Array]::Sort($paths, [StringComparer]::Ordinal)
            $rows = New-Object Text.StringBuilder
            foreach ($path in $paths) {
                $relative = $path.Substring($modules.Length + 1)
                $null = $rows.Append($relative).Append([char]9).Append((Get-FileDigest $path $sha)).Append([char]10)
            }
            $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($rows.ToString()))).Replace('-', '')
            if ($digest -in @('34F49339F4145ABC151802317E964C44EADCF61621F647A8914DDA2F214D450B',
                              '4A6005A86E60A57EECB6F3675ADA684926222605CC3A8EF25C201F562E87E748')) {
                $wholeTree.Value = $paths
            }
        } catch { return }
    } finally { $sha.Dispose() }
}

function Copy-File([string] $source, [string] $target) {
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
    [IO.File]::Copy($source, $target)
}

function Remove-File([string] $path) {
    $attributes = Get-Attributes $path
    if ($null -eq $attributes) { return }
    if ($attributes -band [IO.FileAttributes]::ReadOnly) {
        [IO.File]::SetAttributes($path, $attributes -band (-bnot [IO.FileAttributes]::ReadOnly))
    }
    [IO.File]::Delete($path)
}

function Remove-EmptyRuntimeDirectories([string] $path) {
    try {
        $attributes = Get-Attributes $path
        if ($null -eq $attributes -or $attributes -band [IO.FileAttributes]::ReparsePoint -or
                !($attributes -band [IO.FileAttributes]::Directory)) { return }
        foreach ($child in [IO.Directory]::GetDirectories($path)) {
            Remove-EmptyRuntimeDirectories $child
        }
        # Never delete files, even if a directory changes during cleanup.
        if (![IO.Directory]::GetFileSystemEntries($path).Length) {
            [IO.Directory]::Delete($path, $false)
        }
    } catch [IO.IOException], [UnauthorizedAccessException] {
        # A later upgrade can retry locked or inaccessible directories.
        Write-Output $_.Exception.Message
    }
}

function Test-RegisteredLocation {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($registryPaths[1])
    if (!$key) { return $false }
    try {
        $location = [string]$key.GetValue('InstallLocation', '')
        return $root.Equals($location.Trim('"').TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
    } finally { $key.Dispose() }
}

function Get-RegistryFields([string] $path) {
    if ($path -eq $registryPaths[0]) { return '' }
    return 'MainBinaryName','DisplayName','DisplayIcon','DisplayVersion','Publisher','InstallLocation',
        'UninstallString','NoModify','NoRepair','EstimatedSize','URLInfoAbout','URLUpdateInfo'
}

function Read-Registry([string] $path) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)
    if (!$key) { return @{ exists = $false; values = @() } }
    try {
        $fields = @(Get-RegistryFields $path)
        $values = foreach ($name in $key.GetValueNames()) {
            if ($name -notin $fields) { continue }
            @{
                name = $name
                kind = $key.GetValueKind($name).ToString()
                data = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            }
        }
        @{ exists = $true; values = @($values) }
    } finally { $key.Dispose() }
}

function Restore-Registry([string] $path, $record) {
    $hive = [Microsoft.Win32.Registry]::CurrentUser
    $key = if ($record.exists) { $hive.CreateSubKey($path) } else { $hive.OpenSubKey($path, $true) }
    if (!$key) { return }
    $fields = @(Get-RegistryFields $path)
    try {
        # Older journals also captured unrelated preferences. Leave them alone.
        foreach ($value in $record.values) {
            if ($value.name -notin $fields) { continue }
            $data = switch ($value.kind) {
                'Binary' { ,([byte[]] $value.data) }
                'MultiString' { ,([string[]] $value.data) }
                'DWord' { [int] $value.data }
                'QWord' { [long] $value.data }
                default { [string] $value.data }
            }
            $key.SetValue([string] $value.name, $data, [Microsoft.Win32.RegistryValueKind] $value.kind)
        }
        foreach ($name in $fields) {
            if ($name -notin @($record.values.name)) { $key.DeleteValue($name, $false) }
        }
        $remove = !$record.exists -and !$key.ValueCount -and !$key.SubKeyCount
    } finally { $key.Dispose() }
    if ($remove) { $hive.DeleteSubKey($path, $false) }
}

function Write-Record([string] $path, $data) {
    $text = ConvertTo-Json -InputObject $data -Depth 8 -Compress
    $stream = [IO.File]::Open("$path.tmp", 'CreateNew', 'Write', 'None')
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($text)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
    [IO.File]::Move("$path.tmp", $path)
}

function Get-Record([string] $path) {
    ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path))
}

function Clear-Work {
    # The marker, canonical path and link check confine recursive cleanup to
    # this installer's staging directory. Instance folders are peers of it.
    if (!$work.Equals([IO.Path]::Combine($root, $workName), [StringComparison]::OrdinalIgnoreCase) -or
            [IO.File]::ReadAllText($owner) -ne $BundleId) {
        throw 'Installation staging is not owned by MultiAWE.'
    }
    # Keep the owner and commit marker until all potentially locked backups
    # are gone. A partial recursive deletion must remain retryable.
    $directories = @('payload', 'backup', 'retired-modules')
    foreach ($item in [IO.Directory]::GetFileSystemEntries($work)) {
        $leaf = [IO.Path]::GetFileName($item)
        if ($leaf -notin ($directories + @('owner','complete','journal.json.tmp','restore.tmp','modules.json','modules.json.tmp')) -or
                [IO.Directory]::Exists($item) -ne ($leaf -in $directories)) {
            throw 'Unexpected item in the staging directory.'
        }
    }
    if ([IO.Directory]::Exists($savedModules) -and ![IO.File]::Exists($complete)) {
        throw 'Cannot discard a dependency tree without a commit record.'
    }
    $files = @(Get-Files $work)
    if ([IO.Directory]::Exists($savedModules)) {
        $receipt = Get-Record $complete
        if (!$receipt.movedModules -or !$receipt.moduleIndexHash -or
                (Get-FileDigest $moduleIndex $fileHash) -ne $receipt.moduleIndexHash) {
            throw 'Cannot verify the retired dependency inventory.'
        }
        $allowed = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
        foreach ($name in (Get-Record $moduleIndex)) { $null = $allowed.Add($name) }
    }
    # Validate the entire snapshot before cleanup. Never use a recursive
    # delete: files created after this scan are not transaction artifacts.
    $remove = foreach ($file in $files) {
        $parts = $file.Substring($work.Length + 1) -split '\\', 2
        if ($parts.Length -eq 1) { continue }
        if ($parts[0] -eq 'retired-modules') {
            if (!$allowed.Contains($parts[1])) { throw 'Unrecognized file in retired dependencies.' }
        } elseif ($parts[0] -ne 'payload' -or $parts[1] -ne "$manifestName.tmp") {
            $null = Get-ManagedPath ([IO.Path]::Combine($work, $parts[0])) $parts[1]
        }
        $file
    }
    foreach ($file in $remove) { Remove-File $file }
    foreach ($name in $directories) {
        $dir = [IO.Path]::Combine($work, $name)
        Remove-EmptyRuntimeDirectories $dir
        if ([IO.Directory]::Exists($dir)) { throw 'Staging cleanup is incomplete.' }
    }
    [IO.File]::Delete("$moduleIndex.tmp")
    [IO.File]::Delete($moduleIndex)
    [IO.File]::Delete("$journal.tmp")
    [IO.File]::Delete($restoreTemp)
    [IO.File]::Delete($complete)
    [IO.File]::Delete($owner)
    [IO.Directory]::Delete($work, $false)
}

function Get-RollbackPlan($record) {
    if ($record.registry.Count -ne $registryPaths.Count -or $record.files -isnot [array] -or
            ($null -ne $record.format -and $record.format -ne 2)) { throw 'Invalid installation journal.' }
    if ($record.format -eq 2 -and $record.movedModules -isnot [bool]) { throw 'Invalid directory move record.' }
    foreach ($snapshot in $record.registry) {
        if ($snapshot.exists -isnot [bool] -or $snapshot.values -isnot [array]) { throw 'Invalid registry snapshot.' }
        foreach ($value in $snapshot.values) {
            if ($value.name -isnot [string] -or $value.kind -notin @('String','ExpandString','Binary','DWord','QWord','MultiString')) {
                throw 'Invalid registry value.'
            }
        }
    }
    $seen = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $record.files) {
        if ($entry.name -isnot [string] -or $entry.existed -isnot [bool] -or !$seen.Add($entry.name)) {
            throw 'Invalid file entry in rollback journal.'
        }
        if ($record.format -eq 2) {
            if ($entry.existed -ne ($entry.oldHash -match '^[0-9A-F]{64}$') -or
                    ($null -ne $entry.newHash -and $entry.newHash -notmatch '^[0-9A-F]{64}$')) {
                throw 'Invalid file digest in rollback journal.'
            }
        } elseif ($entry.PSObject.Properties['oldHash'] -or $entry.PSObject.Properties['newHash']) {
            throw 'Missing journal format.'
        }
        $target = Get-ManagedPath $root $entry.name
        $saved = $null
        if ($entry.existed) {
            $saved = Get-ManagedPath $backup $entry.name
            if (![IO.File]::Exists($saved)) { throw "Missing backup: $($entry.name)" }
            $savedHash = Get-FileDigest $saved $fileHash
            if ($record.format -eq 2 -and $savedHash -ne $entry.oldHash) {
                throw "Backup changed: $($entry.name)"
            }
        }
        if ([IO.File]::Exists($target)) {
            $hash = Get-FileDigest $target $fileHash
            if ($entry.existed -and $hash -eq $savedHash) { continue }
            # A crash can precede replacement, or follow a partial rollback.
            # Only undo bytes that this transaction actually installed.
            if ($record.format -eq 2 -and $hash -ne $entry.newHash) {
                throw "File changed after staging: $($entry.name). Preserving both copies."
            }
        } elseif (!$entry.existed) { continue }
        @{ target = $target; saved = $saved }
    }
    foreach ($required in 'multi-awe.exe','uninstall.exe',$manifestName) {
        if (!$seen.Contains($required)) { throw 'Incomplete installation journal.' }
    }
}

function Test-MsiRegistered([string] $code) {
    if ($code -notmatch '^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$') { throw 'Invalid MSI product code.' }
    $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("Software\Microsoft\Windows\CurrentVersion\Uninstall\$code")
    if (!$key) { return $false }
    try {
        if ($key.GetValue('WindowsInstaller') -ne 1 -or $key.GetValue('DisplayName') -ne $Product -or
                $key.GetValue('Publisher') -ne $Publisher) { throw 'Unexpected MSI registration.' }
        return $true
    } finally { $key.Dispose() }
}

function Restore-Installation {
    if ([IO.File]::Exists($journal)) {
        $record = Get-Record $journal
        # Materialize the entire plan before the first move or registry write.
        $plan = @(Get-RollbackPlan $record)
        # Windows Installer commits independently. After a successful removal
        # we must not undo the only installed copy on a crash before Complete.
        if ($record.msiProduct -and !(Test-MsiRegistered $record.msiProduct)) {
            if ($record.format -ne 2 -or !(Test-RegisteredLocation)) { throw 'Cannot confirm the migrated installation.' }
            foreach ($entry in $record.files) {
                if (!$entry.newHash) {
                    if ($entry.name -in @('multi-awe.exe','uninstall.exe',$manifestName)) { throw 'Incomplete migration journal.' }
                    continue
                }
                $target = Get-ManagedPath $root $entry.name
                if ((Get-FileDigest $target $fileHash) -ne $entry.newHash) { throw 'Migrated files changed. Preserving both copies.' }
            }
            [IO.File]::Move($journal, $complete)
            Measure-Phase migration-retained
            Clear-Work
            return
        }
        if ($record.movedModules) {
            Assert-Directory $savedModules
            Assert-Directory $modules
            if ([IO.Directory]::Exists($savedModules)) {
                if ([IO.Directory]::Exists($modules)) { throw 'Both old and new dependency directories exist. Preserving both.' }
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($modules))
                [IO.Directory]::Move($savedModules, $modules)
            } elseif (![IO.Directory]::Exists($modules)) { throw 'Missing dependency backup.' }
        } elseif ([IO.Directory]::Exists($savedModules)) { throw 'Unexpected dependency backup.' }
        foreach ($step in $plan) {
            if ($step.saved) {
                # Do not destroy the live copy if restoring runs out of space.
                Remove-File $restoreTemp
                Copy-File $step.saved $restoreTemp
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($step.target))
            }
            Remove-File $step.target
            if ($step.saved) { [IO.File]::Move($restoreTemp, $step.target) }
        }
        for ($index = 0; $index -lt $registryPaths.Count; $index++) {
            Restore-Registry $registryPaths[$index] $record.registry[$index]
        }
        [IO.File]::Move($journal, $complete)
    }

    Clear-Work
}

try {
    if ($InstallDir -notmatch '^[a-zA-Z]:\\') { throw 'Choose an absolute directory on a local drive.' }
    $root = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
    if ($root.Length -le 3) { throw 'Choose a subdirectory for MultiAWE.' }
    Assert-Directory $root
    $work = [IO.Path]::Combine($root, $workName)
    Assert-Directory $work
    $owner = [IO.Path]::Combine($work, 'owner')
    $payload = [IO.Path]::Combine($work, 'payload')
    $backup = [IO.Path]::Combine($work, 'backup')
    $modulePrefix = 'assistant-runtime\server\node_modules\'
    $modules = [IO.Path]::Combine($root, $modulePrefix.TrimEnd('\'))
    $savedModules = [IO.Path]::Combine($work, 'retired-modules')
    $moduleIndex = [IO.Path]::Combine($work, 'modules.json')
    $journal = [IO.Path]::Combine($work, 'journal.json')
    $complete = [IO.Path]::Combine($work, 'complete')
    $restoreTemp = [IO.Path]::Combine($work, 'restore.tmp')
    # Interruption between creating/removing the owner and the directory can
    # leave an empty shell. Never adopt a nonempty directory without a marker.
    if ([IO.Directory]::Exists($work) -and ![IO.Directory]::GetFileSystemEntries($work).Length) {
        [IO.Directory]::Delete($work, $false)
    }
    if ([IO.Directory]::Exists($work)) {
        foreach ($controlFile in $journal,$complete,$restoreTemp,"$journal.tmp",$moduleIndex,"$moduleIndex.tmp") {
            Assert-PlainFile $controlFile
        }
        if ([IO.File]::Exists($journal) -and [IO.File]::Exists($complete)) { throw 'Conflicting commit records.' }
        if ((Get-Attributes $owner) -band [IO.FileAttributes]::ReparsePoint -or
                ![IO.File]::Exists($owner) -or [IO.File]::ReadAllText($owner) -ne $BundleId) {
            throw "Unexpected staging directory: $work"
        }
        if ($Action -in @('Install', 'Recover')) {
            $pending = [IO.File]::Exists($journal)
            Restore-Installation
            $checked.Clear()
            Assert-Directory $root
            if ($Action -eq 'Recover' -and $pending -and (Test-RegisteredLocation) -and
                    (Test-MultiAweImage (Get-ManagedPath $root 'multi-awe.exe'))) {
                [Console]::Write('restored')
            }
        }
    } elseif ($Action -eq 'Recover') {
        exit 0
    } elseif ($Action -notin @('Install','CheckUninstall')) {
        throw 'The installation has not been staged.'
    }

    if ($Action -eq 'CheckUninstall') {
        if (!(Test-RegisteredLocation)) { throw 'Uninstaller is outside the registered installation.' }
        if ([IO.File]::Exists($journal)) { throw 'An installation is incomplete. Run setup again to recover before uninstalling.' }
        foreach ($dir in 'cli','licenses','skills\multiawe\references') {
            Assert-Directory ([IO.Path]::Combine($root, $dir))
        }
        exit 0
    }
    if ($Action -eq 'Install') {
        if ($MsiProduct -and !(Test-MsiRegistered $MsiProduct)) { throw 'Previous MSI registration was lost before staging.' }
        $null = [IO.Directory]::CreateDirectory($work)
        $checked.Clear()
        Assert-Directory $work
        $marker = [IO.File]::Open($owner, 'CreateNew', 'Write', 'None')
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes($BundleId)
            $marker.Write($bytes, 0, $bytes.Length)
            $marker.Flush($true)
        } finally { $marker.Dispose() }
        Assert-Directory $payload
        $null = [IO.Directory]::CreateDirectory($payload)
        # NSIS extracts to its private directory. Stage on the destination
        # volume even when TEMP and the installation are on different drives.
        $source = [IO.Path]::Combine($PSScriptRoot, 'payload')
        Assert-Directory $source
        $names = @(foreach ($path in Get-Files $source) {
            $name = $path.Substring($source.Length + 1)
            Copy-File $path (Get-ManagedPath $payload $name)
            $name
        })
        Measure-Phase stage
        if ('multi-awe.exe' -notin $names -or 'uninstall.exe' -notin $names -or
                'cli\mawe.exe' -notin $names -or 'skills\multiawe\SKILL.md' -notin $names -or
                'licenses\figtree.txt' -notin $names) {
            throw 'The staged installer is incomplete.'
        }
        if ('multi-gpt.exe' -in $names -or 'licenses\geist.txt' -in $names -or 'licenses\inter.txt' -in $names -or
                @($names | Where-Object { $_ -like 'assistant-runtime\*' }).Count -gt 0) {
            throw 'The staged installer contains retired files.'
        }
        $current = Get-ManagedPath $root $manifestName
        if (!(Test-RegisteredLocation) -and !(Test-MultiAweImage (Get-ManagedPath $root 'multi-awe.exe'))) {
            foreach ($name in ($names + $manifestName)) {
                if ([IO.File]::Exists((Get-ManagedPath $root $name))) {
                    throw "Unrelated installation file already exists: $name. Choose a different directory."
                }
            }
        }
        $previous = if ([IO.File]::Exists($current)) { Get-Record $current }
        Write-Record ([IO.Path]::Combine($payload, $manifestName)) $names
        $next = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
        foreach ($name in ($names + $manifestName)) { $null = $next.Add($name) }
        $known = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
        foreach ($name in $previous) { $null = $known.Add($name) }
        $modulePaths = @()
        $inferred = @(Get-UnlistedRetiredFiles $known ([ref] $modulePaths))
        $moveModules = $modulePaths.Count -gt 0
        $indexHash = if ($moveModules) {
            $relativeNames = @(foreach ($path in $modulePaths) { $path.Substring($modules.Length + 1) })
            Write-Record $moduleIndex $relativeNames
            Get-FileDigest $moduleIndex $fileHash
        }
        $retired = @(foreach ($name in $known) {
            if ($moveModules -and $name.StartsWith($modulePrefix, [StringComparison]::OrdinalIgnoreCase)) { continue }
            if (!$next.Contains($name)) { $name }
        })
        $all = @($next) + $retired + $inferred
        Measure-Phase inventory
        $entries = foreach ($name in $all) {
            $target = Get-ManagedPath $root $name
            $exists = [IO.File]::Exists($target)
            # Windows PowerShell serializes an empty pipeline as {} in a
            # hashtable. Use explicit nulls for newly created/retired files.
            $oldHash = $null
            $newHash = $null
            if ($exists) {
                $saved = Get-ManagedPath $backup $name
                Copy-File $target $saved
                $oldHash = Get-FileDigest $saved $fileHash
            }
            if ($next.Contains($name)) { $newHash = Get-FileDigest (Get-ManagedPath $payload $name) $fileHash }
            @{ name = $name; existed = $exists; oldHash = $oldHash; newHash = $newHash }
        }
        Measure-Phase backup
        Write-Record $journal @{
            format = 2
            msiProduct = $MsiProduct
            files = @($entries)
            movedModules = $moveModules
            moduleIndexHash = $indexHash
            registry = @($registryPaths | ForEach-Object { Read-Registry $_ })
        }
        Measure-Phase journal
        if ($moveModules) {
            [IO.Directory]::Move($modules, $savedModules)
            Measure-Phase move-modules
        }
        $checked.Clear()
        foreach ($entry in $entries) {
            $name = $entry.name
            $target = Get-ManagedPath $root $name
            if ($entry.existed) {
                if ((Get-FileDigest $target $fileHash) -ne $entry.oldHash) { throw "File changed during backup: $name" }
                Remove-File $target
            }
            if ($next.Contains($name)) {
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
                [IO.File]::Move((Get-ManagedPath $payload $name), $target)
            }
        }
        Measure-Phase replace
    } elseif ($Action -eq 'Complete') {
        if (![IO.File]::Exists($journal)) { throw 'The staged files were not applied.' }
        [IO.File]::Move($journal, $complete)
        Measure-Phase commit
        # A completed install is usable even if antivirus temporarily locks
        # a backup. The next installer run cleans the committed staging.
        try {
            Remove-EmptyRuntimeDirectories ([IO.Path]::Combine($root, 'assistant-runtime'))
            Measure-Phase empty-directories
            Clear-Work
            Measure-Phase cleanup
        } catch {
            Measure-Phase cleanup-deferred
            Write-Output $_.Exception.Message
        }
    }
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally { $fileHash.Dispose() }

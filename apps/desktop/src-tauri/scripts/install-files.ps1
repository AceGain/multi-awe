[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('Prepare', 'Apply', 'Complete', 'Recover')][string] $Action,
    [Parameter(Mandatory = $true)][string] $InstallDir,
    [Parameter(Mandatory = $true)][string] $Product,
    [Parameter(Mandatory = $true)][string] $Publisher,
    [Parameter(Mandatory = $true)][string] $BundleId
)

$ErrorActionPreference = 'Stop'
$manifestName = '.multiawe-files.json'
$workName = '.multiawe-install'
$registryPaths = @("Software\$Publisher\$Product", "Software\Microsoft\Windows\CurrentVersion\Uninstall\$Product")
$checked = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)

function Get-Attributes([string] $path) {
    try { [IO.File]::GetAttributes($path) }
    catch [IO.FileNotFoundException] {}
    catch [IO.DirectoryNotFoundException] {}
}

function Assert-Directory([string] $path) {
    if (!$checked.Add($path)) { return }
    $parent = [IO.Path]::GetDirectoryName($path)
    if ($parent) { Assert-Directory $parent }
    $attributes = Get-Attributes $path
    if ($null -ne $attributes -and ($attributes -band [IO.FileAttributes]::ReparsePoint -or
            !($attributes -band [IO.FileAttributes]::Directory))) {
        throw "Expected an ordinary directory: $path"
    }
}

function Get-ManagedPath([string] $base, [string] $name) {
    if ($name -notmatch '^(?:multi-awe\.exe|multi-gpt\.exe|uninstall\.exe|\.multiawe-files\.json|cli\\mawe\.exe|skills\\multiawe\\(?:SKILL\.md|references\\(?:commands|errors|workflows)\.md)|licenses\\(?:multiawe|tauri-installer|astryx|lobe-icons|geist|inter)\.txt|assistant-runtime\\.+)$' -or
            $name -match '[/:*?"<>|\x00-\x1f]|(?:^|\\)(?:\.{1,2}|[^\\]*[. ])(?:\\|$)|\\\\') {
        throw "Unexpected installer file: $name"
    }
    $path = [IO.Path]::GetFullPath([IO.Path]::Combine($base, $name))
    if (!$path.StartsWith("$base\", [StringComparison]::OrdinalIgnoreCase)) { throw "Relative path escaped $base" }
    Assert-Directory ([IO.Path]::GetDirectoryName($path))
    $attributes = Get-Attributes $path
    if ($null -ne $attributes -and $attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected an ordinary file: $path"
    }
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

function Read-Registry([string] $path) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)
    if (!$key) { return @{ exists = $false; values = @() } }
    try {
        $values = foreach ($name in $key.GetValueNames()) {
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
    $root = [Microsoft.Win32.Registry]::CurrentUser
    if (!$record.exists) {
        $root.DeleteSubKey($path, $false)
        return
    }
    $key = $root.CreateSubKey($path)
    try {
        foreach ($name in $key.GetValueNames()) { $key.DeleteValue($name, $false) }
        foreach ($value in $record.values) {
            $data = switch ($value.kind) {
                'Binary' { ,([byte[]] $value.data) }
                'MultiString' { ,([string[]] $value.data) }
                'DWord' { [int] $value.data }
                'QWord' { [long] $value.data }
                default { [string] $value.data }
            }
            $key.SetValue([string] $value.name, $data, [Microsoft.Win32.RegistryValueKind] $value.kind)
        }
    } finally { $key.Dispose() }
}

function Write-Record([string] $path, $data) {
    $text = ConvertTo-Json -InputObject $data -Depth 8 -Compress
    [IO.File]::WriteAllText("$path.tmp", $text)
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
    foreach ($file in Get-Files $work) {
        $attributes = [IO.File]::GetAttributes($file)
        if ($attributes -band [IO.FileAttributes]::ReadOnly) {
            [IO.File]::SetAttributes($file, $attributes -band (-bnot [IO.FileAttributes]::ReadOnly))
        }
    }
    [IO.Directory]::Delete($work, $true)
}

function Restore-Installation {
    if ([IO.File]::Exists($journal)) {
        $record = Get-Record $journal
        if ($record.registry.Count -ne $registryPaths.Count) { throw 'Invalid installation journal.' }
        foreach ($entry in $record.files) {
            $target = Get-ManagedPath $root $entry.name
            if ($entry.existed) {
                $saved = Get-ManagedPath $backup $entry.name
                if (![IO.File]::Exists($saved)) { throw "Missing backup: $($entry.name)" }
                Remove-File $target
                Copy-File $saved $target
            } else {
                Remove-File $target
            }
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
    $journal = [IO.Path]::Combine($work, 'journal.json')
    $complete = [IO.Path]::Combine($work, 'complete')
    if ([IO.Directory]::Exists($work)) {
        if ((Get-Attributes $owner) -band [IO.FileAttributes]::ReparsePoint -or
                ![IO.File]::Exists($owner) -or [IO.File]::ReadAllText($owner) -ne $BundleId) {
            throw "Unexpected staging directory: $work"
        }
        if ($Action -in @('Prepare', 'Recover')) { Restore-Installation }
    } elseif ($Action -eq 'Recover') {
        exit 0
    } elseif ($Action -ne 'Prepare') {
        throw 'The installation has not been staged.'
    }

    if ($Action -eq 'Prepare') {
        $null = [IO.Directory]::CreateDirectory($payload)
        [IO.File]::WriteAllText($owner, $BundleId)
    } elseif ($Action -eq 'Apply') {
        $names = @(Get-Files $payload | ForEach-Object { $_.Substring($payload.Length + 1) })
        if ('multi-awe.exe' -notin $names -or 'uninstall.exe' -notin $names -or
                'multi-gpt.exe' -notin $names -or 'cli\mawe.exe' -notin $names -or
                'skills\multiawe\SKILL.md' -notin $names -or
                @($names | Where-Object { $_ -like 'assistant-runtime\*' }).Count -gt 0) {
            throw 'The staged installer is incomplete.'
        }
        $current = Get-ManagedPath $root $manifestName
        $previous = if ([IO.File]::Exists($current)) { Get-Record $current }
        Write-Record ([IO.Path]::Combine($payload, $manifestName)) $names
        $next = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
        foreach ($name in ($names + $manifestName)) { $null = $next.Add($name) }
        $all = @($next) + @($previous | Where-Object { $_ -and !$next.Contains($_) })
        $entries = foreach ($name in $all) {
            $target = Get-ManagedPath $root $name
            $exists = [IO.File]::Exists($target)
            if ($exists) { Copy-File $target (Get-ManagedPath $backup $name) }
            @{ name = $name; existed = $exists }
        }
        Write-Record $journal @{
            files = @($entries)
            registry = @($registryPaths | ForEach-Object { Read-Registry $_ })
        }
        foreach ($name in $all) {
            $target = Get-ManagedPath $root $name
            Remove-File $target
            if ($next.Contains($name)) {
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
                [IO.File]::Move((Get-ManagedPath $payload $name), $target)
            }
        }
    } elseif ($Action -eq 'Complete') {
        if (![IO.File]::Exists($journal)) { throw 'The staged files were not applied.' }
        [IO.File]::Move($journal, $complete)
        # A completed install is usable even if antivirus temporarily locks
        # a backup. The next installer run cleans the committed staging.
        try { Clear-Work }
        catch { Write-Output $_.Exception.Message }
    }
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}

[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Add','Remove')][string]$Action,
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][string]$Product,
    [Parameter(Mandatory)][string]$Publisher
)
# The default installer never edits PATH. Preserve unexpanded references and existing entries.
$ErrorActionPreference = 'Stop'
$dir = [IO.Path]::GetFullPath([IO.Path]::Combine($InstallDir, 'cli'))
if ($dir.Contains(';') -or $dir.Contains('%')) { throw 'Unsupported CLI path' }
$user = [Microsoft.Win32.Registry]::CurrentUser
$owner = $user.OpenSubKey("Software\$Publisher\$Product", $true)
if (!$owner) { return }
$environment = $user.CreateSubKey('Environment')
try {
    $record = $owner.GetValue('ManagedCliPath')
    $raw = $environment.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $kind = if ($null -eq $raw) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $environment.GetValueKind('Path') }
    if ($kind -notin @('String','ExpandString')) { throw 'Unsupported PATH value' }
    $entries = [Collections.Generic.List[string]]::new()
    if ($raw) { $entries.AddRange([string[]]($raw -split ';')) }
    if ($Action -eq 'Add') {
        if (!(Test-Path -LiteralPath (Join-Path $dir 'mawe.exe') -PathType Leaf)) { throw 'CLI not installed' }
        if ($entries -contains $dir) { return }
        if (Get-Command mawe -ErrorAction SilentlyContinue) { throw 'A command named mawe already exists' }
        $entries.Add($dir)
        $owner.SetValue('ManagedCliPath', $dir)
    } else {
        if ($record -cne $dir) { return }
        $null = $entries.Remove($dir)
    }
    $environment.SetValue('Path', ($entries -join ';'), $kind)
    if ($Action -eq 'Remove') { $owner.DeleteValue('ManagedCliPath', $false) }
} finally {
    $environment.Dispose()
    $owner.Dispose()
}

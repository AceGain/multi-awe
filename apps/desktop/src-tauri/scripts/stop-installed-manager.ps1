[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string] $InstallDir,
    [switch] $CheckOnly
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'installer-identity.ps1')
$currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$currentSession = [Diagnostics.Process]::GetCurrentProcess().SessionId

# Windows PowerShell's Process.Path and WMI can omit elevated/64-bit process paths.
function New-ImageQuery {
    Add-Type -Name ImageQuery -Namespace MultiAweInstaller -PassThru -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern Microsoft.Win32.SafeHandles.SafeProcessHandle OpenProcess(uint access, bool inherit, uint processId);
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, ExactSpelling = true)]
public static extern bool QueryFullProcessImageNameW(Microsoft.Win32.SafeHandles.SafeProcessHandle process, uint flags, System.Text.StringBuilder image, ref uint size);
'@
}

function Get-RawImagePath($row) {
    if ($row.ExecutablePath) { return $row.ExecutablePath }
    if (!$script:imageQuery) { $script:imageQuery = New-ImageQuery }
    $handle = $script:imageQuery::OpenProcess(0x1000, 0, $row.ProcessId)
    try {
        if (!$handle.IsInvalid) {
            $size = [uint32]32768
            $buffer = New-Object Text.StringBuilder([int]$size)
            if ($script:imageQuery::QueryFullProcessImageNameW($handle, 0, $buffer, [ref]$size)) {
                return $buffer.ToString()
            }
        }
    } finally {
        $handle.Dispose()
    }
}

function Get-ImagePath($row) {
    # CreateProcessW from the CLI can preserve a verbatim Windows path in WMI.
    $image = Get-RawImagePath $row
    if ($image -match '^\\\\\?\\[A-Za-z]:\\') { return $image.Substring(4) }
    if ($image -match '^\\\\\?\\UNC\\') { return '\\' + $image.Substring(8) }
    return $image
}

function Test-OrdinaryPath([string] $path) {
    while ($path) {
        if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) { return $false }
        $path = [IO.Path]::GetDirectoryName($path)
    }
    return $true
}

function Get-InstalledRole([string] $image, [string] $command) {
    if ($image -eq $cliExe) { return 'Client' }
    if ($image -eq $legacyExe) { return 'Forwarder' }
    if (!$command -or !(Test-OrdinaryPath $image) -or !(Test-OrdinaryPath $managerExe) -or
            !(Test-MultiAweImage $managerExe)) { return 'Unknown' }
    if ($image -eq $assistantExe) {
        if ($command -match $assistantCommand -and (Test-AssistantImage $image)) { return 'Sidecar' }
    } elseif ($image -eq $nodeExe) {
        # A copied node.exe or a different script at the old path is not a
        # MultiAWE sidecar. Only the shipped Node server may be stopped.
        if ($command -match $sidecarCommand -and [IO.File]::Exists($entry) -and (Test-OrdinaryPath $entry) -and
                (Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash -eq $legacyServerDigest -and
                (Get-FileHash -LiteralPath $image -Algorithm SHA256).Hash -eq $legacyNodeDigest) { return 'Sidecar' }
    } elseif ($image -eq $managerExe) {
        # Older releases used a separate sampler that exits when its parent closes the pipe.
        if ($command -match ($programArg + '"?--io-sampling-helper"?(?:\s|$)')) { return 'Sidecar' }
        if ($command -match $trayCommand) { return 'Tray' }
        if ($command -match $helperCommand) { return 'Helper' }
        if ($command -match $managerCommand) { return 'Manager' }
    }
    return 'Unknown'
}

function Get-InstalledProcesses {
    $properties = @('Name','ProcessId','ExecutablePath','CreationDate','SessionId')
    if (!$CheckOnly) { $properties += 'CommandLine' }
    $rows = Get-CimInstance Win32_Process -Filter "Name = 'multi-awe.exe' OR Name = 'multi-gpt.exe' OR Name = 'mawe.exe' OR Name = 'assistant.exe' OR Name = 'node.exe'" -Property $properties
    foreach ($row in $rows) {
        try {
            $image = Get-ImagePath $row
            if ($image -notin @($managerExe, $assistantExe, $nodeExe, $legacyExe, $cliExe)) { continue }
            $owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid
            $sameUser = $owner.ReturnValue -eq 0 -and $owner.Sid -eq $currentSid -and $row.SessionId -eq $currentSession
            $role = 'Unknown'
            if ($sameUser -and !$CheckOnly) { $role = Get-InstalledRole $image $row.CommandLine }
            [pscustomobject]@{
                Id = $row.ProcessId; Role = $role; Image = $image; Created = $row.CreationDate; SameUser = $sameUser
            }
        } catch {
            if (Get-Process -Id $row.ProcessId -ErrorAction SilentlyContinue) { throw }
        }
    }
}

function Request-SetupExit([int] $processId) {
    try {
        $event = [Threading.EventWaitHandle]::OpenExisting("Local\MultiAWE.SetupExit.$processId")
        try { return $event.Set() } finally { $event.Dispose() }
    } catch [Threading.WaitHandleCannotBeOpenedException] {
        return $false # Older managers have no setup event.
    }
}

function Stop-VerifiedProcess($target) {
    $proc = Get-Process -Id $target.Id -ErrorAction SilentlyContinue
    if (!$proc) { return }
    try {
        # Obtain and retain this process handle, then verify the snapshot again. Keeping
        # the process object alive prevents Windows from recycling this PID before Kill.
        $null = $proc.Handle
        $row = Get-CimInstance Win32_Process -Filter "ProcessId = $($proc.Id)"
        if (!$row -or $proc.HasExited) { return }
        if ($row.CreationDate -ne $target.Created -or (Get-ImagePath $row) -ne $target.Image -or
                (Get-InstalledRole $target.Image $row.CommandLine) -ne $target.Role) {
            throw "Process $($proc.Id) changed before it could be closed."
        }
        $owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid
        if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $currentSid -or $row.SessionId -ne $currentSession) {
            throw "Cannot confirm ownership of process $($proc.Id)."
        }
        if ($target.Role -in @('Manager','Tray')) {
            if (Request-SetupExit $proc.Id) {
                if ($proc.WaitForExit(3000)) { return }
                throw "MultiAWE $($target.Role) (PID $($proc.Id)) is still shutting down. Retry in a moment."
            }
            if ($target.Role -eq 'Manager') {
                if ($proc.CloseMainWindow() -and $proc.WaitForExit(2500)) { return }
                throw "Exit the older MultiAWE manager (PID $($proc.Id)) from the tray and retry."
            }
        }
        if ($target.Role -notin @('Tray','Sidecar','Helper')) { throw 'Refusing to terminate an unverified process.' }
        if (!$proc.HasExited) { $proc.Kill() }
        if (!$proc.WaitForExit(3000)) { throw "Process $($proc.Id) is still exiting." }
    } catch {
        if (Get-Process -Id $target.Id -ErrorAction SilentlyContinue) { throw }
    } finally {
        $proc.Dispose()
    }
}

try {
    if ($InstallDir -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)') { throw 'An absolute installation directory is required.' }
    $managerExe = [IO.Path]::GetFullPath([IO.Path]::Combine($InstallDir, 'multi-awe.exe'))
    $cliExe = [IO.Path]::GetFullPath([IO.Path]::Combine($InstallDir, 'cli\mawe.exe'))
    $legacyExe = [IO.Path]::GetFullPath([IO.Path]::Combine($InstallDir, 'multi-gpt.exe'))
    $assistantExe = [IO.Path]::GetFullPath([IO.Path]::Combine($InstallDir, 'assistant-runtime\assistant.exe'))
    $nodeExe = [IO.Path]::GetFullPath([IO.Path]::Combine($InstallDir, 'assistant-runtime\node.exe'))
    $entry = [IO.Path]::GetFullPath([IO.Path]::Combine($InstallDir, 'assistant-runtime\server\dist\index.mjs'))
    $assistantCommand = '^\s*(?:"[^"]+"|[^\s"]+)(?:\s+--provider-request\s+(?:models|test))?\s*$'
    $programArg = '^\s*(?:"[^"]+"|[^\s"]+)\s+'
    $sidecarCommand = $programArg + '(?:"' + [regex]::Escape($entry) + '"|' + [regex]::Escape($entry) + ')(?:\s+--provider-request\s+(?:models|test))?\s*$'
    $trayCommand = $programArg + '"?--instance-trays"?(?:\s|$)'
    # Never interrupt a launch, account operation or an unknown command.
    $helperCommand = $programArg + '"?--appearance-helper"?(?:\s|$)'
    $managerCommand = '^\s*(?:"[^"]+"|[^\s"]+)(?:\s+(?:--cli-background|--profile\s+\S+(?:\s+--(?:details|focus))?))?\s*$'
    if (!@(@($managerExe, $assistantExe, $nodeExe, $legacyExe, $cliExe) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }).Count) { exit 0 }

    $targets = @(Get-InstalledProcesses)
    if (!$targets.Count) { exit 0 }
    if ($CheckOnly) {
        if (!@($targets | Where-Object SameUser).Count) { throw 'Cannot verify current-user ownership of an installation file holder.' }
        exit 10
    }
    # The tray can outlive the manager. Stop producers first, then rescan:
    # a helper launched during shutdown was absent from the initial snapshot.
    $initialManagers = @{}
    foreach ($target in $targets | Where-Object Role -eq 'Manager') {
        $initialManagers[$target.Id] = $target.Created
    }
    for ($pass = 0; $pass -lt 3; $pass++) {
        if (@($targets | Where-Object Role -eq 'Client').Count) { throw 'Wait for the CLI to finish, then retry.' }
        $managers = @($targets | Where-Object Role -eq 'Manager')
        if (@($managers | Where-Object { !$initialManagers.ContainsKey($_.Id) -or $initialManagers[$_.Id] -ne $_.Created }).Count) {
            throw 'A new manager has opened. Close it and retry.'
        }
        if (@($targets | Where-Object Role -eq 'Unknown').Count) {
            # Do not close the manager when the upgrade is already blocked.
            if ($pass -eq 2) { break }
            Start-Sleep -Milliseconds 300
            $targets = @(Get-InstalledProcesses)
            if (!$targets.Count) { exit 0 }
            continue
        }
        foreach ($target in $managers) { Stop-VerifiedProcess $target }
        foreach ($target in $targets | Where-Object Role -eq 'Tray') { Stop-VerifiedProcess $target }
        # Allow sidecars to observe EOF before the fallback. Never terminate
        # an unknown program, a forwarder or a newly opened manager.
        if ($pass -eq 0 -and @($targets | Where-Object Role -in @('Sidecar','Forwarder')).Count) {
            Start-Sleep -Milliseconds 300
        } else {
            foreach ($target in $targets | Where-Object Role -in @('Sidecar','Helper')) {
                Stop-VerifiedProcess $target
            }
        }
        $targets = @(Get-InstalledProcesses)
        if (!$targets.Count) { exit 0 }
    }
    $holders = foreach ($target in $targets) {
        "$([IO.Path]::GetFileName($target.Image)) (PID $($target.Id), $($target.Role))"
    }
    throw "Files still in use by $($holders -join ', ')."
} catch {
    [Console]::Error.WriteLine("MultiAWE: $($_.Exception.Message)")
    exit 1
}

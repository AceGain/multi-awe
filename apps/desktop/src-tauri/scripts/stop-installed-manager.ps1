[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string] $InstallDir,
    [switch] $CheckOnly
)

$ErrorActionPreference = 'Stop'
$currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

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

function Get-InstalledProcesses {
    $rows = Get-CimInstance Win32_Process -Filter "Name = 'multi-awe.exe' OR Name = 'multi-gpt.exe' OR Name = 'mawe.exe' OR Name = 'assistant.exe' OR Name = 'node.exe'" -Property Name,ProcessId,ExecutablePath,CreationDate
    foreach ($row in $rows) {
        try {
            $image = Get-ImagePath $row
            if ($image -notin @($managerExe, $assistantExe, $nodeExe, $legacyExe, $cliExe)) { continue }
            $owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid
            $sameUser = $owner.ReturnValue -eq 0 -and $owner.Sid -eq $currentSid
            $role = 'Unknown'
            if ($sameUser -and !$CheckOnly) {
                $rowWithArgs = Get-CimInstance Win32_Process -Filter "ProcessId = $($row.ProcessId)" -Property CommandLine
                if (!$rowWithArgs) { continue }
                if ($image -eq $cliExe) {
                    $role = 'Client'
                } elseif ($image -eq $legacyExe) {
                    $role = 'Forwarder'
                } elseif ($image -eq $assistantExe) {
                    if ($rowWithArgs.CommandLine -match $assistantCommand) { $role = 'Sidecar' }
                } elseif ($image -eq $nodeExe) {
                    # The packaged Node runtime can also be used for arbitrary scripts.
                    if ($rowWithArgs.CommandLine -match $sidecarCommand) { $role = 'Sidecar' }
                } elseif ($rowWithArgs.CommandLine -match $collectorCommand) {
                    $role = 'Collector'
                } elseif ($rowWithArgs.CommandLine -match $helperCommand) {
                    $role = 'Helper'
                } elseif ($rowWithArgs.CommandLine) {
                    $role = 'Manager'
                }
            }
            [pscustomobject]@{
                Id = $row.ProcessId; Role = $role; Image = $image; Created = $row.CreationDate; SameUser = $sameUser
            }
        } catch {
            if (Get-Process -Id $row.ProcessId -ErrorAction SilentlyContinue) { throw }
        }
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
        if ($row.CreationDate -ne $target.Created -or (Get-ImagePath $row) -ne $target.Image) {
            throw "Process $($proc.Id) changed before it could be closed."
        }
        $owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid
        if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $currentSid) {
            throw "Cannot confirm ownership of process $($proc.Id)."
        }
        if ($target.Role -eq 'Manager' -and $proc.CloseMainWindow() -and $proc.WaitForExit(2500)) { return }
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
    $collectorCommand = $programArg + '"?--io-sampling-helper"?(?:\s|$)'
    $helperCommand = $programArg + '"?--(?:instance-trays|appearance-helper|chatgpt-admin|package-launch|package-reopen|isolated-launch)"?(?:\s|$)'
    if (!@(@($managerExe, $assistantExe, $nodeExe, $legacyExe, $cliExe) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }).Count) { exit 0 }

    $targets = @(Get-InstalledProcesses)
    if (!$targets.Count) { exit 0 }
    if ($CheckOnly) {
        if (!@($targets | Where-Object SameUser).Count) { throw 'Cannot verify current-user ownership of an installation file holder.' }
        exit 10
    }
    # Never interrupt an in-flight CLI operation during an upgrade.
    if (@($targets | Where-Object Role -eq 'Client').Count) { throw 'Wait for the CLI to finish, then retry.' }
    foreach ($target in $targets | Where-Object Role -eq 'Manager') { Stop-VerifiedProcess $target }
    # The assistant exits on stdin EOF, and even an elevated IO sampler exits
    # when the manager closes its authenticated pipe. Give both time to clean up.
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
        $targets = @(Get-InstalledProcesses)
        if (!$targets.Count) { exit 0 }
        if (!@($targets | Where-Object Role -in @('Sidecar', 'Unknown', 'Collector', 'Forwarder')).Count) { break }
        Start-Sleep -Milliseconds 300
    } while ([DateTime]::UtcNow -lt $deadline)
    foreach ($target in $targets | Where-Object Role -in @('Sidecar', 'Helper', 'Collector')) { Stop-VerifiedProcess $target }
    if (@(Get-InstalledProcesses).Count) { throw 'The installation is still in use, or a remaining process cannot be verified.' }
    exit 0
} catch {
    [Console]::Error.WriteLine("MultiAWE: $($_.Exception.Message) Close the installed manager, including any elevated helper, then retry.")
    exit 1
}

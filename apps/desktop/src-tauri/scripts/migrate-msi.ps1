param(
    [Parameter(Mandatory = $true)][string] $ProductCode,
    [Parameter(Mandatory = $true)][string] $InstallDir,
    [Parameter(Mandatory = $true)][string] $Product,
    [Parameter(Mandatory = $true)][string] $Publisher
)

$ErrorActionPreference = 'Stop'
try {
    if ($ProductCode -notmatch '^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$') {
        throw 'The previous MSI product code is invalid.'
    }
    $key = "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$ProductCode"
    $record = Get-ItemProperty -LiteralPath $key
    if ($record.WindowsInstaller -ne 1 -or $record.DisplayName -ne $Product -or $record.Publisher -ne $Publisher) {
        throw 'The registered MSI does not match MultiAWE.'
    }
    if ($record.InstallLocation) {
        $previous = [IO.Path]::GetFullPath($record.InstallLocation).TrimEnd('\')
        if ($previous -eq [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')) {
            throw 'Choose a different destination from the MSI installation folder.'
        }
        & (Join-Path $PSScriptRoot 'stop-installed-manager.ps1') -InstallDir $previous
        if ($LASTEXITCODE -ne 0) { throw 'Close the previous MultiAWE manager and retry the MSI migration.' }
    }
    $process = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -Verb RunAs -PassThru -Wait -WindowStyle Hidden -ArgumentList '/x', $ProductCode, '/quiet', '/norestart'
    try {
        if ($process.ExitCode -notin @(0, 3010)) { throw "Windows Installer returned $($process.ExitCode)." }
    } finally { $process.Dispose() }
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}

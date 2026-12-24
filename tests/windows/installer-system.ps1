# Windows PowerShell, on a fresh Windows Sandbox desktop or GitHub-hosted runner only.
$ErrorActionPreference = 'Stop'
$hosted = $env:GITHUB_ACTIONS -eq 'true' -and $env:FIXTURE_RUNNER -eq 'github-hosted'
$sandbox = $env:USERNAME -eq 'WDAGUtilityAccount' -and (Get-CimInstance Win32_ComputerSystem).Model -eq 'Virtual Machine'
if (!$hosted -and !$sandbox) { throw 'Refusing to run machine-wide MSI and desktop tests outside a disposable guest.' }
if ($hosted) { $env:TEMP = $env:TMP = (Get-Item -LiteralPath $env:RUNNER_TEMP).FullName }
$user = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or ![Environment]::Is64BitProcess) {
    throw 'Expected an elevated x64 disposable runner.'
}
$fixture = Get-Content -Raw -LiteralPath "$PSScriptRoot\fixture.json" | ConvertFrom-Json
$id = $fixture.id
$code = $fixture.code
if ($id -notmatch '^mawe-flow-[0-9a-f-]{36}$' -or $code -notmatch '^\{[0-9a-f-]{36}\}$') { throw 'Invalid fixture identity.' }
$dir = Join-Path ([IO.Path]::GetTempPath()) $id
$app = Join-Path $dir 'Test App'
$old = Join-Path $env:ProgramFiles $id
$arp = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
$msi = "HKLM:\$arp\$code"
$reg = "HKCU:\$arp\$id"
$permit = "HKLM:\Software\$id"
$vendor = "HKCU:\Software\$id"
$oldData = "$old\Profiles\user.txt"
$newData = "$app\Profiles\user.txt"
$children = New-Object 'Collections.Generic.List[Diagnostics.Process]'
foreach ($path in $dir,$app,$old,$reg,$msi,$vendor,$permit,"$env:APPDATA\com.acegain.multigpt","$env:LOCALAPPDATA\MultiAWE","HKCU:\$arp\MultiAWE") {
    if (Test-Path -LiteralPath $path) { throw "Guest is not clean: $path" }
}
if (Get-Process -Name multi-awe -ErrorAction SilentlyContinue) { throw 'Unexpected running manager.' }

function Assert-MicrosoftSignature($path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*') {
        throw 'Unexpected WebView2 runtime signature.'
    }
}

function Initialize-WebView {
    $runtime = "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application"
    $client = 'HKLM:\Software\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $browser = Get-ChildItem "$runtime\*\msedgewebview2.exe" -File -ErrorAction SilentlyContinue |
        Sort-Object { [version]$_.Directory.Name } -Descending | Select-Object -First 1
    if ($hosted -and (!$browser -or $env:GITHUB_EVENT_NAME -eq 'workflow_dispatch')) {
        Copy-Item -LiteralPath "$PSScriptRoot\fetch-webview.exe" -Destination $dir
        $download = Start-Child "$dir\fetch-webview.exe" '/S'
        if (!$download.WaitForExit(90000) -or $download.ExitCode) { throw 'Failed to download the Microsoft bootstrapper.' }
        $bootstrap = "$dir\MicrosoftEdgeWebView2Setup.exe"
        Assert-MicrosoftSignature $bootstrap
        Write-Output 'Verified the official WebView2 download and Microsoft signature.'
        if (!$browser) {
            $setup = Start-Child $bootstrap '/silent /install'
            if (!$setup.WaitForExit(180000) -or $setup.ExitCode) { throw "WebView2 setup failed ($($setup.ExitCode))." }
        }
    }
    # Sandbox images may contain newer runtime files than their EdgeUpdate
    # record. Only override discovery for this test and its own children.
    $version = (Get-ItemProperty -LiteralPath $client -ErrorAction SilentlyContinue).pv
    if (!$version -or !(Test-Path -LiteralPath "$runtime\$version\msedgewebview2.exe")) {
        if (!$browser) { throw 'This disposable image needs WebView2 Runtime.' }
        Assert-MicrosoftSignature $browser.FullName
        $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = $browser.DirectoryName
    }
}

function Start-Child($file, $arguments) {
    $proc = Start-Process -FilePath $file -ArgumentList $arguments -WindowStyle Hidden -PassThru -WorkingDirectory $dir
    $children.Add($proc)
    return $proc
}

function Start-Desktop($file, $arguments) {
    $proc = Start-Child $file $arguments
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (!$proc.HasExited -and $timer.Elapsed.TotalSeconds -lt 40) {
        try {
            $signal = [Threading.EventWaitHandle]::OpenExisting("Local\MultiAWE.SetupExit.$($proc.Id)")
            $signal.Dispose()
            return $proc
        } catch [Threading.WaitHandleCannotBeOpenedException] { Start-Sleep -Milliseconds 100 }
    }
    throw "Desktop startup failed ($arguments, exit $($proc.ExitCode))."
}

function Assert-Exited($proc) {
    if (!$proc.HasExited -or $proc.ExitCode -ne 0) { throw "Expected graceful exit of PID $($proc.Id), got $($proc.ExitCode)." }
}

function Invoke-Setup($case, $expected, $stages, $server = $null, $response = $null) {
    $log = "$dir\timing.log"
    if (Test-Path -LiteralPath $log) { Remove-Item -LiteralPath $log }
    $proc = Start-Child "$dir\nsis-output.exe" '/S /NS'
    if ($server) {
        $client = $server.AcceptTcpClientAsync()
        if (!$client.Wait(20000)) { throw 'WebView2 download was never requested.' }
        $socket = $client.Result
        try {
            $stream = $socket.GetStream()
            $stream.ReadTimeout = 5000
            $reader = [IO.StreamReader]::new($stream)
            if ($reader.ReadLine() -notmatch '^GET /bootstrap.exe HTTP/') { throw 'Unexpected bootstrap request.' }
            while ($reader.ReadLine()) {}
            $status = if ($response) { '200 OK' } else { '503 Unavailable' }
            $header = [Text.Encoding]::ASCII.GetBytes("HTTP/1.0 $status`r`nContent-Length: $($response.Length)`r`n`r`n")
            $stream.Write($header, 0, $header.Length)
            if ($response) { $stream.Write($response, 0, $response.Length) }
        } finally { $socket.Dispose() }
    }
    if (!$proc.WaitForExit(120000)) { throw "Timeout in $case." }
    $lines = if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log }
    Write-Output "$case exit=$($proc.ExitCode) $($lines -join ', ')"
    if ($proc.ExitCode -ne $expected) { throw "Unexpected exit in $case." }
    $actual = @($lines | ForEach-Object { (($_ -replace '^detail ', '') -split ' ')[0] })
    foreach ($stage in $stages) {
        if ($stage -notin $actual) { throw "Missing $stage in $case." }
    }
    if ('recovery-failed' -in $actual -or (Test-Path -LiteralPath "$app\.multiawe-install") -or
            [IO.File]::ReadAllText($oldData) -ne 'old profile' -or [IO.File]::ReadAllText($newData) -ne 'new profile') {
        throw "Data isolation or recovery failed in $case."
    }
}

function Assert-Original {
    $record = Get-ItemProperty -LiteralPath $msi
    if ($record.DisplayName -ne $id -or $record.InstallLocation.TrimEnd('\') -ne $old -or
            (Get-FileHash -LiteralPath "$old\multi-awe.exe").Hash -ne $digest -or
            (Test-Path -LiteralPath $reg) -or (Test-Path -LiteralPath "$vendor\$id") -or
            [IO.Directory]::GetFiles($app, '*', 'AllDirectories').Count -ne 1) {
        throw 'Migration did not preserve the MSI installation or roll back the NSIS files and registry.'
    }
}

function Test-Bootstrap([string] $case) {
    $server = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $server.Start()
    try {
        [IO.File]::WriteAllText("$dir\webview", [string]$server.LocalEndpoint.Port)
        $exe = "$dir\bootstrap.exe"
        $receipt = "$dir\bootstrap.txt"
        $bytes = if ($case -ne 'download-error') { ,([IO.File]::ReadAllBytes($exe)) }
        if ($case -eq 'success') {
            [IO.File]::Delete($receipt)
            [IO.File]::WriteAllText("$dir\allow-bootstrap", 'allow')
            Invoke-Setup 'MSI retry and WebView2' 0 @('webview','registry','migrate','complete','success') $server $bytes
        } else {
            Invoke-Setup $case 2 @('release','failed','failure') $server $bytes
            Assert-Original
            if (Select-String -LiteralPath "$dir\timing.log" -Pattern '^(prepare|apply|recover) ') {
                throw 'Started file changes before WebView2 was ready.'
            }
        }
        if ($case -eq 'download-error') {
            if (Test-Path -LiteralPath $receipt) { throw 'Launched bootstrapper on HTTP failure.' }
        } elseif ([IO.File]::ReadAllText($receipt) -ne '/silent /install') {
            throw 'Unexpected bootstrapper arguments.'
        }
    } finally {
        $server.Stop()
        [IO.File]::Delete("$dir\webview")
    }
}

function Install-Legacy {
    $install = Start-Child "$env:SystemRoot\System32\msiexec.exe" "/i `"$dir\legacy.msi`" /qn /norestart /lv `"$dir\msi.log`""
    if (!$install.WaitForExit(240000) -or $install.ExitCode) {
        Get-Content -LiteralPath "$dir\msi.log" -Tail 30
        throw "MSI fixture install failed ($($install.ExitCode))."
    }
}

try {
    $null = [IO.Directory]::CreateDirectory($dir)
    Initialize-WebView
    foreach ($name in 'legacy.msi','nsis-output.exe') { Copy-Item -LiteralPath "$PSScriptRoot\$name" -Destination $dir }
    Install-Legacy
    $digest = (Get-FileHash -LiteralPath "$old\multi-awe.exe").Hash
    foreach ($path in $newData,$oldData) { $null = [IO.Directory]::CreateDirectory((Split-Path $path)) }
    [IO.File]::WriteAllText($oldData, 'old profile')
    [IO.File]::WriteAllText($newData, 'new profile')
    Assert-Original
    Invoke-Setup 'unconfirmed MSI' 2 @()
    Assert-Original
    [IO.File]::WriteAllText("$dir\confirmed", 'test consent')
    Add-Type -OutputAssembly "$dir\bootstrap.exe" -OutputType WindowsApplication -TypeDefinition @'
using System;
using System.IO;
class Bootstrap {
    static int Main(string[] args) {
        string dir = Path.Combine(Path.GetTempPath(), "FIXTURE_ID");
        File.WriteAllText(Path.Combine(dir, "bootstrap.txt"), String.Join(" ", args));
        return File.Exists(Path.Combine(dir, "allow-bootstrap")) ? 0 : 23;
    }
}
'@.Replace('FIXTURE_ID', $id)
    Test-Bootstrap 'download-error'
    Test-Bootstrap 'bootstrap-error'

    $manager = Start-Desktop "$old\multi-awe.exe" '--cli-background'
    $tray = Start-Desktop "$old\multi-awe.exe" "--instance-trays `"$dir\tray data`""
    $watch = [IO.FileSystemWatcher]::new($old)
    $source = "$id-delete"
    $null = Register-ObjectEvent $watch Deleted -SourceIdentifier $source
    try {
        Invoke-Setup 'failed MSI uninstall' 2 @('registry','failed','recover','failure')
        Assert-Exited $manager
        Assert-Exited $tray
        Assert-Original
        $events = Get-Event -SourceIdentifier $source -ErrorAction SilentlyContinue
        if ('multi-awe.exe' -notin @($events | ForEach-Object { $_.SourceEventArgs.Name })) {
            throw 'Did not observe actual MSI file removal before rollback.'
        }
    } finally {
        Unregister-Event -SourceIdentifier $source
        $watch.Dispose()
    }

    $null = New-Item -Path $permit
    Set-ItemProperty -LiteralPath $permit -Name AllowRemoval -Value 'yes'
    Test-Bootstrap 'success'
    if ((Test-Path -LiteralPath $msi) -or (Test-Path -LiteralPath "$old\multi-awe.exe") -or
            !(Test-Path -LiteralPath $reg) -or (Get-FileHash -LiteralPath "$app\multi-awe.exe").Hash -ne $digest) {
        throw 'MSI was not successfully replaced.'
    }
    # Recreate the legacy installation. Interrupt NSIS just after msiexec
    # successfully committed, before the new transaction was marked complete.
    $remove = Start-Process -FilePath "$app\uninstall.exe" -ArgumentList '/S /UPDATE' -WindowStyle Hidden -PassThru -Wait
    if ($remove.ExitCode -or (Test-Path -LiteralPath $reg) -or (Test-Path -LiteralPath "$app\multi-awe.exe")) {
        throw 'Could not reset the NSIS fixture.'
    }
    Install-Legacy
    [IO.File]::WriteAllText("$dir\interrupt", 'abort after MSI removal')
    Invoke-Setup 'interrupted after MSI commit' 2 @('registry','migrate','migration-retained','recover','failure')
    [IO.File]::Delete("$dir\interrupt")
    if ((Test-Path -LiteralPath $msi) -or !(Test-Path -LiteralPath $reg) -or
            (Get-FileHash -LiteralPath "$app\multi-awe.exe").Hash -ne $digest) { throw 'Lost the migrated installation.' }
    $manager = Start-Desktop "$app\multi-awe.exe" '--cli-background'
    Invoke-Setup 'running NSIS manager' 0 @('release','success')
    Assert-Exited $manager
    Write-Output 'Real MSI rollback, retry and graceful desktop exits passed.'
} finally {
    foreach ($proc in $children) {
        if (!$proc.HasExited) { $proc.Kill(); $null = $proc.WaitForExit(5000) }
        $proc.Dispose()
    }
    if ((Test-Path -LiteralPath $msi) -and (Get-ItemProperty -LiteralPath $msi).DisplayName -eq $id) {
        $cleanup = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList "/x $code ALLOWREMOVAL=1 /qn /norestart" -WindowStyle Hidden -PassThru -Wait
        if ($cleanup.ExitCode) { throw 'MSI fixture cleanup failed.' }
    }
    if (Test-Path -LiteralPath $permit) { Remove-Item -LiteralPath $permit }
}

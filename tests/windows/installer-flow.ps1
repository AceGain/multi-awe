# Recompile Tauri's rendered installer with a private identity. Never invoke the
# production EXE: it intentionally prefers an existing registration over /D.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/installer-fixture.ps1"
$id = 'mawe-flow-' + [guid]::NewGuid()
$dir = Join-Path ([IO.Path]::GetTempPath()) $id
$app = Join-Path $dir 'Test App'
$reg = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$id"
$vendor = "HKCU:\Software\$id"
$profile = Join-Path $app 'Profiles/A/test.txt'
$exe = Join-Path $app 'multi-awe.exe'
$setup = Join-Path $dir 'nsis-output.exe'

function Test-Install([string] $case, [int] $expected = 0) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $proc = Start-Process -FilePath $setup -ArgumentList '/S', '/NS' -PassThru -WindowStyle Hidden
    if (!$proc.WaitForExit(90000)) { $proc.Kill(); throw "Timeout: $case" }
    $log = Get-Content -LiteralPath "$dir\timing.log"
    Write-Output "$case wall=$($clock.ElapsedMilliseconds)ms exit=$($proc.ExitCode)"
    Write-Output $log
    if ($proc.ExitCode -ne $expected) { throw "Unexpected exit in $case" }
    $stages = @{}
    $elapsed = 0
    foreach ($row in $log) {
        if ($row -match '^detail ([a-z-]+) (\d+)$') {
            $stages[$Matches[1]] = [int]$Matches[2]
            continue
        }
        if ($row -notmatch '^([a-z-]+) (\d+) (\d+)$') { throw "Invalid timing record: $row" }
        $elapsed += [int]$Matches[2]
        if ($elapsed -ne [int]$Matches[3]) { throw "Inconsistent elapsed time in $case" }
        $stages[$Matches[1]] = [int]$Matches[2]
    }
    $required = @('detect','release','webview','prepare','extract','recheck','stage','inventory','backup','journal','replace','apply')
    if ($case -ne 'registry-error') { $required += 'registry' }
    if ($expected) { $required += 'failed','recover','failure' }
    else { $required += 'commit','cleanup','complete','path','shortcuts','success' }
    foreach ($key in $required) {
        if (!$stages.ContainsKey($key)) { throw "Missing $key in $case" }
    }
    # Allow for variable hosted-runner and antivirus load. Also enforce the
    # number of script invocations independently of wall-clock measurements.
    if ($elapsed -gt 30000) { throw "Slow isolated installation in $case ($elapsed ms)" }
    Remove-Item -LiteralPath "$dir\timing.log"
    if ([IO.File]::ReadAllText($profile) -ne 'sentinel' -or (Test-Path -LiteralPath "$app\.multiawe-install")) {
        throw "Data isolation or transaction cleanup failed in $case"
    }
}

if ((Test-Path -LiteralPath $dir) -or (Test-Path -LiteralPath $reg) -or (Test-Path -LiteralPath $vendor)) {
    throw 'Fixture identity collision'
}
try {
    $null = [IO.Directory]::CreateDirectory((Split-Path $profile))
    [IO.File]::WriteAllText($profile, 'sentinel')
    New-InstallerFixture $dir $id {
        param($nsi)
        $inject = @'
  !insertmacro MultiAweTime registry
  IfFileExists "$EXEDIR\fail" 0 +2
  Abort
'@
        $nsi = $nsi.Replace('  !insertmacro MultiAweTime registry', $inject)
        $injectError = @'
  IfFileExists "$EXEDIR\registry-error" 0 +2
  SetErrors
'@
        $nsi = $nsi.Replace('  ; GetSize resets the error flag.', $injectError + [Environment]::NewLine + '  ; GetSize resets the error flag.')
        return $nsi
    }
    Test-Install fresh
    $digest = (Get-FileHash -LiteralPath $exe).Hash
    [IO.File]::WriteAllText($exe, 'prior build')
    Set-ItemProperty -LiteralPath $reg -Name DisplayVersion -Value '1.0.0'
    [IO.File]::WriteAllText("$dir\fail", 'fail after registry')
    Test-Install rollback 2
    if ([IO.File]::ReadAllText($exe) -ne 'prior build' -or (Get-ItemPropertyValue -LiteralPath $reg -Name DisplayVersion) -ne '1.0.0') {
        throw 'Failure did not restore files and registration.'
    }
    Remove-Item -LiteralPath "$dir\fail"
    [IO.File]::WriteAllText("$dir\registry-error", 'simulate a failed registry write')
    Test-Install registry-error 2
    if ([IO.File]::ReadAllText($exe) -ne 'prior build' -or (Get-ItemPropertyValue -LiteralPath $reg -Name DisplayVersion) -ne '1.0.0') {
        throw 'Registry write error was masked by size calculation.'
    }
    Remove-Item -LiteralPath "$dir\registry-error"
    Test-Install upgrade
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $digest) { throw 'Upgrade failed.' }
    Test-Install reinstall

    # A replaced resource directory must never redirect uninstall into data.
    $licenseDir = Join-Path $app 'licenses'
    $safeDir = Join-Path $dir 'original-licenses'
    $userDir = Split-Path $profile
    if ((Get-Item -LiteralPath $app).LinkType -or (Get-Item -LiteralPath $licenseDir).LinkType -or
            [IO.Path]::GetDirectoryName($app) -ne $dir -or [IO.Path]::GetDirectoryName($safeDir) -ne $dir) {
        throw 'Invalid fixture directory'
    }
    [IO.Directory]::Move($licenseDir, $safeDir)
    $null = New-Item -ItemType Junction -Path $licenseDir -Target $userDir
    try {
        [IO.File]::WriteAllText("$userDir\figtree.txt", 'user file')
        Start-Process -FilePath "$app\uninstall.exe" -ArgumentList '/S','/UPDATE' -WindowStyle Hidden -Wait
        if (!(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $reg) -or
                [IO.File]::ReadAllText("$userDir\figtree.txt") -ne 'user file') { throw 'Uninstall followed a junction.' }
    } finally {
        if ((Get-Item -LiteralPath $licenseDir -Force).LinkType -eq 'Junction') { [IO.Directory]::Delete($licenseDir) }
        [IO.Directory]::Move($safeDir, $licenseDir)
    }

    # Uninstall shares the recovery code. Leave a pre-journal interruption
    # and confirm that the generated uninstaller preserves colocated data.
    $work = Join-Path $app '.multiawe-install'
    $null = [IO.Directory]::CreateDirectory("$work\payload")
    [IO.File]::WriteAllText("$work\owner", $id)
    $remove = Start-Process -FilePath "$app\uninstall.exe" -ArgumentList '/S','/UPDATE' -WindowStyle Hidden -PassThru -Wait
    if ($remove.ExitCode -or (Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $work) -or
            (Test-Path -LiteralPath $reg) -or [IO.File]::ReadAllText($profile) -ne 'sentinel') {
        throw 'Uninstall recovery or profile preservation failed.'
    }
    Write-Output 'Isolated uninstall recovered interrupted staging and preserved profiles.'
} finally {
    if ($id -notmatch '^mawe-flow-[0-9a-f-]{36}$' -or $dir -ne (Join-Path ([IO.Path]::GetTempPath()) $id)) { throw 'Unexpected fixture path' }
    foreach ($key in $reg,"$vendor\$id",$vendor) {
        if (Test-Path -LiteralPath $key) { Remove-Item -LiteralPath $key -Force }
    }
    if (Test-Path -LiteralPath $dir) {
        $item = Get-Item -LiteralPath $dir
        if ($item.FullName -ne $dir -or $item.LinkType) { throw 'Unexpected fixture root' }
        Remove-Item -LiteralPath $dir -Recurse -Force
    }
}

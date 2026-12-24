# Build on the development machine or CI. Execution requires a disposable Windows guest.
param([Parameter(Mandatory)][string] $OutputDir)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/installer-fixture.ps1"
$dir = [IO.Directory]::CreateDirectory($OutputDir).FullName
if ([IO.Directory]::GetFileSystemEntries($dir).Count) { throw 'Use an empty fixture directory.' }
$id = 'mawe-flow-' + [guid]::NewGuid()
$code = [guid]::NewGuid().ToString('B').ToUpperInvariant()

New-InstallerFixture $dir $id {
    param($nsi)
    $manager = [regex]::Match($nsi, '(?m)^!define MAINBINARYSRCPATH "([^"]+)"').Groups[1].Value
    if ((Split-Path $manager -Leaf) -ne 'multi-awe.exe') { throw 'Unexpected desktop executable.' }
    $wix = if ($env:WIX -and (Test-Path "$env:WIX\bin\candle.exe")) { "$env:WIX\bin" }
           elseif (Test-Path "$env:LOCALAPPDATA\tauri\WixTools-3.14.1\candle.exe") { "$env:LOCALAPPDATA\tauri\WixTools-3.14.1" }
           else { Split-Path (Get-Command candle.exe).Source }
    & "$wix\candle.exe" -nologo -arch x64 "-dCode=$code" "-dName=$id" "-dManager=$manager" `
        "-dComponent=$([guid]::NewGuid().ToString('B'))" "-dUpgrade=$([guid]::NewGuid().ToString('B'))" `
        -out "$dir\legacy.wixobj" "$PSScriptRoot\legacy-fixture.wxs" | Out-Host
    if ($LASTEXITCODE) { throw 'Could not compile the fixture MSI.' }
    & "$wix\light.exe" -nologo -sval -spdb -out "$dir\legacy.msi" "$dir\legacy.wixobj" | Out-Host
    if ($LASTEXITCODE) { throw 'Could not link the fixture MSI.' }

    # Exercise the original silent refusal first. For the confirmed case only,
    # use interactive detection, then resume silent execution before any page.
    $detect = @'
  IfFileExists "$EXEDIR\confirmed" 0 +2
  SetSilent normal
  Call MultiAweDetectInstall
  SetSilent silent
  StrCmp $MsiProduct "" detected
  StrCmp $MsiProduct "@CODE@" detected
  SetErrorLevel 9
  Quit
  detected:
'@
    $nsi = $nsi.Replace('  Call MultiAweDetectInstall', $detect.Replace('@CODE@', $code))
    $nsi = $nsi.Replace('  !insertmacro MultiAweTime migrate', @'
  !insertmacro MultiAweTime migrate
  IfFileExists "$EXEDIR\interrupt" 0 +3
  SetErrorLevel 2
  Abort
'@)
    # Keep a separate download-only probe for manual CI and clean hosted images.
    # The system test checks the signature before provisioning a missing runtime.
    $download = 'NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$6"'
    if (!$nsi.Contains($download)) { throw 'Review the WebView2 download location.' }
    $fetch = @'
Unicode true
OutFile "fetch-webview.exe"
SilentInstall silent
RequestExecutionLevel user
Section
  StrCpy $6 "$EXEDIR\MicrosoftEdgeWebView2Setup.exe"
  @DOWNLOAD@
  Pop $0
  StrCmp $0 "success" +2
  SetErrorLevel 2
SectionEnd
'@
    [IO.File]::WriteAllText("$dir\fetch.nsi", $fetch.Replace('@DOWNLOAD@', $download))
    & $compiler /INPUTCHARSET UTF8 /V2 "$dir\fetch.nsi" | Out-Host
    if ($LASTEXITCODE) { throw 'Failed to build WebView2 download probe.' }

    # Exercise NSISdl and ExecWait deterministically with a loopback-only test server.
    $probe = [regex]::Match($nsi, '(?ms)^Section WebView2.*?(?=^    InitPluginsDir)').Value
    if (!$probe.Contains('WEBVIEW2APPGUID')) { throw 'Review the WebView2 probe.' }
    $nsi = $nsi.Replace($probe, 'Section WebView2' + [Environment]::NewLine + '  ${If} ${FileExists} "$EXEDIR\webview"' + [Environment]::NewLine).
        Replace('!define INSTALLWEBVIEW2MODE "skip"', '!define INSTALLWEBVIEW2MODE "downloadBootstrapper"').
        Replace($download, @'
FileOpen $0 "$EXEDIR\webview" r
        FileRead $0 $1
        FileClose $0
        NSISdl::download /TIMEOUT=10000 "http://127.0.0.1:$1/bootstrap.exe" "$6"
'@)
    if ($nsi.Contains('https://go.microsoft.com/') -or !$nsi.Contains('SetSilent normal')) { throw 'Review fixture isolation.' }
    return $nsi
}
@{ id = $id; code = $code } | ConvertTo-Json | Set-Content -LiteralPath "$dir\fixture.json"
Copy-Item -LiteralPath "$PSScriptRoot\installer-system.ps1" -Destination $dir

# Compile only test installers, with private registry, shortcut and application paths.
function New-InstallerFixture([string] $dir, [string] $id, [scriptblock] $Customize) {
    if ($id -notmatch '^mawe-flow-[0-9a-f-]{36}$') { throw 'Expected a private product name.' }
    $repo = (Resolve-Path "$PSScriptRoot/../..").Path
    $target = (cargo metadata --manifest-path "$repo/Cargo.toml" --no-deps --format-version 1 --locked | ConvertFrom-Json).target_directory
    $generated = Join-Path $target 'x86_64-pc-windows-msvc/release/nsis/x64'
    $compiler = Get-ChildItem -Path "$env:LOCALAPPDATA\tauri\NSIS*\makensis.exe" -File |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1 -ExpandProperty FullName
    if (!$compiler) { $compiler = (Get-Command makensis.exe).Source }
    $nsi = [IO.File]::ReadAllText("$generated\installer.nsi")
    $section = [regex]::Match($nsi, '(?ms)^Section Install\s.*?^SectionEnd').Value
    $calls = [regex]::Matches($section, '!insertmacro MultiAweFiles (\w+)') | ForEach-Object { $_.Groups[1].Value }
    if (($calls -join ',') -ne 'Install,Complete') { throw 'Review the number of installer script invocations.' }
    foreach ($key in 'PRODUCTNAME','MANUFACTURER','BUNDLEID') {
        $nsi = $nsi -replace "(?m)^!define $key .*", ('!define ' + $key + ' "' + $id + '"')
        if (!$nsi.Contains(('!define ' + $key + ' "' + $id + '"'))) { throw "Cannot isolate $key" }
    }
    $nsi = $nsi.Replace('$LOCALAPPDATA\Programs\${PRODUCTNAME}', '$EXEDIR\Test App').
        Replace('$SMPROGRAMS', '$EXEDIR\links').Replace('$DESKTOP', '$EXEDIR\links').
        Replace('$TEMP\MultiAWE-setup-$1-$0.log', '$EXEDIR\timing.log').
        Replace('!define INSTALLWEBVIEW2MODE "downloadBootstrapper"', '!define INSTALLWEBVIEW2MODE "skip"')
    if (!$nsi.Contains('StrCpy $INSTDIR "$EXEDIR\Test App"') -or !$nsi.Contains('!define INSTALLMODE "currentUser"') -or
        !$nsi.Contains('!define OUTFILE "nsis-output.exe"') -or !$nsi.Contains('!define INSTALLWEBVIEW2MODE "skip"')) {
        throw 'Installer template changed. Review isolation before executing.'
    }
    $nsi = & $Customize $nsi
    foreach ($file in 'utils.nsh','FileAssociation.nsh') { Copy-Item -LiteralPath "$generated\$file" -Destination $dir }
    [IO.File]::WriteAllText("$dir\test.nsi", $nsi)
    & $compiler /INPUTCHARSET UTF8 /V2 "$dir\test.nsi"
    if ($LASTEXITCODE) { throw 'Failed to build isolated installer.' }
}

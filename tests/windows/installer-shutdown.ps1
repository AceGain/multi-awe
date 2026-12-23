# Isolated Windows PowerShell regression for NSIS upgrade process detection.
$ErrorActionPreference = 'Stop'
$scriptFile = (Resolve-Path (Join-Path $PSScriptRoot '../../apps/desktop/src-tauri/scripts/stop-installed-manager.ps1')).Path
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ("multiawe-installer-test-" + [guid]::NewGuid())
$children = New-Object 'Collections.Generic.List[Diagnostics.Process]'

function Start-Fixture($image, $arguments) {
    $options = @{}
    if ($arguments) { $options.ArgumentList = $arguments }
    $proc = Start-Process -FilePath $image @options -WindowStyle Hidden -PassThru
    $children.Add($proc)
    return $proc
}

function Assert-ExitCode([int]$expected, $directory, [switch]$CheckOnly) {
    $flags = @()
    if ($CheckOnly) { $flags += '-CheckOnly' }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $scriptFile -InstallDir $directory @flags
    if ($LASTEXITCODE -ne $expected) { throw "Expected $expected from installer helper, got $LASTEXITCODE ($directory)." }
}

try {
    $null = New-Item -ItemType Directory -Path $testRoot
    $binary = Join-Path $testRoot 'fixture.exe'
    Add-Type -TypeDefinition 'class Fixture { static void Main(string[] args) { System.Threading.Thread.Sleep(180000); } }' -OutputAssembly $binary -OutputType ConsoleApplication
    $peerDir = Join-Path $testRoot 'development'
    $null = New-Item -ItemType Directory -Path $peerDir
    $peerPath = Join-Path $peerDir 'multi-awe.exe'
    Copy-Item -LiteralPath $binary -Destination $peerPath
    $peer = Start-Fixture $peerPath '--dev'

    foreach ($name in @('MultiAWE', 'Custom Install With Spaces')) {
        $install = Join-Path $testRoot $name
        $runtime = Join-Path $install 'assistant-runtime'
        $null = New-Item -ItemType Directory -Path $runtime -Force
        $managerExe = Join-Path $install 'multi-awe.exe'
        $assistantExe = Join-Path $runtime 'assistant.exe'
        $nodeExe = Join-Path $runtime 'node.exe'
        $webViewExe = Join-Path $install 'msedgewebview2.exe'
        foreach ($image in @($managerExe, $assistantExe, $nodeExe, $webViewExe)) { Copy-Item -LiteralPath $binary -Destination $image }
        $webView = Start-Fixture $webViewExe '--type=renderer'
        $manager = Start-Fixture $managerExe '--profile fixture'
        $helper = Start-Fixture $managerExe '--appearance-helper'
        $assistant = Start-Fixture $assistantExe
        $probe = Start-Fixture $assistantExe '--provider-request models'
        $server = Start-Fixture $nodeExe ('"' + (Join-Path $runtime 'server\dist\index.mjs') + '"')
        Assert-ExitCode 10 $install -CheckOnly
        if ($manager.HasExited -or $helper.HasExited -or $server.HasExited -or $assistant.HasExited -or $probe.HasExited) { throw 'Read-only check closed an instance.' }
        Assert-ExitCode 0 $install
        if (!$manager.HasExited -or !$helper.HasExited -or !$server.HasExited -or !$assistant.HasExited -or !$probe.HasExited) { throw 'An installed file is still in use.' }
        Assert-ExitCode 0 $install -CheckOnly
        if ($peer.HasExited -or $webView.HasExited) { throw 'An unrelated process was affected.' }
    }
    $devNode = Start-Fixture $nodeExe ('"' + (Join-Path $peerDir 'index.mjs') + '"')
    Assert-ExitCode 1 $install
    if ($devNode.HasExited) { throw 'An unrelated Node program was closed.' }
    $devNode.Kill()
    $devNode.WaitForExit()
    $null = New-Item -ItemType Directory -Path (Join-Path $install 'cli')
    $cliExe = Join-Path $install 'cli\mawe.exe'
    Copy-Item -LiteralPath $binary -Destination $cliExe
    $busy = Start-Fixture $cliExe 'instance list --json'
    $manager = Start-Fixture $managerExe '--cli-background'
    Assert-ExitCode 1 $install
    if ($busy.HasExited -or $manager.HasExited) { throw 'An active CLI operation was interrupted.' }
    $busy.Kill()
    $busy.WaitForExit()
    Assert-ExitCode 0 $install
    if (!$manager.HasExited) { throw 'Manager remained after CLI exit.' }
    Write-Output 'Installer process scope, read-only checks and cleanup passed.'
} finally {
    foreach ($proc in $children) {
        if (!$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
        $proc.Dispose()
    }
    if (Test-Path -LiteralPath $testRoot) {
        $resolved = (Resolve-Path -LiteralPath $testRoot).Path
        if ([IO.Path]::GetDirectoryName($resolved) -ine [IO.Path]::GetTempPath().TrimEnd('\') -or
            [IO.Path]::GetFileName($resolved) -notmatch '^multiawe-installer-test-[0-9a-f-]{36}$') {
            throw "Unexpected test directory: $resolved"
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

[CmdletBinding(DefaultParameterSetName = 'Static')]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Static', Position = 0)][uri] $BaseUrl,
    [Parameter(Position = 1)][string] $UpdaterPublicKey,
    [Parameter(Position = 2)][string] $WindowsSignCommand = $env:MULTIAWE_WINDOWS_SIGN_COMMAND,
    [Parameter(Position = 3)][string] $NotesFile,
    [Parameter(Mandatory = $true, ParameterSetName = 'GitHub')]
    [ValidatePattern('\A[A-Za-z0-9][A-Za-z0-9-]*/(?!\.{1,2}\z)[A-Za-z0-9_.-]+\z')]
    [string] $GitHubRepository,
    [Parameter(ParameterSetName = 'GitHub')][string] $Tag,
    [string] $LocalSigningDirectory,
    [switch] $SkipAuthenticode
)

$ErrorActionPreference = 'Stop'
$repository = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../..')).Path
# pnpm can pass a PowerShell 7 module path to Windows PowerShell 5.1.
# Load this host's DPAPI and Authenticode cmdlets before starting a long build.
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')

$useGitHub = $PSCmdlet.ParameterSetName -eq 'GitHub'
if ($useGitHub) {
    $downloads = [uri] "https://github.com/$GitHubRepository/releases/"
    $endpoint = [uri]::new($downloads, 'latest/download/latest.json')
} else {
    if (!$BaseUrl.IsAbsoluteUri -or $BaseUrl.Scheme -ne 'https' -or $BaseUrl.UserInfo -or $BaseUrl.Query -or $BaseUrl.Fragment) {
        throw 'BaseUrl must be an HTTPS directory without credentials, a query, or a fragment.'
    }
    $downloads = [uri] ($BaseUrl.AbsoluteUri.TrimEnd('/') + '/windows/x64/')
    $endpoint = [uri]::new($downloads, 'latest.json')
}
if ($SkipAuthenticode) {
    if ($WindowsSignCommand) { throw 'Choose either Windows signing or -SkipAuthenticode.' }
    Write-Warning 'No Windows publisher signature. Tauri update signing and verification are still required.'
} else {
    if (!$WindowsSignCommand -or !$WindowsSignCommand.Contains('%1')) {
        throw 'Provide a Windows signing command with a %1 placeholder, or explicitly use -SkipAuthenticode.'
    }
    $signer = if ($WindowsSignCommand.TrimStart().StartsWith('{')) { $WindowsSignCommand | ConvertFrom-Json } else { $WindowsSignCommand }
}
if ($LocalSigningDirectory) {
    $localKey = (Resolve-Path -LiteralPath (Join-Path $LocalSigningDirectory 'updater.key')).Path
    $localPassword = (Resolve-Path -LiteralPath (Join-Path $LocalSigningDirectory 'password.dpapi')).Path
} elseif ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
    throw 'Provide TAURI_SIGNING_PRIVATE_KEY or -LocalSigningDirectory.'
}

$updater = (Get-Content -LiteralPath (Join-Path $repository 'apps/desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).plugins.updater
$publicKey = if ($UpdaterPublicKey) { (Get-Content -LiteralPath $UpdaterPublicKey -Raw).Trim() } else { $updater.pubkey }
if (!$publicKey) { throw 'The Tauri public key file is empty.' }
if ($endpoint.AbsoluteUri -ceq $updater.endpoints[0] -and $publicKey -cne $updater.pubkey) {
    throw 'The release key must match the public key installed in existing clients.'
}
$notes = if ($NotesFile) { Get-Content -LiteralPath $NotesFile -Encoding UTF8 -Raw } else { '' }

# Only the signer needs the private key. Keep it out of the frontend, Cargo and test processes.
$privateKey = $env:TAURI_SIGNING_PRIVATE_KEY
$password = $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
$keyPath = $env:TAURI_SIGNING_PRIVATE_KEY_PATH
Push-Location -LiteralPath $repository
$overlay = Join-Path ([IO.Path]::GetTempPath()) ("multiawe-release-" + [guid]::NewGuid() + '.json')
try {
    $env:TAURI_SIGNING_PRIVATE_KEY = $null
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $null
    $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $null
    $version = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Expected a stable release version, found $version." }
    $expectedTag = "v$version"
    if ($PSBoundParameters.ContainsKey('Tag') -and $Tag -cne $expectedTag) {
        throw "The GitHub release tag must be $expectedTag, found $Tag."
    }
    foreach ($file in @('apps/client/package.json', 'apps/agent/package.json', 'apps/desktop/package.json',
            'packages/shared/package.json', 'apps/desktop/src-tauri/tauri.conf.json')) {
        if ((Get-Content -LiteralPath $file -Raw | ConvertFrom-Json).version -ne $version) {
            throw "Version does not match $version in $file."
        }
    }

    $metadata = & cargo metadata --no-deps --locked --format-version 1
    if ($LASTEXITCODE -ne 0) { throw 'Cargo metadata failed.' }
    $metadata = $metadata | ConvertFrom-Json
    if (($metadata.packages | Where-Object name -eq 'multi-awe').version -ne $version) {
        throw 'The desktop Cargo package version differs from the release version.'
    }

    $updater.endpoints = @($endpoint.AbsoluteUri)
    $updater.pubkey = $publicKey
    if ($updater.requireSignedVersion -ne $true) { throw 'Release builds must require a signed version.' }
    $config = @{ plugins = @{ updater = $updater } }
    if (!$SkipAuthenticode) { $config.bundle = @{ windows = @{ signCommand = $signer } } }
    [IO.File]::WriteAllText($overlay, (ConvertTo-Json -InputObject $config -Depth 7))
    & pnpm desktop:build --target x86_64-pc-windows-msvc --bundles nsis --config $overlay
    if ($LASTEXITCODE -ne 0) { throw "Tauri build failed ($LASTEXITCODE)." }

    $target = Join-Path $metadata.target_directory 'x86_64-pc-windows-msvc/release'
    $name = "MultiAWE_$($version)_x64-setup.exe"
    $installer = Join-Path $target "bundle/nsis/$name"
    if (!$SkipAuthenticode) {
        foreach ($signed in @($installer, (Join-Path $target 'multi-awe.exe'))) {
            if ((Get-AuthenticodeSignature -LiteralPath $signed).Status -ne 'Valid') {
                throw "Windows could not verify the signature for $signed."
            }
        }
    }
    try {
        if ($LocalSigningDirectory) {
            $secure = (Get-Content -LiteralPath $localPassword -Raw).Trim() | ConvertTo-SecureString
            $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $localKey
            $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [PSCredential]::new('signer', $secure).GetNetworkCredential().Password
        } else {
            $env:TAURI_SIGNING_PRIVATE_KEY = $privateKey
            $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $password
        }
        & node apps/desktop/node_modules/@tauri-apps/cli/tauri.js signer sign --app-version $version $installer
        if ($LASTEXITCODE -ne 0) { throw 'Tauri update signing failed.' }
    } finally {
        $env:TAURI_SIGNING_PRIVATE_KEY = $null
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $null
        $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $null
    }
    $signature = (Get-Content -LiteralPath "$installer.sig" -Raw).Trim()
    if (!$signature) { throw 'The build did not produce a Tauri signature.' }

    $output = Join-Path $repository "dist/publish/$version/windows/x64"
    $assets = Join-Path $output $version
    $null = [IO.Directory]::CreateDirectory($assets)
    Copy-Item -LiteralPath $installer, "$installer.sig" -Destination $assets
    $assetPath = if ($useGitHub) { "download/$expectedTag/$name" } else { "$version/$name" }
    $manifest = @{
        version = $version
        pub_date = [DateTime]::UtcNow.ToString('o')
        notes = $notes
        platforms = @{
            'windows-x86_64' = @{
                url = [uri]::new($downloads, $assetPath).AbsoluteUri
                signature = $signature
            }
        }
    }
    $manifestPath = Join-Path $output 'latest.json'
    [IO.File]::WriteAllText($manifestPath, (ConvertTo-Json -InputObject $manifest -Depth 6))
    $env:MULTIAWE_RELEASE_DIR = $output
    $env:MULTIAWE_RELEASE_CONFIG = $overlay
    & cargo test --locked --release --target x86_64-pc-windows-msvc -p multi-awe --test updater verify_release -- --ignored --exact
    if ($LASTEXITCODE -ne 0) { throw 'The desktop updater rejected the release.' }
    Write-Output "Versioned assets: $assets"
    Write-Output "Update manifest: $manifestPath"
} finally {
    $env:TAURI_SIGNING_PRIVATE_KEY = $privateKey
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $password
    $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $keyPath
    $env:MULTIAWE_RELEASE_DIR = $null
    $env:MULTIAWE_RELEASE_CONFIG = $null
    if (Test-Path -LiteralPath $overlay) { Remove-Item -LiteralPath $overlay }
    Pop-Location
}

[CmdletBinding(DefaultParameterSetName = 'Static')]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Static', Position = 0)][uri] $BaseUrl,
    [Parameter(Mandatory = $true, Position = 1)][string] $UpdaterPublicKey,
    [Parameter(Position = 2)][string] $WindowsSignCommand = $env:MULTIAWE_WINDOWS_SIGN_COMMAND,
    [Parameter(Position = 3)][string] $NotesFile,
    [Parameter(Mandatory = $true, ParameterSetName = 'GitHub')]
    [ValidatePattern('\A[A-Za-z0-9][A-Za-z0-9-]*/(?!\.{1,2}\z)[A-Za-z0-9_.-]+\z')]
    [string] $GitHubRepository,
    [Parameter(ParameterSetName = 'GitHub')][string] $Tag
)

$ErrorActionPreference = 'Stop'
$repository = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../..')).Path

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
if ([string]::IsNullOrWhiteSpace($WindowsSignCommand)) {
    throw 'Set MULTIAWE_WINDOWS_SIGN_COMMAND or pass -WindowsSignCommand to sign the Windows files.'
}
if (!$WindowsSignCommand.Contains('%1')) { throw 'The Windows signing command must include the %1 file placeholder.' }
$signer = if ($WindowsSignCommand.TrimStart().StartsWith('{')) { $WindowsSignCommand | ConvertFrom-Json } else { $WindowsSignCommand }
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
    throw 'Provide the Tauri update signing key through TAURI_SIGNING_PRIVATE_KEY.'
}

$publicKey = (Get-Content -LiteralPath $UpdaterPublicKey -Raw).Trim()
if (!$publicKey) { throw 'The Tauri public key file is empty.' }
$notes = if ($NotesFile) { Get-Content -LiteralPath $NotesFile -Encoding UTF8 -Raw } else { '' }

Push-Location -LiteralPath $repository
$overlay = Join-Path ([IO.Path]::GetTempPath()) ("multiawe-release-" + [guid]::NewGuid() + '.json')
try {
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

    $config = @{
        bundle = @{
            createUpdaterArtifacts = $true
            windows = @{ signCommand = $signer }
        }
        plugins = @{
            updater = @{
                endpoints = @($endpoint.AbsoluteUri)
                pubkey = $publicKey
                requireSignedVersion = $true
                windows = @{ installMode = 'passive' }
            }
        }
    }
    [IO.File]::WriteAllText($overlay, (ConvertTo-Json -InputObject $config -Depth 7))
    & pnpm desktop:build --target x86_64-pc-windows-msvc --bundles nsis --config $overlay
    if ($LASTEXITCODE -ne 0) { throw "Tauri build failed ($LASTEXITCODE)." }

    $target = Join-Path $metadata.target_directory 'x86_64-pc-windows-msvc/release'
    $name = "MultiAWE_$($version)_x64-setup.exe"
    $installer = Join-Path $target "bundle/nsis/$name"
    foreach ($signed in @($installer, (Join-Path $target 'multi-awe.exe'))) {
        if ((Get-AuthenticodeSignature -LiteralPath $signed).Status -ne 'Valid') {
            throw "Windows could not verify the signature for $signed."
        }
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
    Write-Output "Versioned assets: $assets"
    Write-Output "Update manifest: $manifestPath"
} finally {
    if (Test-Path -LiteralPath $overlay) { Remove-Item -LiteralPath $overlay }
    Pop-Location
}

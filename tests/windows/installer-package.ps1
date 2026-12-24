param([string] $SevenZip = '7z.exe')
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$tauri = Join-Path $repo 'apps/desktop/src-tauri'
$version = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
$metadata = & cargo metadata --manifest-path (Join-Path $repo 'Cargo.toml') --no-deps --format-version 1 --locked
if ($LASTEXITCODE) { throw 'Cargo metadata failed.' }
$workspace = $metadata | ConvertFrom-Json
$desktop = $workspace.packages | Where-Object name -eq 'multi-awe'
$bins = @($desktop.targets | Where-Object { 'bin' -in $_.kind })
if ($bins.Count -ne 1 -or $bins[0].name -ne 'multi-awe') { throw 'Unexpected desktop binary target.' }
if ('url' -in $desktop.dependencies.name) { throw 'Review the retired desktop URL dependency.' }
$client = Join-Path $repo 'apps/client'
$package = Get-Content -LiteralPath (Join-Path $client 'package.json') -Raw | ConvertFrom-Json
# Only check direct dependencies. For example, the icon library also pulls in Shiki.
$dependencies = @($package.dependencies.PSObject.Properties.Name) + @($package.devDependencies.PSObject.Properties.Name)
$retired = $dependencies | Where-Object {
    $_ -in @('class-variance-authority', 'cmdk', 'cn', 'radix-ui', 'ai', 'shiki', 'comark', '@comark/react',
             '@fontsource-variable/geist', '@fontsource-variable/inter', '@multi-awe/agent') -or
    $_ -match '^@(ai-sdk|mastra)/'
}
if ($retired) { throw "Retired client dependencies found: $retired" }

function Assert-Inventory($label, $expected, $actual) {
    $changes = Compare-Object -ReferenceObject $expected -DifferenceObject @($actual) -CaseSensitive
    if ($changes) { throw "Unexpected $label files. $(($changes | Out-String).Trim())" }
}

$resources = @(
    'cli/mawe.exe', 'licenses/astryx.txt', 'licenses/figtree.txt', 'licenses/lobe-icons.txt',
    'licenses/multiawe.txt', 'licenses/tauri-installer.txt', 'skills/multiawe/SKILL.md',
    'skills/multiawe/references/commands.md', 'skills/multiawe/references/errors.md',
    'skills/multiawe/references/workflows.md'
)
$staging = Join-Path $tauri 'cli-resources'
$files = Get-ChildItem -LiteralPath $staging -File -Recurse -Force | ForEach-Object {
    $_.FullName.Substring($staging.Length + 1).Replace('\', '/')
}
Assert-Inventory 'staged' $resources $files
# Developer and CI machines often have the VC++ runtime installed, masking
# missing dependencies when the standalone CLI is deployed on a clean system.
$cliImage = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes((Join-Path $staging 'cli/mawe.exe')))
if ($cliImage -match 'VCRUNTIME[0-9_]+\.dll') { throw 'The packaged CLI requires the VC++ redistributable.' }

# Read the actual NSIS archive without launching the installer. NSIS creates
# uninstall.exe on the target machine and unpacks its own helpers to PLUGINSDIR.
$release = Join-Path $workspace.target_directory 'x86_64-pc-windows-msvc/release'
$setup = Join-Path $release "bundle/nsis/MultiAWE_${version}_x64-setup.exe"
$listing = & $SevenZip l -slt -ba -tNsis $setup
if ($LASTEXITCODE) { throw 'Failed to inspect the Windows installer.' }
$helpers = @(foreach ($line in $listing) {
    if ($line.Replace('\','/') -match '^Path = \$PLUGINSDIR/([^/]+\.ps1)$') { $Matches[1] }
})
Assert-Inventory 'installer helper' @('installer-identity.ps1','install-files.ps1','stop-installed-manager.ps1','migrate-msi.ps1','cli-path.ps1') $helpers
# 7-Zip 26.06 lists the NSIS WriteUninstaller instruction as an extra
# virtual entry with no size. Older readers omit it. Reject duplicates.
$uninstaller = $false
$payload = foreach ($line in $listing) {
    if ($line -notmatch '^Path = (.+)$') { continue }
    $path = $Matches[1].Replace('\', '/')
    if ($path -ceq '$OUTDIR/uninstall.exe' -and !$uninstaller) {
        $uninstaller = $true
        continue
    }
    if ($path -match '^\$PLUGINSDIR/[^/]+\.(dll|ps1)$') { continue }
    if (!$path.StartsWith('$PLUGINSDIR/payload/')) { throw "Unexpected archive entry $path" }
    $path.Substring('$PLUGINSDIR/payload/'.Length)
}
Assert-Inventory 'packaged' ($resources + 'multi-awe.exe') $payload

$upstream = Join-Path $client 'node_modules/@astryxdesign/theme-neutral/fonts/figtree.LICENSE.txt'
$license = [IO.File]::ReadAllText($upstream).Replace("`r`n", "`n")
foreach ($dir in @($staging, (Join-Path $client 'dist'))) {
    $copy = [IO.File]::ReadAllText((Join-Path $dir 'licenses/figtree.txt')).Replace("`r`n", "`n")
    if ($copy -cne $license) { throw 'Figtree notice differs from the bundled font license.' }
}
$assets = Get-ChildItem -LiteralPath (Join-Path $client 'dist/assets') -File
$fonts = @($assets | Where-Object Extension -eq '.woff2')
if (!$fonts.Count -or ($fonts | Where-Object Name -NotLike 'figtree-*')) { throw 'Review bundled fonts and notices.' }
foreach ($asset in $assets | Where-Object { $_.Extension -in '.js', '.css' }) {
    if ([IO.File]::ReadAllText($asset.FullName) -match 'typeset-chat|\[cmdk-|settings\.filesAndCommands|MULTIAWE_ASSISTANT_READY') {
        throw "Retired assistant content in $($asset.Name)"
    }
}
Write-Output "Verified MultiAWE $version desktop target, frontend assets and $($payload.Count) packaged files."

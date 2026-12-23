[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [switch]$WithManager
)
# Default mode is safe during packaging. WithManager is for an isolated test installation.
$ErrorActionPreference = 'Stop'
$cli = Join-Path $Root 'cli\mawe.exe'
function Invoke-MaweCheck([string[]]$Arguments, [int]$ExitCode = 0) {
    $lines = @(& $cli @Arguments --json)
    if ($LASTEXITCODE -ne $ExitCode -or $lines.Count -ne 1) { throw "Invalid response for $Arguments" }
    $result = ConvertFrom-Json -InputObject $lines[0]
    if ($result.schemaVersion -ne 1 -or !$result.requestId -or $result.ok -ne ($ExitCode -eq 0)) { throw "Invalid envelope for $Arguments" }
    return $result
}
$version = (Invoke-MaweCheck @('version')).data.version
if ($version -ne (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../package.json') -Raw | ConvertFrom-Json).version) { throw 'CLI version mismatch.' }
$skill = (Invoke-MaweCheck @('skill','path')).data.path
foreach ($file in 'SKILL.md','references\commands.md','references\errors.md','references\workflows.md') {
    if (!(Test-Path -LiteralPath (Join-Path $skill $file) -PathType Leaf)) { throw "Missing $file" }
}
$schema = (Invoke-MaweCheck @('schema')).data
$capabilities = (Invoke-MaweCheck @('capabilities')).data
if ($schema.oneOf.Count -ne $capabilities.commands.Count -or 'instance list' -notin $capabilities.commands.command) { throw 'Command catalog mismatch' }
$null = Invoke-MaweCheck @('instance','remove') 2
$null = Invoke-MaweCheck @('migration','export','example','--password','fixture') 2
$null = Invoke-MaweCheck @('proxy','set','example','--mode','manual','--url','http://name:fixture@localhost') 2
if ($WithManager) {
    $list = (Invoke-MaweCheck @('instance','list')).data
    $before = (Invoke-MaweCheck @('config','get','--no-start')).data
    $null = Invoke-MaweCheck @('instance','get','missing-id') 3
    $null = Invoke-MaweCheck @('status')
    $null = Invoke-MaweCheck @('maintenance','status')
    $null = Invoke-MaweCheck @('source','list')
    $null = Invoke-MaweCheck @('process','list')
    $null = Invoke-MaweCheck @('logs','--limit','1')
    $null = Invoke-MaweCheck @('doctor')
    $null = Invoke-MaweCheck @('config','reset') 4
    $null = Invoke-MaweCheck @('migration','import') 4
    foreach ($item in $list.instances) {
        $preview = (Invoke-MaweCheck @('instance','remove',$item.id,'--dry-run')).data
        if (!$preview.approvalRequired -or $preview.target.id -ne $item.id) { throw 'Wrong target' }
        $info = (Invoke-MaweCheck @('instance','get',$item.id)).data.instances[0]
        if ($info.id -ne $item.id -or $info.root -or $info.note -or $info.proxy) { throw 'Unexpected projection' }
    }
    $after = (Invoke-MaweCheck @('config','get')).data
    if ($before.revision -ne $after.revision) { throw 'Unexpected mutation.' }
    Write-Output "Manager inventory: $($list.instances.Count) instances, revision $($after.revision)."
}
Write-Output "CLI $version, $($capabilities.commands.Count) public commands and packaged Skill passed."

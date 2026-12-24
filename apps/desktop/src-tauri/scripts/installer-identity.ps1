$legacyNodeDigest = '86FC4785327DB5F5C7558DC6156C543B433C313E813A222E088086222AB4AFA6'
$legacyServerDigest = '63AB2955E0414F6F9B0A83192FE3E7FBB4E4B63BD75DD9F56BE80C4CFC7231DF'

function Get-FileDigest([string] $path, $sha) {
    $stream = [IO.File]::OpenRead($path)
    try { [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose() }
}

function Test-MultiAweImage([string] $path) {
    if (![IO.File]::Exists($path)) { return $false }
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($path)
    return $info.ProductName -eq 'MultiAWE' -and $info.CompanyName -eq 'acegain'
}

function Test-AssistantImage([string] $path) {
    # Scan the old standalone runtime in chunks without loading it as code.
    $stream = [IO.File]::OpenRead($path)
    try {
        if ($stream.ReadByte() -ne 77 -or $stream.ReadByte() -ne 90) { return $false }
        $buffer = New-Object byte[] 65536
        $tail = ''
        $ready = $token = $false
        while (($length = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $text = $tail + [Text.Encoding]::ASCII.GetString($buffer, 0, $length)
            $ready = $ready -or $text.Contains('MULTIAWE_ASSISTANT_READY')
            $token = $token -or $text.Contains('MULTIAWE_ASSISTANT_TOKEN')
            if ($ready -and $token) { return $true }
            $tail = $text.Substring([Math]::Max(0, $text.Length - 32))
        }
        return $false
    } finally { $stream.Dispose() }
}

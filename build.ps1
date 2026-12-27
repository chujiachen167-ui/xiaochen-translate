# Make a portable, unpackable extension. Exclude development and test files.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$manifest = Get-Content (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version
$dist = Join-Path $root 'dist'
$zip = Join-Path $dist "immersive-translate-local-$version.zip"
New-Item -ItemType Directory -Force -Path $dist | Out-Null
if (Test-Path -LiteralPath $zip) { throw "Package already exists: $zip" }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$files = @(
    foreach ($name in @('manifest.json','README.md','LICENSE')) {
        Get-Item -LiteralPath (Join-Path $root $name)
    }
    foreach ($folder in @('icons','src')) {
        Get-ChildItem -LiteralPath (Join-Path $root $folder) -File -Recurse -Force |
            Where-Object { $_.Name -ne '.gitattributes' }
    }
)
$temp = Join-Path $dist ([Guid]::NewGuid().ToString() + '.tmp')
try {
    $archive = [IO.Compression.ZipFile]::Open($temp, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in ($files | Sort-Object FullName)) {
            $entry = $file.FullName.Substring($root.Length + 1).Replace('\','/')
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $entry, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally { $archive.Dispose() }
    [IO.File]::Move($temp, $zip)
} finally {
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
}
Write-Host "Created $zip ($($files.Count) entries)"
Write-Host ("Size: {0:N0} KB" -f ((Get-Item -LiteralPath $zip).Length / 1KB))

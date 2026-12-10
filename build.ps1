# 打包：把扩展目录压成可直接分发的 zip（自动排除测试与临时文件）
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$manifest = Get-Content (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version
$dist = Join-Path $root 'dist'
$zip = Join-Path $dist "immersive-translate-local-$version.zip"

New-Item -ItemType Directory -Force -Path $dist | Out-Null
if (Test-Path -LiteralPath $zip) { throw "此版本的包已存在：$zip" }
$items = @('manifest.json', 'icons', 'src', 'README.md', 'LICENSE') | ForEach-Object { Join-Path $root $_ }
Compress-Archive -LiteralPath $items -DestinationPath $zip -CompressionLevel Optimal

Write-Host "已生成: $zip"
Write-Host ("大小: {0:N0} KB" -f ((Get-Item $zip).Length / 1KB))

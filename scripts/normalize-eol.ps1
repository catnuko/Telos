$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$git = 'C:\Program Files\Git\cmd\git.exe'

# 统一成 LF，避免 Windows 下 Set-Content 造成的 CRLF 污染远端内容
$paths = & $git ls-files
foreach ($p in $paths) {
  $full = Join-Path $root $p
  if (-not (Test-Path -LiteralPath $full)) { continue }
  $bytes = [IO.File]::ReadAllBytes($full)
  if ($bytes -contains 0) { continue }  # 跳过二进制
  $text = [Text.Encoding]::UTF8.GetString($bytes)
  $fixed = $text -replace "`r`n", "`n"
  if ($fixed -ne $text) {
    [IO.File]::WriteAllText($full, $fixed, (New-Object Text.UTF8Encoding($false)))
    Write-Output "normalized: $p"
  }
}

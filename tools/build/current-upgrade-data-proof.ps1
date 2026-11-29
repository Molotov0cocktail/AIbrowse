[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Scope,
  [Parameter(Mandatory)][ValidateSet('before-install','after-install','before-upgrade','after-upgrade','after-first-start','before-uninstall','after-uninstall','after-reinstall','final')][string]$Checkpoint
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$scopePath = [IO.Path]::GetFullPath($Scope)
if ([IO.Path]::GetDirectoryName($scopePath) -ine (Join-Path $repository 'log\stage7-e5') -or
    [IO.Path]::GetFileName($scopePath) -cnotmatch '^product-msi-[a-f0-9]{32}$') { throw '升级数据回执路径无效' }

function Assert-NoLinks([string]$Path) {
  for ($part = $Path; $part; $part = [IO.Path]::GetDirectoryName($part)) {
    if ((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '升级数据路径包含链接' }
  }
}
function Assert-Cold {
  if (@(Get-Process -Name AIbrowse,guardian -ErrorAction SilentlyContinue).Count -ne 0) { throw '已有产品进程，等待正常退出' }
}
$leases = [Collections.Generic.List[object]]::new()
function Fingerprint([string]$Path) {
  Assert-NoLinks $Path
  $handle = [IO.File]::Open($Path, 'Open', 'Read', 'Read')
  $lease = [ordered]@{ path = $Path; handle = $handle; fact = $null }
  $leases.Add($lease)
  $fact = [AIbrowse.Performance.PerformanceJob]::InspectFile($handle)
  if ($fact.Size -lt 1 -or $fact.Size -gt 67108864) { throw '冷态文件超过取证范围' }
  $lease.fact = $fact
  $hash = [Security.Cryptography.SHA256]::Create()
  try { $digest = [Convert]::ToHexString($hash.ComputeHash($handle)).ToLowerInvariant() }
  finally { $hash.Dispose() }
  if ($handle.Position -ne $fact.Size) { throw '冷态文件摘要读取长度变化' }
  [ordered]@{ dev = $fact.Dev; ino = $fact.Ino; bytes = $fact.Size; sha256 = $digest }
}
function Assert-Leases {
  foreach ($lease in $leases) {
    Assert-NoLinks $lease.path
    $current = [IO.File]::Open($lease.path, 'Open', 'Read', 'Read')
    try {
      $now = [AIbrowse.Performance.PerformanceJob]::InspectFile($current)
      foreach ($name in @('Dev', 'Ino', 'Size', 'MtimeNs', 'CtimeNs')) {
        if ($lease.fact.$name -cne $now.$name) { throw '冷态文件发生变化' }
      }
    } finally { $current.Dispose() }
  }
}
function Assert-NoDatabaseWriters([string]$Database) {
  foreach ($suffix in @('-wal', '-shm', '-journal')) {
    if (Test-Path -LiteralPath ($Database + $suffix)) { throw '发现数据库写入伴随文件' }
  }
}

Assert-NoLinks $scopePath
Assert-Cold
$root = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'aibrowse'
Assert-NoLinks $root
Add-Type -Path (Join-Path $repository 'tools/data-qualification/performance-check/PerformanceJob.cs')
$identity = [AIbrowse.Performance.PerformanceJob]::DirectoryIdentity($root)
try {
  $files = [ordered]@{}
  $databases = @('sources\sources.db','research\research.db','watch\watch.db')
  foreach ($relative in $databases) {
    $path = Join-Path $root $relative
    Assert-NoDatabaseWriters $path
    $files[$relative] = Fingerprint $path
  }
  $settings = Join-Path $root 'app-preferences.json'
  $hadSettings = Test-Path -LiteralPath $settings
  $files['app-preferences.json'] = if ($hadSettings) { Fingerprint $settings } else { $null }
  $conversations = Join-Path $root 'conversations'
  $conversationIdentity = [AIbrowse.Performance.PerformanceJob]::DirectoryIdentity($conversations)
  $sessions = @(Get-ChildItem -LiteralPath $conversations -File -Filter '*.json' -Force | Sort-Object Name)
  if ($sessions.Count -gt 128 -or ($sessions.Count -gt 0 -and ($sessions | Measure-Object Length -Sum).Sum -gt 67108864)) {
    throw '会话文件超过冷态取证范围'
  }
  $sessionNames = @($sessions | ForEach-Object Name)
  $sessionEvidence = @(foreach ($session in $sessions) { [ordered]@{ key = $session.Name; fact = (Fingerprint $session.FullName) } })
  $aggregate = [Security.Cryptography.SHA256]::Create()
  try { $sessionDigest = [Convert]::ToHexString($aggregate.ComputeHash([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $sessionEvidence -Depth 6 -Compress)))).ToLowerInvariant() }
  finally { $aggregate.Dispose() }
  Assert-Leases
  $currentSessions = @(Get-ChildItem -LiteralPath $conversations -File -Filter '*.json' -Force | Sort-Object Name | ForEach-Object Name)
  if ($currentSessions.Count -ne $sessions.Count -or ($currentSessions -join "`n") -cne ($sessionNames -join "`n") -or
      $hadSettings -ne (Test-Path -LiteralPath $settings)) { throw '冷态文件集变化' }
  foreach ($relative in $databases) { Assert-NoDatabaseWriters (Join-Path $root $relative) }
  Assert-Cold
  if ($identity -cne [AIbrowse.Performance.PerformanceJob]::DirectoryIdentity($root) -or
      $conversationIdentity -cne [AIbrowse.Performance.PerformanceJob]::DirectoryIdentity($conversations)) { throw '冷态数据目录实体变化' }

  $record = [ordered]@{
    schema = 1; checkpoint = $Checkpoint; utc = [DateTime]::UtcNow.ToString('O'); rootIdentity = $identity
    files = $files; conversations = [ordered]@{ identity = $conversationIdentity; count = $sessions.Count; sha256 = $sessionDigest }
  }
  $bytes = [Text.UTF8Encoding]::new($false).GetBytes((ConvertTo-Json -InputObject $record -Depth 8) + "`n")
  $output = [IO.File]::Open((Join-Path $scopePath ("cold-{0}.json" -f $Checkpoint)), 'CreateNew', 'Write', 'None')
  try { $output.Write($bytes, 0, $bytes.Length); $output.Flush($true) }
  finally { $output.Dispose() }
} finally { foreach ($lease in $leases) { $lease.handle.Dispose() } }
Write-Output ('完成冷态摘要 ' + $Checkpoint)

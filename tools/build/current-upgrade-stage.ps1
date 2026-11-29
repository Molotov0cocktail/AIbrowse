[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Prepare', 'Launch')][string]$Action,
  [Parameter(Mandatory)][string]$Scope,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$ManifestSha256,
  [ValidatePattern('^[a-f0-9]{64}$')][string]$PlanSha256
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Hash-Bytes([byte[]]$Bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
function Save-Receipt([string]$Path, $Value) {
  $bytes = [Text.UTF8Encoding]::new($false).GetBytes((ConvertTo-Json -InputObject $Value -Depth 12) + "`n")
  $stream = [IO.File]::Open($Path, 'CreateNew', 'Write', 'None')
  try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) }
  finally { $stream.Dispose() }
}
function Read-Bound([string]$Path, [string]$Digest) {
  $file = Get-Item -LiteralPath $Path -Force
  if ($file -isnot [IO.FileInfo] -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '当前升级绑定文件无效' }
  $stream = [IO.File]::Open($Path, 'Open', 'Read', 'Read')
  try {
    if ($stream.Length -lt 2 -or $stream.Length -gt 1048576) { throw '当前升级绑定文件超过预算' }
    $bytes = [byte[]]::new([int]$stream.Length)
    $offset = 0
    while ($offset -lt $bytes.Length) {
      $count = $stream.Read($bytes, $offset, $bytes.Length - $offset)
      if ($count -eq 0) { throw '当前升级绑定提前结束' }
      $offset += $count
    }
    if ($stream.ReadByte() -ne -1 -or (Hash-Bytes $bytes) -cne $Digest) { throw '当前升级绑定摘要不符' }
  } finally { $stream.Dispose() }
  [Text.UTF8Encoding]::new($false, $true).GetString($bytes) | ConvertFrom-Json
}

$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$scopePath = [IO.Path]::GetFullPath($Scope)
$scopeName = [IO.Path]::GetFileName($scopePath)
if ($scopeName -cnotmatch '^product-msi-[a-f0-9]{32}$' -or
    [IO.Path]::GetDirectoryName($scopePath) -ine (Join-Path $repository 'log\stage7-e5')) {
  throw '当前升级证据目录无效'
}
for ($path = $scopePath; $path; $path = [IO.Path]::GetDirectoryName($path)) {
  if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '当前升级证据目录包含链接' }
}
$pair = Read-Bound (Join-Path $scopePath 'manifest.json') $ManifestSha256
if ($pair.schema -ne 1 -or $pair.readOnlyCurrentPair -ne $true -or $pair.scopeId -cne $scopeName -or
    $pair.identity -cne '69F81EEA-69A7-4E92-A794-B882158DE0D9' -or $pair.packages.Count -ne 2) {
  throw '当前升级选包清单无效'
}
$sourcePins = @(
  @{ role = 'reference'; root = 'output'; version = '0.1.18'; product = '{F49CFC68-2EC6-4057-9876-450CE7288DB4}'; exe = '4546942ca4b85a5c5226bb341c7ba2d03535483b2ce5d9adcfa104b552aad030'; msi = '313d4f3480bb51ec54b664ff5b2fbf6372c84e9b5bd21c949d5d7d8a8ba97da8' },
  @{ role = 'candidate'; root = '.local-dev/rc19-latency-boundary-ade41deb/release'; version = '0.1.19'; product = '{490111BC-A6DB-411D-BC86-E6CA144ADBBB}'; exe = '38fca6570c5ad145e6cd1d21bd72a89bb53be05dadb12075d21486952e0e6db9'; msi = '44d495d94a90ee6fae94411c81f1350084a67fbe2e84e6def7df91f299401edb' }
)
$files = @(foreach ($pin in $sourcePins) {
  $matched = @($pair.packages | Where-Object name -CEQ $pin.role)
  if ($matched.Count -ne 1 -or $matched[0].version -cne $pin.version -or $matched[0].product -cne $pin.product) {
    throw '当前升级源包错绑'
  }
  foreach ($kind in @('exe', 'msi')) {
    $path = [IO.Path]::GetFullPath((Join-Path $repository ("{0}/AIbrowse-{1}-win-x64-internal.{2}" -f $pin.root, $pin.version, $kind)))
    $entry = $matched[0].artifacts.$kind
    $file = Get-Item -LiteralPath $path -Force
    if ($entry.path -ine $path -or $entry.sha256 -cne $pin[$kind] -or $entry.bytes -ne $file.Length -or
        $file.Length -lt 1 -or $file.Length -gt 536870912 -or $file -isnot [IO.FileInfo] -or
        ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() -cne $pin[$kind]) {
      throw '当前升级源包字节不符'
    }
    [ordered]@{ name = "$($pin.role).$kind"; source = $path; bytes = $file.Length; sha256 = $pin[$kind] }
  }
})

$stage = {
  param([string]$Encoded)
  $ErrorActionPreference = 'Stop'
  Set-StrictMode -Version Latest
  $payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Encoded)) | ConvertFrom-Json
  $programFiles = [Environment]::GetFolderPath('ProgramFiles')
  $directory = Join-Path $programFiles ('AIbrowse Upgrade Review ' + $payload.id)
  $trusted = @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
  function No-Links([string]$Path) {
    for ($name = $Path; $name; $name = [IO.Path]::GetDirectoryName($name)) {
      if ((Get-Item -LiteralPath $name -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '保护暂存路径包含链接' }
    }
  }
  function Assert-Protected([string]$Path) {
    No-Links $Path
    $acl = Get-Acl -LiteralPath $Path
    $rights = [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor
      [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor
      [Security.AccessControl.FileSystemRights]::TakeOwnership
    if ($trusted -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) { throw '保护暂存所有者无效' }
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
      if (($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and
          $rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $rights) -ne 0 -and
          $trusted -notcontains $rule.IdentityReference.Value) { throw '保护暂存允许非管理员写入' }
    }
  }
  Assert-Protected $programFiles
  if ($payload.id -cnotmatch '^[a-f0-9]{32}$' -or (Test-Path -LiteralPath $directory)) { throw '保护暂存目录无效或已存在' }
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
  foreach ($sid in @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-32-545')) {
    $grant = if ($sid -eq 'S-1-5-32-545') { 'ReadAndExecute' } else { 'FullControl' }
    $rule = [Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid), $grant, 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
  }
  [void][IO.Directory]::CreateDirectory($directory, $acl)
  Assert-Protected $directory
  foreach ($file in $payload.files) {
    if ($file.name -cnotmatch '^(reference|candidate)\.(exe|msi)$') { throw '保护副本名称无效' }
    No-Links $file.source
    $source = [IO.File]::Open($file.source, 'Open', 'Read', 'Read')
    try {
      if ($source.Length -ne $file.bytes -or $source.Length -gt 536870912) { throw '保护暂存来源长度变化' }
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $observed = [BitConverter]::ToString($sha.ComputeHash($source)).Replace('-', '').ToLowerInvariant() }
      finally { $sha.Dispose() }
      if ($observed -cne $file.sha256) { throw '保护暂存来源摘要变化' }
      $source.Position = 0
      $target = Join-Path $directory $file.name
      $dest = [IO.File]::Open($target, 'CreateNew', 'Write', 'None')
      try { $source.CopyTo($dest); $dest.Flush($true) }
      finally { $dest.Dispose() }
      Assert-Protected $target
      if ((Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant() -cne $file.sha256) { throw '保护副本摘要变化' }
    } finally { $source.Dispose() }
  }
  $receipt = [Text.UTF8Encoding]::new($false).GetBytes((ConvertTo-Json -InputObject $payload -Depth 8) + "`n")
  $record = [IO.File]::Open((Join-Path $directory 'stage-result.json'), 'CreateNew', 'Write', 'None')
  try { $record.Write($receipt, 0, $receipt.Length); $record.Flush($true) }
  finally { $record.Dispose() }
}

$manifest = [ordered]@{ id = $scopeName.Substring(12); manifestSha256 = $ManifestSha256; files = $files; installExecuted = $false }
$transport = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $manifest -Depth 8 -Compress)))
$command = '& {' + $stage.ToString() + "} '$transport'"
$commandBytes = [Text.Encoding]::Unicode.GetBytes($command)
$encoded = [Convert]::ToBase64String($commandBytes)
$planPath = Join-Path $scopePath 'protected-stage-plan.json'
$plan = [ordered]@{ manifestSha256 = $ManifestSha256; commandSha256 = (Hash-Bytes $commandBytes); files = $files }
if ($Action -eq 'Prepare') {
  if ($PlanSha256) { throw '准备入口不接受旧计划摘要' }
  Save-Receipt $planPath $plan
  (Get-FileHash -LiteralPath $planPath).Hash.ToLowerInvariant()
  return
}

if (!$PlanSha256) { throw '保护暂存必须先绑定已核计划' }
$reviewed = Read-Bound $planPath $PlanSha256
if ($reviewed.manifestSha256 -cne $ManifestSha256 -or $reviewed.commandSha256 -cne $plan.commandSha256) { throw '保护暂存执行计划变化' }
$systemPowerShell = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe'
Save-Receipt (Join-Path $scopePath 'protected-stage-claim.json') $plan
$process = Start-Process -FilePath $systemPowerShell -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded) -Verb RunAs -WindowStyle Hidden -PassThru
try {
  $created = $process.StartTime.ToUniversalTime().ToString('O')
  if (!$process.WaitForExit(180000)) { throw '保护暂存超过180秒，保留原进程和证据' }
  Save-Receipt (Join-Path $scopePath 'protected-stage-exit.json') ([ordered]@{ pid = $process.Id; createdUtc = $created; exit = $process.ExitCode; installExecuted = $false })
  if ($process.ExitCode -ne 0) { throw '保护暂存进程失败' }
  $protected = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) ('AIbrowse Upgrade Review ' + $manifest.id)
  if (!(Test-Path -LiteralPath (Join-Path $protected 'stage-result.json') -PathType Leaf)) { throw '保护暂存回执缺失' }
} finally { $process.Dispose() }

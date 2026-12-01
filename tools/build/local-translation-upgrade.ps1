[CmdletBinding()]
param([Parameter(Mandatory)][string]$Scope, [switch]$UseInstaller)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$scopePath = [IO.Path]::GetFullPath($Scope)
$scopeName = [IO.Path]::GetFileName($scopePath)
if ([IO.Path]::GetDirectoryName($scopePath) -ine (Join-Path $repo 'log\stage7-e5') -or
    $scopeName -cnotmatch '^product-msi-[a-f0-9]{32}$' -or
    !(Test-Path -LiteralPath (Join-Path $scopePath 'cold-before-install.json') -PathType Leaf)) {
  throw '需要本场首次冷态证据'
}
if (@(Get-Process -Name AIbrowse,guardian -ErrorAction SilentlyContinue).Count -ne 0) {
  throw '安装前须退出正在运行的 AIbrowse'
}

$project = 'D:\AIbrowse'
$files = @(
  @{ source = Join-Path $project 'output\AIbrowse-0.1.19-win-x64-internal.msi'; name = 'reference.msi'; bytes = 121102336
     sha256 = '44d495d94a90ee6fae94411c81f1350084a67fbe2e84e6def7df91f299401edb' },
  @{ source = Join-Path $repo 'release\AIbrowse-0.1.20-win-x64-internal.msi'; name = 'candidate.msi'; bytes = 121114624
     sha256 = '6a8b8b2a18ddda928e28f624b00b39bfbcc4d70a4ac11ea19d1e3a4b7f6bf62f' }
)
if ($UseInstaller) {
  $files = @(@{ source = Join-Path $repo 'release\AIbrowse-0.1.20-win-x64-internal.exe'; name = 'candidate.exe'; bytes = 121105476
    sha256 = 'a055a909fe6d9909fbfbe6a93f335374dffa3b7946732949fc1a8cdb499fd7f7' })
}
$plan = [ordered]@{ id = $scopeName.Substring('product-msi-'.Length); files = $files; installer = [bool]$UseInstaller }
$helper = {
  param([string]$Plan)
  $ErrorActionPreference = 'Stop'
  Set-StrictMode -Version Latest
  $inputPlan = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Plan)) | ConvertFrom-Json
  if ($inputPlan.id -cnotmatch '^[a-f0-9]{32}$') { throw '保护暂存身份无效' }
  $programFiles = [Environment]::GetFolderPath('ProgramFiles')
  $stage = Join-Path $programFiles ('AIbrowse Upgrade Review ' + $inputPlan.id)
  $trusted = @('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
  function Assert-NoLinks([string]$Path) {
    for ($part = $Path; $part; $part = [IO.Path]::GetDirectoryName($part)) {
      if ((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw '升级路径包含链接'
      }
    }
  }
  function Assert-Protected([string]$Path) {
    Assert-NoLinks $Path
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
  function Record([string]$Name, $Value) {
    $content = [Text.UTF8Encoding]::new($false).GetBytes((ConvertTo-Json -InputObject $Value -Depth 5) + "`n")
    $file = [IO.File]::Open((Join-Path $stage $Name), 'CreateNew', 'Write', 'None')
    try { $file.Write($content, 0, $content.Length); $file.Flush($true) } finally { $file.Dispose() }
  }
  Assert-Protected $programFiles
  if (Test-Path -LiteralPath $stage) { throw '升级保护目录已存在' }
  $security = [Security.AccessControl.DirectorySecurity]::new()
  $security.SetAccessRuleProtection($true, $false)
  $security.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
  foreach ($sid in @('S-1-5-18','S-1-5-32-544','S-1-5-32-545')) {
    $access = if ($sid -eq 'S-1-5-32-545') { 'ReadAndExecute' } else { 'FullControl' }
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
      [Security.Principal.SecurityIdentifier]::new($sid), $access, 'ContainerInherit,ObjectInherit', 'None', 'Allow'
    ))
  }
  [void][IO.Directory]::CreateDirectory($stage, $security)
  Assert-Protected $stage

  try {
    foreach ($file in $inputPlan.files) {
      $allowedName = if ($inputPlan.installer) { '^candidate\.exe$' } else { '^(reference|candidate)\.msi$' }
      if ($file.name -cnotmatch $allowedName) { throw '暂存包名称无效' }
      Assert-NoLinks $file.source
      $target = Join-Path $stage $file.name
      $source = [IO.File]::Open($file.source, 'Open', 'Read', 'Read')
      try {
        if ($source.Length -ne $file.bytes) { throw '安装包尺寸变化' }
        $destination = [IO.File]::Open($target, 'CreateNew', 'Write', 'None')
        try { $source.CopyTo($destination); $destination.Flush($true) } finally { $destination.Dispose() }
      } finally { $source.Dispose() }
      Assert-Protected $target
      if ((Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant() -cne $file.sha256) {
        throw '保护副本摘要不匹配'
      }
    }
    $uninstall = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\'
    $reference = $uninstall + '{490111BC-A6DB-411D-BC86-E6CA144ADBBB}'
    $candidate = $uninstall + '{D1215A45-3F0B-4081-9367-E896FC1A560F}'
    $exe = Join-Path $programFiles 'AIbrowse\AIbrowse.exe'
    $installer = Join-Path ([Environment]::GetFolderPath('System')) 'msiexec.exe'
    function Install([string]$Role) {
      $package = Join-Path $stage ($Role + '.msi')
      $log = Join-Path $stage ($Role + '-msi.log')
      $process = Start-Process -FilePath $installer -ArgumentList "/i `"$package`" /qn /norestart /L*v `"$log`"" -WindowStyle Hidden -PassThru
      try {
        if (!$process.WaitForExit(180000)) { throw '安装事务超时，保留原进程' }
        Record ($Role + '-exit.json') ([ordered]@{ role = $Role; pid = $process.Id; exitCode = $process.ExitCode })
        if ($process.ExitCode -ne 0) { throw ('Windows Installer 退出码 ' + $process.ExitCode) }
      } finally { $process.Dispose() }
    }
    if (@(Get-Process -Name AIbrowse,guardian -ErrorAction SilentlyContinue).Count -ne 0) {
      throw '安装事务启动前发现产品进程'
    }
    if (Test-Path -LiteralPath $candidate) { throw '候选版本已经注册，需核对现状' }
    if (!(Test-Path -LiteralPath $reference)) {
      if ($inputPlan.installer) { throw 'EXE 升级要求参考版已经安装' }
      if (Test-Path -LiteralPath (Split-Path -Parent $exe)) { throw '安装目录存在未知内容' }
      Install 'reference'
    }
    if (!(Test-Path -LiteralPath $reference) -or !(Test-Path -LiteralPath $exe -PathType Leaf)) {
      throw '参考版注册或入口缺失'
    }
    if ($inputPlan.installer) {
      $package = Join-Path $stage 'candidate.exe'
      $child = Start-Process -FilePath $package -ArgumentList '/S' -WorkingDirectory $stage -WindowStyle Hidden -PassThru
      try {
        if (!$child.WaitForExit(180000)) { throw 'EXE 升级事务超时，保留原进程' }
        Record 'candidate-exe-exit.json' ([ordered]@{ pid = $child.Id; exitCode = $child.ExitCode })
        if ($child.ExitCode -ne 0) { throw ('EXE 安装器退出码 ' + $child.ExitCode) }
      } finally { $child.Dispose() }
    } else {
      Install 'candidate'
    }
    if (!(Test-Path -LiteralPath $candidate) -or (Test-Path -LiteralPath $reference) -or
        !(Test-Path -LiteralPath $exe -PathType Leaf)) { throw '升级结果注册或入口不符' }
    Record 'upgrade-result.json' ([ordered]@{ status = 'upgraded'; version = '0.1.20'; id = $inputPlan.id })
    exit 0
  } catch {
    Record 'upgrade-error.json' ([ordered]@{ status = 'failed'; message = $_.Exception.Message })
    exit 1
  }
}

$planText = ConvertTo-Json -InputObject $plan -Depth 6 -Compress
$plan64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($planText))
$command = '& {' + $helper.ToString() + "} '$plan64'"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
[IO.File]::WriteAllText((Join-Path $scopePath 'local-install-plan.json'), $planText)
$systemPowerShell = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe'
$process = Start-Process -FilePath $systemPowerShell -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded) -Verb RunAs -WindowStyle Hidden -PassThru
try {
  if (!$process.WaitForExit(375000)) { throw '升级助手超时，保留原进程' }
  $protected = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) ('AIbrowse Upgrade Review ' + $plan.id)
  [PSCustomObject]@{ ExitCode = $process.ExitCode; Evidence = $protected } | ConvertTo-Json
  if ($process.ExitCode -ne 0) { throw '本机升级失败，请检查保护目录回执' }
} finally { $process.Dispose() }

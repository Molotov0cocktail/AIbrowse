[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Scope,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$ManifestSha256,
  [Parameter(Mandatory)][ValidateSet('install','upgrade','running-reject','uninstall','reinstall','final-uninstall')][string]$Step,
  [switch]$ReviewExistingReject
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$scopePath = [IO.Path]::GetFullPath($Scope)
$scopeName = [IO.Path]::GetFileName($scopePath)
if ($scopeName -cnotmatch '^product-msi-[a-f0-9]{32}$' -or
    [IO.Path]::GetDirectoryName($scopePath) -ine (Join-Path $repository 'log\stage7-e5')) { throw '当前事务证据目录无效' }
function No-Links([string]$Path) {
  for ($name = $Path; $name; $name = [IO.Path]::GetDirectoryName($name)) {
    if ((Get-Item -LiteralPath $name -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '当前事务路径包含链接' }
  }
}
function Read-Receipt([string]$Path, [string]$ExpectedHash = '') {
  No-Links $Path
  $bytes = $null
  $stream = [IO.File]::Open($Path, 'Open', 'Read', 'Read')
  try {
    if ($stream.Length -lt 2 -or $stream.Length -gt 1048576) { throw '当前事务回执超过预算' }
    $bytes = [byte[]]::new([int]$stream.Length)
    $stream.ReadExactly($bytes)
    if ($stream.ReadByte() -ne -1) { throw '当前事务回执读取不完整' }
  } finally { $stream.Dispose() }
  if ($ExpectedHash -and [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant() -cne $ExpectedHash) {
    throw '当前事务回执摘要变化'
  }
  [Text.UTF8Encoding]::new($false, $true).GetString($bytes) | ConvertFrom-Json -DateKind String
}
function Save-Receipt([string]$Name, $Value) {
  $bytes = [Text.UTF8Encoding]::new($false).GetBytes((ConvertTo-Json -InputObject $Value -Depth 20) + "`n")
  $stream = [IO.File]::Open((Join-Path $scopePath $Name), 'CreateNew', 'Write', 'None')
  try { $stream.Write($bytes); $stream.Flush($true) }
  finally { $stream.Dispose() }
}
function Protected([string]$Path) {
  No-Links $Path
  $acl = Get-Acl -LiteralPath $Path
  $trusted = @('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
  $writes = [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor
    [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor
    [Security.AccessControl.FileSystemRights]::TakeOwnership
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw '当前事务保护路径所有者无效' }
  foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if (($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and
        $rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $writes) -ne 0 -and
        $rule.IdentityReference.Value -notin $trusted) { throw '当前事务保护路径允许非管理员写入' }
  }
}

No-Links $scopePath
$manifest = Read-Receipt (Join-Path $scopePath 'manifest.json') $ManifestSha256
if ($manifest.schema -ne 1 -or $manifest.scopeId -cne $scopeName -or $manifest.readOnlyCurrentPair -ne $true -or
    $manifest.identity -cne '69F81EEA-69A7-4E92-A794-B882158DE0D9' -or $manifest.packages.Count -ne 2) { throw '当前事务绑定无效' }
$programFiles = [Environment]::GetFolderPath('ProgramFiles')
$installPath = Join-Path $programFiles 'AIbrowse'
$protected = Join-Path $programFiles ('AIbrowse Upgrade Review ' + $scopeName.Substring(12))
Protected $programFiles
Protected $protected
Protected (Join-Path $protected 'stage-result.json')
$stage = Read-Receipt (Join-Path $protected 'stage-result.json')
if ($stage.id -cne $scopeName.Substring(12) -or $stage.manifestSha256 -cne $ManifestSha256 -or $stage.installExecuted -ne $false) { throw '保护暂存回执错绑' }

$steps = @('install','upgrade','running-reject','uninstall','reinstall','final-uninstall')
$ordinal = [Array]::IndexOf($steps, $Step) + 1
if ($ordinal -lt 1) { throw '当前事务步骤不规范' }
if ($ReviewExistingReject -and $Step -cne 'running-reject') { throw '回放只用于现有运行拒绝' }
for ($i = 0; $i -lt $ordinal - 1; $i++) {
  $prior = Read-Receipt (Join-Path $scopePath ("transaction-{0}-pass.json" -f $steps[$i]))
  if ($prior.step -cne $steps[$i] -or $prior.ordinal -ne ($i + 1) -or $prior.manifestSha256 -cne $ManifestSha256) { throw '当前事务前置回执错绑' }
}
$active = @(Get-Process -Name AIbrowse,guardian -ErrorAction SilentlyContinue)
if ($Step -eq 'running-reject') {
  Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class CurrentUpgradeProcessToken {
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetTokenInformation(IntPtr token,int kind,out int value,int bytes,out int returned);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    public static bool Elevated(IntPtr process) {
        if(!OpenProcessToken(process,8,out IntPtr token))throw new Win32Exception(Marshal.GetLastWin32Error());
        try { if(!GetTokenInformation(token,20,out int value,4,out int bytes)||bytes!=4)throw new Win32Exception(Marshal.GetLastWin32Error());return value!=0; }
        finally { CloseHandle(token); }
    }
}
'@
  $known = Read-Receipt (Join-Path $scopePath 'installed-0.1.19-process.json')
  $program = Join-Path $installPath 'AIbrowse.exe'
  $guardian = Join-Path $installPath 'resources\lifecycle-guardian\guardian.exe'
  $main = @($active | Where-Object { $_.Path -ieq $program -and $_.MainWindowHandle -ne 0 })
  if ($main.Count -ne 1 -or $known.pid -ne $main[0].Id -or $known.version -cne '0.1.19' -or
      $known.createdUtc -cne $main[0].StartTime.ToUniversalTime().ToString('o')) { throw '卸载拒绝需要唯一实际安装版主窗口' }
  foreach ($worker in $active) {
    if ($worker.Path -ine $program -and $worker.Path -ine $guardian) { throw '存在其它来源的程序进程' }
    if ([CurrentUpgradeProcessToken]::Elevated($worker.Handle)) { throw '卸载拒绝要求普通权限安装版进程' }
  }
} elseif ($active.Count -ne 0) { throw '安装操作需等待应用/guardian正常退出' }
if ($Step -in @('install','upgrade')) {
  $checkpoint = if ($Step -eq 'install') { 'before-install' } else { 'before-upgrade' }
  $cold = Read-Receipt (Join-Path $scopePath ("cold-$checkpoint.json"))
  if ($cold.schema -ne 1 -or $cold.checkpoint -cne $checkpoint) { throw '当前事务缺少冷态回执' }
}

function Snapshot {
  $runner = Join-Path $PSScriptRoot 'product-msi-matrix.ps1'
  $observed = & (Join-Path $PSHOME 'pwsh.exe') -NoProfile -File $runner -Action Snapshot -Scope $scopePath -ManifestSha256 $ManifestSha256 -RunnerSha256 $manifest.runnerSha256
  if ($LASTEXITCODE -ne 0 -or !$observed) { throw '安装机器只读快照失败' }
  ($observed -join "`n") | ConvertFrom-Json
}
function Assert-Installed($State, [string]$Role) {
  if (!$Role) {
    if ($State.related.Count -ne 0 -or $State.files.Count -ne 0 -or $State.shortcuts.Count -ne 0 -or
        @($State.products | Where-Object { $_.cache.status -ne 1605 -or $null -ne $_.locator }).Count -ne 0) { throw '机器仍有安装登记、文件或快捷方式' }
    return
  }
  $package = @($manifest.packages | Where-Object name -CEQ $Role)[0]
  $product = @($State.products | Where-Object name -CEQ $Role)[0]
  if ($State.related.Count -ne 1 -or $State.related[0] -cne $package.product -or $product.location.status -ne 0 -or
      $product.cache.status -ne 0 -or $product.cacheHash -cne $package.artifacts.msi.sha256 -or
      $product.location.value.TrimEnd('\') -ine $installPath -or !$product.locator -or
      $product.locator.TrimEnd('\') -ine $installPath -or $product.version.value -cne $package.version -or
      $State.files.Count -ne $package.files.Count -or $State.shortcuts.Count -ne 2) { throw '当前已安装包身份不符' }
  foreach ($file in $package.files) {
    $installed = @($State.files | Where-Object path -CEQ $file.path)
    $component = @($product.components | Where-Object path -CEQ $file.path)
    if ($installed.Count -ne 1 -or $installed[0].sha256 -cne $file.sha256 -or $installed[0].bytes -ne $file.bytes -or
        $component.Count -ne 1 -or $component[0].state -ne 3 -or
        $component[0].actual -ine (Join-Path $installPath $file.path)) { throw '当前已安装组件或文件不符' }
  }
  foreach ($shortcut in $State.shortcuts) {
    if ($shortcut.target -ine (Join-Path $installPath 'AIbrowse.exe') -or $shortcut.arguments -ne '' -or
        $shortcut.advertisedStatus -eq 0) { throw '当前安装快捷方式不符' }
  }
}
function Record-Rejection($Before, $After, $Exit, [string]$TargetLog) {
  if ($Exit.exited -ne $true -or $Exit.actual -ne 1603 -or $Exit.durationMs -lt 0 -or $Exit.durationMs -gt 180000) {
    throw '运行拒绝原生退出不符'
  }
  if ((ConvertTo-Json $Before -Depth 20 -Compress) -cne (ConvertTo-Json $After -Depth 20 -Compress)) { throw '运行拒绝后的机器状态变化' }
  $stillRunning = Get-Process -Id $known.pid
  if ($stillRunning.Path -ine $program -or $stillRunning.StartTime.ToUniversalTime().ToString('o') -cne $known.createdUtc -or
      [CurrentUpgradeProcessToken]::Elevated($stillRunning.Handle)) { throw '运行拒绝后主进程身份变化' }
  No-Links $TargetLog
  $logInfo = Get-Item -LiteralPath $TargetLog
  if ($logInfo -isnot [IO.FileInfo] -or $logInfo.Length -lt 1 -or $logInfo.Length -gt 8388608) { throw '运行拒绝日志超过范围' }
  $logText = Get-Content -LiteralPath $TargetLog -Raw
  $reason = if ($logText.Contains('Doing action: CheckRemove') -and
      $logText.Contains('CustomAction CheckRemove returned actual error code 2') -and
      $logText.Contains("Machine policy value 'DisableRollback' is 0") -and
      $logText.Contains("User policy value 'DisableRollback' is 0") -and
      $logText -cnotmatch 'Doing action: (InstallInitialize|RemoveFiles|RemoveExistingProducts)\b') { 'CheckRemove' }
    elseif ($logText.Contains('Doing action: RejectInUse') -and $logText.Contains('文件正被使用，安装事务已取消。请正常退出应用后重试。')) { 'RejectInUse' }
    else { throw '运行拒绝未证明由安装器保护产生' }
  Save-Receipt 'running-reject-reason.json' ([ordered]@{ action = $reason; nativeLogSha256 = (Get-FileHash -LiteralPath $TargetLog).Hash.ToLowerInvariant(); pid = $known.pid; fromExistingRun = [bool]$ReviewExistingReject })
}
if ($ReviewExistingReject) {
  $claim = Read-Receipt (Join-Path $scopePath 'transaction-running-reject-claim.json')
  if ($claim.manifestSha256 -cne $ManifestSha256 -or $claim.step -cne $Step -or $claim.ordinal -ne $ordinal -or
      $claim.productCode -cne '{490111BC-A6DB-411D-BC86-E6CA144ADBBB}') { throw '运行拒绝原认领错绑' }
  $pastBefore = Read-Receipt (Join-Path $scopePath 'transaction-running-reject-before.json')
  $pastAfter = Read-Receipt (Join-Path $scopePath 'transaction-running-reject-after.json')
  $pastExit = Read-Receipt (Join-Path $scopePath 'transaction-running-reject-exit.json')
  Assert-Installed $pastBefore 'candidate'
  Assert-Installed $pastAfter 'candidate'
  $current = Snapshot
  if ((ConvertTo-Json $current -Depth 20 -Compress) -cne (ConvertTo-Json $pastAfter -Depth 20 -Compress)) {
    throw '原运行拒绝时的安装状态已改变'
  }
  Record-Rejection $pastBefore $pastAfter $pastExit (Join-Path $protected 'running-reject-msi.log')
  Save-Receipt 'transaction-running-reject-pass.json' ([ordered]@{ ordinal = $ordinal; step = $Step; manifestSha256 = $ManifestSha256; machineState = 'PASS'; fromExistingRun = $true })
  Write-Output '一次真实运行拒绝证据已只读复核'
  return
}
$before = Snapshot
$beforeRole = switch ($Step) { 'install' { '' }; 'upgrade' { 'reference' }; 'reinstall' { '' }; default { 'candidate' } }
Assert-Installed $before $beforeRole
if ($Step -eq 'install' -and (Test-Path -LiteralPath $installPath)) { throw '首装安装根已有内容' }
Save-Receipt "transaction-$Step-before.json" $before

$isInstaller = $Step -in @('install','upgrade','reinstall')
$role = if ($Step -eq 'install') { 'reference' } else { 'candidate' }
$package = @($manifest.packages | Where-Object name -CEQ $role)[0]
foreach ($kind in @('exe','msi')) {
  $path = Join-Path $protected ("$role.$kind")
  Protected $path
  $evidence = @($stage.files | Where-Object name -CEQ "$role.$kind")
  if ($evidence.Count -ne 1 -or $evidence[0].sha256 -cne $package.artifacts.$kind.sha256 -or
      (Get-Item -LiteralPath $path).Length -ne $evidence[0].bytes -or
      (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() -cne $evidence[0].sha256) { throw '受保护当前原生制品变化' }
}
$processArguments = @{ Verb = 'RunAs'; WorkingDirectory = $protected; PassThru = $true }
if ($isInstaller) { $processArguments.FilePath = Join-Path $protected ("$role.exe") }
else {
  if ($package.product -cne '{490111BC-A6DB-411D-BC86-E6CA144ADBBB}') { throw '卸载产品身份不符' }
  $processArguments.FilePath = Join-Path ([Environment]::GetFolderPath('System')) 'msiexec.exe'
  Protected $processArguments.FilePath
  $targetLog = Join-Path $protected ("$Step-msi.log")
  if (Test-Path -LiteralPath $targetLog) { throw '原生事务日志已存在' }
  $processArguments.ArgumentList = '/x ' + $package.product + ' /qn /norestart ALLUSERS=1 MSIINSTALLPERUSER="" REBOOT=ReallySuppress MSIRESTARTMANAGERCONTROL=Disable MSIDISABLERMRESTART=1 /l*vx "' + $targetLog + '"'
  $processArguments.WindowStyle = 'Hidden'
}
$expectedExit = if ($Step -eq 'running-reject') { 1603 } else { 0 }
Save-Receipt "transaction-$Step-claim.json" ([ordered]@{ ordinal = $ordinal; manifestSha256 = $ManifestSha256; step = $Step; productCode = $package.product; expectedExit = $expectedExit })
$stopwatch = [Diagnostics.Stopwatch]::StartNew()
$process = Start-Process @processArguments
try {
  $created = $process.StartTime.ToUniversalTime().ToString('O')
  $exited = $process.WaitForExit([Math]::Max(0, 180000 - [int]$stopwatch.ElapsedMilliseconds))
  $time = $stopwatch.ElapsedMilliseconds
  $exitReceipt = [ordered]@{ pid = $process.Id; createdUtc = $created; exited = $exited; actual = $(if ($exited) { $process.ExitCode } else { $null }); expected = $expectedExit; durationMs = $time }
  Save-Receipt "transaction-$Step-exit.json" $exitReceipt
  if (!$exited -or $time -gt 180000 -or $process.ExitCode -ne $expectedExit) { throw '实际安装事务超时或退出码不符' }
} finally { $process.Dispose() }
$after = Snapshot
Save-Receipt "transaction-$Step-after.json" $after
$afterRole = switch ($Step) { 'install' { 'reference' }; 'uninstall' { '' }; 'final-uninstall' { '' }; default { 'candidate' } }
Assert-Installed $after $afterRole
if ($Step -eq 'running-reject') { Record-Rejection $before $after $exitReceipt $targetLog }
Save-Receipt "transaction-$Step-pass.json" ([ordered]@{ ordinal = $ordinal; step = $Step; manifestSha256 = $ManifestSha256; machineState = 'PASS' })
Write-Output ('原生机器事务通过 ' + $Step)

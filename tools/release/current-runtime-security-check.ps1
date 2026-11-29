[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$PackageRoot,
  [Parameter(Mandatory)][string]$FinalSourceManifest,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$FinalSourceManifestSHA,
  [Parameter(Mandatory)][string]$Scope,
  [ValidateSet('both','content-tamper','loose-app-tamper')][string]$Scenario = 'both'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$scopeParent = Join-Path $repository 'log\stage7-e1'
if ([IO.Path]::GetDirectoryName($Scope) -cne $scopeParent -or
  [IO.Path]::GetFileName($Scope) -cnotmatch '^current-runtime-security-[a-f0-9]{32}$' -or
  (Test-Path -LiteralPath $Scope)) { throw '必须使用空闲的测试范围' }
if ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '必须使用普通权限' }
if (@(Get-Process -Name AIbrowse, guardian -ErrorAction SilentlyContinue).Count -ne 0) {
  throw '既有应用或guardian尚未退休，禁止启动'
}
function Hash-File([string]$Path) {
  (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Write-NewJson([string]$Path, $Value) {
  $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
  try {
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($Value | ConvertTo-Json -Depth 12))
    $stream.Write($bytes); $stream.Flush($true)
  } finally { $stream.Dispose() }
}
function Assert-Tree([string]$Directory, $Files) {
  if (@(Get-ChildItem -LiteralPath $Directory -Recurse -File -Force).Count -ne $Files.Count) {
    throw '载荷文件数改变'
  }
  foreach ($entry in $Files) {
    $path = Join-Path $Directory $entry.path
    $parent = [IO.Path]::GetDirectoryName($path)
    while ($parent.Length -ge $Directory.Length) {
      if (((Get-Item -LiteralPath $parent).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw '载荷祖先含重解析点'
      }
      if ($parent -ieq $Directory) { break }
      $parent = [IO.Path]::GetDirectoryName($parent)
    }
    $item = Get-Item -LiteralPath $path
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
      $item.Length -ne $entry.bytes -or (Hash-File $path) -cne $entry.sha256) {
      throw '载荷字节改变'
    }
  }
}
$saved = @{}
$results = @()
$leases = [Collections.Generic.List[IDisposable]]::new()
try {
foreach ($setting in @(Get-ChildItem Env:)) {
  if ($setting.Name -match '^(AIBROWSE_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)') {
    $saved[$setting.Name] = $setting.Value
    [Environment]::SetEnvironmentVariable($setting.Name, $null, 'Process')
  }
}
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$sourceFiles = @(
  (Join-Path $PSScriptRoot 'current-runtime-security-check.ts'),
  $PSCommandPath,
  (Join-Path $PSScriptRoot 'final-runtime-security-check.ts'),
  (Join-Path $PSScriptRoot 'package-policy.ts'),
  (Join-Path $PSScriptRoot 'build-provenance.ts'),
  (Join-Path $PSScriptRoot 'installer-provenance.ts'),
  (Join-Path $repository 'tools\build\msi-build.ts'),
  (Join-Path $repository 'tools\build\msi-authoring.ts'),
  (Join-Path $repository 'package-lock.json'),
  (Join-Path $PSScriptRoot 'current-runtime-security-stdio.ps1'),
  (Join-Path $repository 'tools\release-profile\JobProcess.cs'),
  (Join-Path $repository 'tools\release-profile\ProfileIsolation.cs')
)
$toolHashes = @($sourceFiles | ForEach-Object { @{ path = $_; sha256 = Hash-File $_ } })
$preparedHash = & $node --experimental-strip-types $sourceFiles[0] $PackageRoot $FinalSourceManifest $FinalSourceManifestSHA $Scope
if ($LASTEXITCODE -ne 0 -or $preparedHash -cnotmatch '^[a-f0-9]{64}$') { throw '隔离夹具准备失败' }
$preparedPath = Join-Path $Scope 'prepared.json'
if ((Hash-File $preparedPath) -cne $preparedHash) { throw '准备回执改变' }
$prepared = Get-Content -LiteralPath $preparedPath -Raw | ConvertFrom-Json -Depth 20
if ($prepared.packageRoot -cne $PackageRoot -or $prepared.scope -cne $Scope -or
  $prepared.manifestSha -cne $FinalSourceManifestSHA -or $prepared.launchBudgetMs -ne 6000 -or
  ($prepared.fixtures.scene -join ',') -cne 'content-tamper,loose-app-tamper') { throw '准备范围错绑' }
Add-Type -Path $sourceFiles[-2], $sourceFiles[-1]
  $drive = [IO.Path]::GetPathRoot($Scope)
  $directory = $drive
  $leases.Add([AIbrowse.ReleaseProfile.DirectoryLease]::new($directory, $false))
  foreach ($part in $Scope.Substring($drive.Length).Split([IO.Path]::DirectorySeparatorChar)) {
    $directory = Join-Path $directory $part
    $leases.Add([AIbrowse.ReleaseProfile.DirectoryLease]::new($directory, $false))
  }
  foreach ($fixture in $prepared.fixtures) {
    $scene = $fixture.scene
    if ($Scenario -cne 'both' -and $Scenario -cne $scene) { continue }
    $caseRoot = Join-Path $Scope $scene
    $profile = Join-Path $Scope "$scene-profile"
    $exe = Join-Path $caseRoot 'AIbrowse.exe'
    $canary = Join-Path $Scope "$scene-canary.txt"
    if ($profile -cne $fixture.profile -or $canary -cne $fixture.canary -or
      ((Get-Item -LiteralPath $profile).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
      @(Get-ChildItem -LiteralPath $profile -Force).Count -ne 0 -or
      (Test-Path -LiteralPath $canary)) { throw '必须使用新的合成启动根' }
    $leases.Add([AIbrowse.ReleaseProfile.DirectoryLease]::new($caseRoot, $false))
    $leases.Add([AIbrowse.ReleaseProfile.DirectoryLease]::new((Join-Path $caseRoot 'resources'), $false))
    $leases.Add([AIbrowse.ReleaseProfile.DirectoryLease]::new($profile, $false))
    $fixedFiles = @($exe)
    if ($scene -ceq 'content-tamper') { $fixedFiles += (Join-Path $caseRoot 'resources\app.asar') }
    else {
      $loose = Join-Path $caseRoot 'resources\app'
      $leases.Add([AIbrowse.ReleaseProfile.DirectoryLease]::new($loose, $false))
      $fixedFiles += (Join-Path $loose 'package.json'), (Join-Path $loose 'index.js')
    }
    foreach ($path in $fixedFiles) {
      $leases.Add([IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read))
    }
    Assert-Tree $PackageRoot $prepared.files
    Assert-Tree $caseRoot $fixture.files
    $runId = [Guid]::NewGuid().ToString('N')
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $nativeResult = $null
    $failure = $null
    $ownedJobZero = $false
    try {
      $launcher = (Get-Command pwsh.exe -CommandType Application | Select-Object -First 1).Source
      [string[]]$childOptions = @('-NoProfile','-File',(Join-Path $PSScriptRoot 'current-runtime-security-stdio.ps1'),
        '-CaseRoot',$caseRoot,'-Profile',$profile,'-Scene',$scene)
      [Action[uint32,long]]$onStarted = {
        param([uint32]$ProcessId, [long]$CreatedFileTime)
        Write-NewJson (Join-Path $Scope "$scene-process.json") @{
          pid = $ProcessId; creationFileTime = [string]$CreatedFileTime; image = $launcher
          runId = $runId; atomicJob = $true; launchBudgetMs = 6000
        }
      }
      [Func[bool]]$tooMuchOutput = {
        foreach ($suffix in 'stdout','stderr') {
          $output = Get-Item -LiteralPath (Join-Path $Scope "$scene-$suffix.log") -ErrorAction SilentlyContinue
          if ($null -ne $output -and $output.Length -gt 1048576) { return $true }
        }
        return $false
      }
      $nativeResult = [AIbrowse.ReleaseProfile.JobProcess]::Execute($launcher, $childOptions, $caseRoot, $runId, 6000, $onStarted, $clock, $tooMuchOutput)
      $ownedJobZero = $true
    } catch {
      $failure = $_.Exception.Message
      try { [AIbrowse.ReleaseProfile.JobProcess]::ConfirmReleased($runId); $ownedJobZero = $true }
      catch { $failure += '；无法证实Job归零' }
    }
    $clock.Stop()
    $trace = ''
    $validStreams = 0
    foreach ($suffix in 'stdout','stderr') {
      $logPath = Join-Path $Scope "$scene-$suffix.log"
      if (Test-Path -LiteralPath $logPath -PathType Leaf) {
        $log = Get-Item -LiteralPath $logPath
        if (($log.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and $log.Length -le 1048576) {
          $trace += [IO.File]::ReadAllText($logPath) + [Environment]::NewLine
          $validStreams++
        }
      }
    }
    $appEvidence = Join-Path $Scope "$scene-app-process.json"
    $appIdentity = if (Test-Path -LiteralPath $appEvidence -PathType Leaf) {
      Get-Content -LiteralPath $appEvidence -Raw | ConvertFrom-Json
    } else { $null }
    $launcherEvidence = Join-Path $Scope "$scene-process.json"
    $launcherIdentity = if (Test-Path -LiteralPath $launcherEvidence -PathType Leaf) {
      Get-Content -LiteralPath $launcherEvidence -Raw | ConvertFrom-Json
    } else { $null }
    $finishedEvidence = Join-Path $Scope "$scene-app-exit.json"
    $appExit = if (Test-Path -LiteralPath $finishedEvidence -PathType Leaf) {
      Get-Content -LiteralPath $finishedEvidence -Raw | ConvertFrom-Json
    } else { $null }
    $appBound = $null -ne $appIdentity -and $null -ne $launcherIdentity -and
      $appIdentity.image -ceq $exe -and $appIdentity.childOf -eq $launcherIdentity.pid -and
      $appIdentity.pid -ne $launcherIdentity.pid -and
      [long]$appIdentity.creationFileTime -ge [long]$launcherIdentity.creationFileTime
    $appTerminal = $appBound -and $null -ne $appExit -and $appExit.pid -eq $appIdentity.pid -and
      $appExit.creationFileTime -ceq $appIdentity.creationFileTime -and $appExit.exitCode -eq 1 -and
      $appExit.image -ceq $exe -and $appExit.childOf -eq $launcherIdentity.pid
    $reason = 'unconfirmed'
    if ($scene -ceq 'content-tamper') {
      $mismatch = 'ASAR Integrity Violation: got a hash mismatch ({0} vs {1})' -f
        $fixture.mutation.replacedMainSha256, $fixture.mutation.originalMainSha256
      if (($trace -split '\r?\n') -ccontains $mismatch) { $reason = 'main-member-integrity' }
    }
    if ($scene -ceq 'loose-app-tamper' -and $trace.Contains('Unable to find a valid app')) {
      $reason = 'required-archive-unavailable'
    }
    $ok = $appTerminal -and $validStreams -eq 2 -and $reason -cne 'unconfirmed' -and $null -eq $failure -and $ownedJobZero -and $nativeResult -eq 1 -and
      $clock.ElapsedMilliseconds -lt 6000 -and !(Test-Path -LiteralPath $canary)
    $caseReport = [ordered]@{
      ok = $ok; scene = $scene; runId = $runId; exitCode = $nativeResult
      elapsedMs = $clock.ElapsedMilliseconds; natural = ($null -eq $failure)
      jobZero = $ownedJobZero; canaryAbsent = !(Test-Path -LiteralPath $canary); appBound = $appBound
      appTerminal = $appTerminal; appExitCode = $(if ($null -ne $appExit) { $appExit.exitCode }); validStreams = $validStreams
      productionMainAvailable = $false; syntheticProfile = $profile; reason = $reason; failure = $failure
    }
    Write-NewJson (Join-Path $Scope "$scene-result.json") $caseReport
    Assert-Tree $PackageRoot $prepared.files
    Assert-Tree $caseRoot $fixture.files
    if (!$ok) { throw '运行时拒绝未被证实，保留首失败' }
    $results += $caseReport
  }
  foreach ($item in $toolHashes) {
    if ((Hash-File $item.path) -cne $item.sha256) { throw '工具来源变动' }
  }
  if ((Hash-File $FinalSourceManifest) -cne $FinalSourceManifestSHA) { throw '选包清单变动' }
  $summary = @{
    ok = $true; preparedSha256 = $preparedHash; candidateManifestSha256 = $FinalSourceManifestSHA
    originalUnchanged = $true; toolHashes = $toolHashes; scenario = $Scenario; results = $results
  }
  Write-NewJson (Join-Path $Scope 'report.json') $summary
  $summary | ConvertTo-Json -Depth 12
} catch {
  if (Test-Path -LiteralPath $Scope -PathType Container) {
    Write-NewJson (Join-Path $Scope 'failure.json') @{ ok = $false; error = $_.Exception.Message; scope = $Scope }
  }
  throw
} finally {
  for ($index = $leases.Count - 1; $index -ge 0; $index--) { $leases[$index].Dispose() }
  foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
}

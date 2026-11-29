param(
  [Parameter(Mandatory)][string]$ElectronDist,
  [Parameter(Mandatory)][string]$NegativeScope,
  [Parameter(Mandatory)][string]$Scope
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$parent = Join-Path $repository 'log\stage7-e1'
foreach ($path in $Scope,$NegativeScope) {
  if ((Split-Path $path -Parent) -cne $parent -or
    (Split-Path $path -Leaf) -cnotmatch '^current-runtime-security-[a-f0-9]{32}$') {
    throw '正负控必须属于同一测试工作树'
  }
}
if ((Test-Path -LiteralPath $Scope) -or $Scope -ceq $NegativeScope) { throw '正控必须使用空闲范围' }
if ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '必须使用普通权限' }
$electronPackage = Get-Content -LiteralPath (Join-Path (Split-Path $ElectronDist -Parent) 'package.json') -Raw | ConvertFrom-Json
if ($electronPackage.name -cne 'electron' -or $electronPackage.version -cne '43.8.4') {
  throw 'Electron控制版本错绑'
}
$scene = 'loose-app-tamper'
$original = Get-Content -LiteralPath (Join-Path $NegativeScope 'prepared.json') -Raw | ConvertFrom-Json
$fixture = @($original.fixtures | Where-Object scene -CEQ $scene)
$negativeResult = Get-Content -LiteralPath (Join-Path $NegativeScope "$scene-result.json") -Raw | ConvertFrom-Json
if ($fixture.Count -ne 1 -or !$negativeResult.appTerminal -or !$negativeResult.jobZero -or !$negativeResult.canaryAbsent) {
  throw '原裸目录反例缺少实际身份或终态'
}
$fixture = $fixture[0]
$source = Join-Path $NegativeScope "$scene\resources\app"
$sourceMain = Join-Path $source 'index.js'
if ((Get-Item -LiteralPath $sourceMain).Length -gt 4096) { throw '哨兵超限' }
$contents = [IO.File]::ReadAllText($sourceMain)
$caseRoot = Join-Path $Scope $scene
$profile = Join-Path $Scope "$scene-profile"
$canary = Join-Path $Scope "$scene-canary.txt"
foreach ($entry in @(@($fixture.profile,$profile),@($fixture.canary,$canary))) {
  $before = ConvertTo-Json -InputObject $entry[0] -Compress
  $after = ConvertTo-Json -InputObject $entry[1] -Compress
  if ([regex]::Matches($contents, [regex]::Escape($before)).Count -ne 1) { throw '哨兵路径不唯一' }
  $contents = $contents.Replace($before,$after)
}
New-Item -ItemType Directory -Path $Scope | Out-Null
New-Item -ItemType Directory -Path $caseRoot,$profile | Out-Null
robocopy $ElectronDist $caseRoot /E /XJ /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NJH /NJS /NFL /NDL /NP
if ($LASTEXITCODE -ge 8) { throw '控制运行时复制失败' }
$exe = Join-Path $caseRoot 'AIbrowse.exe'
[IO.File]::Copy((Join-Path $caseRoot 'electron.exe'), $exe, $false)
if (Test-Path -LiteralPath (Join-Path $caseRoot 'resources\app.asar')) { throw '裸目录正控不允许主ASAR' }
$target = Join-Path $caseRoot 'resources\app'
New-Item -ItemType Directory -Path $target | Out-Null
[IO.File]::Copy((Join-Path $source 'package.json'), (Join-Path $target 'package.json'), $false)
[IO.File]::WriteAllText((Join-Path $target 'index.js'), $contents, [Text.UTF8Encoding]::new($false))
$launcher = (Get-Command pwsh.exe -CommandType Application | Select-Object -First 1).Source
$stdio = Join-Path $PSScriptRoot 'current-runtime-security-stdio.ps1'
$native = Join-Path $repository 'tools\release-profile\JobProcess.cs'
Add-Type -Path $native
$oldEnvironment = @{}
try {
  foreach ($setting in @(Get-ChildItem Env:)) {
    if ($setting.Name -match '^(AIBROWSE_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)') {
      $oldEnvironment[$setting.Name] = $setting.Value
      [Environment]::SetEnvironmentVariable($setting.Name, $null, 'Process')
    }
  }
  $runId = [Guid]::NewGuid().ToString('N')
  [string[]]$argsForJob = @('-NoProfile','-File',$stdio,'-CaseRoot',$caseRoot,'-Profile',$profile,'-Scene',$scene)
  [Action[uint32,long]]$started = {
    param([uint32]$ProcessId,[long]$CreatedFileTime)
    @{ pid=$ProcessId; creationFileTime=[string]$CreatedFileTime; jobId=$runId; image=$launcher } |
      ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Scope 'control-launcher.json') -Encoding utf8NoBOM
  }
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $exitCode = [AIbrowse.ReleaseProfile.JobProcess]::Execute($launcher,$argsForJob,$caseRoot,$runId,6000,$started,$clock,$null)
  $clock.Stop()
  $application = Get-Content -LiteralPath (Join-Path $Scope "$scene-app-exit.json") -Raw | ConvertFrom-Json
  $owner = Get-Content -LiteralPath (Join-Path $Scope 'control-launcher.json') -Raw | ConvertFrom-Json
  $isCanary = (Test-Path -LiteralPath $canary -PathType Leaf) -and
    (Get-Item -LiteralPath $canary).Length -eq 8 -and [IO.File]::ReadAllText($canary) -ceq 'executed'
  $ok = $exitCode -eq 0 -and $application.exitCode -eq 0 -and $application.image -ceq $exe -and
    $application.childOf -eq $owner.pid -and $isCanary -and $clock.ElapsedMilliseconds -lt 6000
  $report = @{
    ok=$ok; electronVersion=$electronPackage.version; natural=$true; jobZero=$true; exitCode=$exitCode
    application=$application; elapsedMs=$clock.ElapsedMilliseconds; canaryMatched=$isCanary
    candidateManifestSha256=$original.manifestSha
    negativeResultSha256=(Get-FileHash -LiteralPath (Join-Path $NegativeScope "$scene-result.json")).Hash.ToLowerInvariant()
    executableSha256=(Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant()
    launcherScriptSha256=(Get-FileHash -LiteralPath $stdio).Hash.ToLowerInvariant()
  }
  $report | ConvertTo-Json -Depth 8 | Tee-Object -FilePath (Join-Path $Scope 'control-report.json')
  if (!$ok) { throw '裸目录可执行正控失败' }
} finally {
  foreach ($name in $oldEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name,$oldEnvironment[$name],'Process') }
}

param(
  [Parameter(Mandatory)][string]$CaseRoot,
  [Parameter(Mandatory)][string]$Profile,
  [Parameter(Mandatory)][ValidateSet('content-tamper','loose-app-tamper')][string]$Scene
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$scope = [IO.Path]::GetDirectoryName($CaseRoot)
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if ((Split-Path $scope -Parent) -cne (Join-Path $repository 'log\stage7-e1') -or
  (Split-Path $scope -Leaf) -cnotmatch '^current-runtime-security-[a-f0-9]{32}$' -or
  (Split-Path $CaseRoot -Leaf) -cne $Scene -or $Profile -cne (Join-Path $scope "$Scene-profile")) {
  throw '标准流采证范围无效'
}
$executable = Join-Path $CaseRoot 'AIbrowse.exe'
$stdout = Join-Path $scope "$Scene-stdout.log"
$stderr = Join-Path $scope "$Scene-stderr.log"
$identity = Join-Path $scope "$Scene-app-process.json"
$finished = Join-Path $scope "$Scene-app-exit.json"
foreach ($path in $stdout,$stderr,$identity,$finished) {
  if (Test-Path -LiteralPath $path) { throw '标准流文件已存在' }
}
$options = @{
  FilePath = $executable; ArgumentList = @('--enable-logging=stderr', ('--user-data-dir="{0}"' -f $Profile))
  WorkingDirectory = $CaseRoot; RedirectStandardOutput = $stdout; RedirectStandardError = $stderr
  PassThru = $true; WindowStyle = 'Hidden'
}
$app = Start-Process @options
function Write-Receipt([string]$Path, $Value) {
  $handle = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
  try {
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($Value | ConvertTo-Json))
    $handle.Write($bytes); $handle.Flush($true)
  } finally { $handle.Dispose() }
}
try {
  $receipt = @{
    pid = $app.Id; creationFileTime = [string]$app.StartTime.ToUniversalTime().ToFileTimeUtc()
    image = $executable; childOf = $PID
  }
  Write-Receipt $identity $receipt
  $app.WaitForExit()
  $receipt.exitCode = $app.ExitCode
  Write-Receipt $finished $receipt
  exit $receipt.exitCode
} finally { $app.Dispose() }

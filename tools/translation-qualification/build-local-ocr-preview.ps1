param([string] $Python = 'python')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$scope = Join-Path $root ('log/translation-integration-20261107/ocr-preview-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scope -ErrorAction Stop | Out-Null
$env:PYINSTALLER_CONFIG_DIR = Join-Path $scope 'cache'
$env:SOURCE_DATE_EPOCH = '1795448090'
$env:PYTHONHASHSEED = '0'
Remove-Item Env:PYTHONPATH,Env:PYTHONHOME -ErrorAction SilentlyContinue
$source = Join-Path $PSScriptRoot 'local-ocr-stdio.py'
$provenance = & $Python -I -B -c 'import importlib.metadata as m, json; from rapidocr_onnxruntime.main import DEFAULT_CFG_PATH; print(json.dumps({"config":str(DEFAULT_CFG_PATH),"versions":{name:m.version(name) for name in ("pyinstaller","rapidocr-onnxruntime","onnxruntime","Pillow")}}))'
if ($LASTEXITCODE -ne 0) { throw '当前 Python 缺少已资格的 OCR 或打包依赖' }
$binding = $provenance | ConvertFrom-Json
if ($binding.versions.pyinstaller -ne '6.21.0' -or $binding.versions.'rapidocr-onnxruntime' -ne '1.4.4' -or
    $binding.versions.onnxruntime -ne '1.30.0') { throw '已安装依赖版本和本轮资格不匹配' }
$classifier = Join-Path (Split-Path -Parent $binding.config) 'models/ch_ppocr_mobile_v2.0_cls_infer.onnx'
if ((Get-FileHash -LiteralPath $classifier -Algorithm SHA256).Hash -cne 'E47ACEDF663230F8863FF1AB0E64DD2D82B838FCEB5957146DAB185A89D6215C') {
  throw 'RapidOCR 初始化所需分类模型字节不符'
}
$binding | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 (Join-Path $scope 'binding.json')
& $Python -P -s -B -m PyInstaller --noupx --onedir --console --name aibrowse-ocr-preview `
  --distpath (Join-Path $scope 'dist') --workpath (Join-Path $scope 'build') --specpath $scope `
  --add-data ($binding.config + ':rapidocr_onnxruntime') `
  --add-data ($classifier + ':rapidocr_onnxruntime/models') $source *> (Join-Path $scope 'build.txt')
$status = $LASTEXITCODE
Write-Output $scope
if ($status -ne 0) { exit $status }
$program = Join-Path $scope 'dist/aibrowse-ocr-preview'
$inventory = Get-ChildItem -LiteralPath $program -Recurse -File
$models = @($inventory | Where-Object { $_.Extension -eq '.onnx' })
if ($models.Count -ne 1 -or $models[0].Name -cne 'ch_ppocr_mobile_v2.0_cls_infer.onnx') {
  throw '打包意外带入模型文件'
}
$files = @{}
foreach ($entry in $inventory) {
  if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'OCR 资产不允许链接' }
  $name = [IO.Path]::GetRelativePath($program, $entry.FullName).Replace('\','/')
  $files[$name] = [ordered]@{
    path = $name
    bytes = $entry.Length
    sha256 = (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  }
}
[string[]] $names = $files.Keys
[Array]::Sort($names, [StringComparer]::Ordinal)
$manifestPath = Join-Path $program 'bundle-assets.json'
$manifest = [ordered]@{ format = 1; engine = 'aibrowse-ocr-preview'; files = @($names | ForEach-Object { $files[$_] }) }
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 4 -Compress) + "`n", [Text.UTF8Encoding]::new($false))
$manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
[PSCustomObject]@{
  program = Join-Path $program 'aibrowse-ocr-preview.exe'
  files = $inventory.Count
  bytes = ($inventory | Measure-Object Length -Sum).Sum
  sourceSha256 = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
  sha256 = (Get-FileHash -LiteralPath (Join-Path $program 'aibrowse-ocr-preview.exe') -Algorithm SHA256).Hash
  manifestSha256 = $manifestHash
  matchesApproved = $manifestHash -ceq '5f7d2a96b9770c82a573a8f72da14c481d135cf14d0a4504eabccd4bb2b4444c'
} | ConvertTo-Json -Compress

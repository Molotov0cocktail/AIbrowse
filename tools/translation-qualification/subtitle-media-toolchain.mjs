import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { performance } from 'node:perf_hooks';

export const SUBTITLE_MEDIA_TOOLCHAIN = Object.freeze({
  version: '9.0.2',
  source: 'https://ffmpeg.org/download.html',
  publisher: 'https://www.gyan.dev/ffmpeg/builds/',
  archive: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.zip',
  checksum: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.zip.sha256',
  archiveSha256: '60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba',
  maximumArchiveBytes: 160 * 1048576,
});
export const fileSha256 = (file) =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export function assertControlledPath(workspace, target) {
  const root = fs.realpathSync(workspace);
  const resolved = path.resolve(target);
  const relative = path.relative(root, resolved);
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative === '..' ||
    relative.startsWith('..' + path.sep)
  )
    throw Error('媒体工具路径越界');
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    if (!fs.existsSync(current)) continue;
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1))
      throw Error('媒体工具路径包含链接');
  }
  return resolved;
}

export const SUBTITLE_ARCHIVE_NAME_GUARD = String.raw`
function AssertSubtitleArchiveName([string]$name) {
  if ([string]::IsNullOrEmpty($name) -or $name.Length -gt 512 -or $name.StartsWith('/') -or $name.Contains([char]92) -or $name.Contains(':') -or $name.Contains([char]0) -or @($name.Split('/') | Where-Object { $_ -eq '..' -or $_ -eq '.' }).Count) { throw '媒体工具归档路径非法' }
}
`;
const extraction = String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$OutputEncoding=[Console]::OutputEncoding
${SUBTITLE_ARCHIVE_NAME_GUARD}
$archive=[IO.Path]::GetFullPath($env:AIBROWSE_SUBTITLE_MEDIA_ARCHIVE)
$destination=[IO.Path]::GetFullPath($env:AIBROWSE_SUBTITLE_MEDIA_CACHE)
$expected='60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba'
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expected) { throw '媒体工具归档摘要不符' }
$stream=[IO.File]::Open($archive,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
$zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read,$false)
try {
  if ($zip.Entries.Count -gt 5000) { throw '媒体工具归档条目超预算' }
  $wanted=@{'ffmpeg-9.0.2-essentials_build/bin/ffmpeg.exe'='ffmpeg.exe';'ffmpeg-9.0.2-essentials_build/bin/ffprobe.exe'='ffprobe.exe'}
  $seen=@{}
  $result=@()
  [long]$expanded=0
  foreach($entry in $zip.Entries) {
    $name=$entry.FullName
    AssertSubtitleArchiveName $name
    $expanded+=$entry.Length
    if ($expanded -gt 1073741824) { throw '媒体工具归档展开量超预算' }
    if (-not $wanted.ContainsKey($name)) { continue }
    if ($seen.ContainsKey($name) -or $entry.Length -le 0 -or $entry.Length -gt 268435456) { throw '媒体工具归档可执行文件非法' }
    $seen[$name]=$true
    $mode=([uint32]$entry.ExternalAttributes -shr 16) -band 61440
    if ($mode -ne 0 -and $mode -ne 32768) { throw '媒体工具归档包含非普通文件' }
    $inputStream=$entry.Open()
    $sha=[Security.Cryptography.SHA256]::Create()
    try { $digest=[Convert]::ToHexString($sha.ComputeHash($inputStream)).ToLowerInvariant() } finally { $inputStream.Dispose();$sha.Dispose() }
    $target=[IO.Path]::GetFullPath([IO.Path]::Combine($destination,$wanted[$name]))
    if ([IO.Path]::GetDirectoryName($target) -cne $destination) { throw '媒体工具输出路径越界' }
    if ([IO.File]::Exists($target)) {
      if ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '媒体工具输出为链接' }
      if ((Get-Item -LiteralPath $target).Length -ne $entry.Length -or (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -cne $digest) { throw '现有媒体工具字节不符，保留原件' }
    } else {
      $inputStream=$entry.Open()
      $output=[IO.File]::Open($target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
      try { $inputStream.CopyTo($output);$output.Flush($true) } finally { $output.Dispose();$inputStream.Dispose() }
      if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -cne $digest) { throw '媒体工具提取摘要不符' }
    }
    $result+=@{name=$wanted[$name];bytes=$entry.Length;sha256=$digest}
  }
  if ($result.Count -ne 2) { throw '媒体工具归档缺少固定文件' }
  $result | ConvertTo-Json -Compress
} finally { $zip.Dispose();$stream.Dispose() }
`;

export async function prepareSubtitleMediaToolchain(workspace = process.cwd(), options = {}) {
  if (options.proxy !== undefined && options.proxy !== 'http://127.0.0.1:7890')
    throw Error('媒体工具仅允许项目已核验的本机代理');
  const cache = assertControlledPath(
    workspace,
    path.join(workspace, '.local-dev', 'tools', 'subtitle-ffmpeg-9.0.2'),
  );
  fs.mkdirSync(cache, { recursive: true });
  assertControlledPath(workspace, cache);
  const archive = path.join(cache, 'ffmpeg-9.0.2-essentials_build.zip');
  const lock = path.join(cache, 'prepare.lock');
  const lockFd = fs.openSync(lock, 'wx');
  try {
    if (!fs.existsSync(archive)) {
      const temporary = path.join(cache, 'download-' + randomUUID() + '.zip');
      if (options.proxy) {
        const curl = path.join(process.env.SystemRoot, 'System32', 'curl.exe');
        const started = performance.now();
        const downloaded = spawnSync(
          curl,
          [
            '--proxy',
            options.proxy,
            '--proto',
            '=https',
            '--tlsv1.2',
            '--fail',
            '--silent',
            '--show-error',
            '--connect-timeout',
            '10',
            '--max-time',
            '120',
            '--max-filesize',
            String(SUBTITLE_MEDIA_TOOLCHAIN.maximumArchiveBytes),
            '--retry',
            '0',
            '--write-out',
            '%{http_code}',
            '--output',
            temporary,
            SUBTITLE_MEDIA_TOOLCHAIN.archive,
          ],
          { windowsHide: true, encoding: 'utf8', timeout: 125000, maxBuffer: 65536 },
        );
        fs.writeFileSync(
          path.join(cache, 'download-' + randomUUID() + '.json'),
          JSON.stringify(
            {
              source: SUBTITLE_MEDIA_TOOLCHAIN.archive,
              proxy: options.proxy,
              curlSha256: fileSha256(curl),
              status: downloaded.status,
              code: downloaded.error?.code ?? null,
              httpCode: downloaded.stdout,
              elapsedMs: performance.now() - started,
              bytes: fs.existsSync(temporary) ? fs.statSync(temporary).size : 0,
              stderr: downloaded.stderr,
            },
            null,
            2,
          ),
          { flag: 'wx' },
        );
        if (
          downloaded.status !== 0 ||
          downloaded.error ||
          downloaded.stdout !== '200' ||
          fs.statSync(temporary).size > SUBTITLE_MEDIA_TOOLCHAIN.maximumArchiveBytes ||
          fileSha256(temporary) !== SUBTITLE_MEDIA_TOOLCHAIN.archiveSha256
        )
          throw Error('代理媒体工具下载失败或摘要不符，保留原件');
      } else {
        const response = await globalThis.fetch(SUBTITLE_MEDIA_TOOLCHAIN.archive, {
          redirect: 'error',
          signal: globalThis.AbortSignal.timeout(120000),
        });
        if (!response.ok || !response.body) throw Error('媒体工具下载失败');
        const declared = Number(response.headers.get('content-length'));
        if (
          !Number.isSafeInteger(declared) ||
          declared <= 0 ||
          declared > SUBTITLE_MEDIA_TOOLCHAIN.maximumArchiveBytes
        )
          throw Error('媒体工具下载大小非法');
        const fd = fs.openSync(temporary, 'wx');
        let bytes = 0;
        const digest = createHash('sha256');
        try {
          for await (const chunk of response.body) {
            bytes += chunk.byteLength;
            if (bytes > SUBTITLE_MEDIA_TOOLCHAIN.maximumArchiveBytes)
              throw Error('媒体工具下载超预算');
            digest.update(chunk);
            for (let written = 0; written < chunk.byteLength;)
              written += fs.writeSync(fd, chunk, written, chunk.byteLength - written);
          }
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        if (bytes !== declared || digest.digest('hex') !== SUBTITLE_MEDIA_TOOLCHAIN.archiveSha256)
          throw Error('媒体工具下载摘要不符，保留原件');
      }
      fs.copyFileSync(temporary, archive, fs.constants.COPYFILE_EXCL);
      fs.unlinkSync(temporary);
    }
    assertControlledPath(workspace, archive);
    if (fileSha256(archive) !== SUBTITLE_MEDIA_TOOLCHAIN.archiveSha256)
      throw Error('媒体工具缓存摘要不符');
    const powershell = assertControlledPath(
      workspace,
      path.join(workspace, '.local-dev', 'powershell-7.6.5', 'pwsh.exe'),
    );
    const result = spawnSync(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(extraction, 'utf16le').toString('base64'),
      ],
      {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 65536,
        env: {
          ...process.env,
          AIBROWSE_SUBTITLE_MEDIA_ARCHIVE: archive,
          AIBROWSE_SUBTITLE_MEDIA_CACHE: cache,
        },
      },
    );
    fs.writeFileSync(
      path.join(cache, 'extraction-' + randomUUID() + '.json'),
      JSON.stringify(
        {
          powershellSha256: fileSha256(powershell),
          status: result.status,
          code: result.error?.code ?? null,
          stdout: result.stdout,
          stderr: result.stderr,
        },
        null,
        2,
      ),
      { flag: 'wx' },
    );
    if (result.status !== 0 || result.error) throw Error('媒体工具固定文件提取失败');
    const binaries = JSON.parse(result.stdout.trim());
    for (const entry of binaries) {
      const executable = assertControlledPath(workspace, path.join(cache, entry.name));
      if (fileSha256(executable) !== entry.sha256 || fs.statSync(executable).size !== entry.bytes)
        throw Error('媒体工具可执行文件摘要不符');
      const version = spawnSync(executable, ['-version'], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 5000,
        maxBuffer: 16384,
      });
      const line = version.stdout?.slice(0, version.stdout.indexOf(String.fromCharCode(10))).trim();
      if (
        version.status !== 0 ||
        version.error ||
        !line?.startsWith(entry.name.slice(0, -4) + ' version 9.0.2-')
      )
        throw Error('媒体工具运行版本不符');
      entry.runtimeVersion = line;
    }
    return Object.freeze({
      ...SUBTITLE_MEDIA_TOOLCHAIN,
      cache,
      archiveBytes: fs.statSync(archive).size,
      binaries,
      ffmpeg: path.join(cache, 'ffmpeg.exe'),
      ffprobe: path.join(cache, 'ffprobe.exe'),
    });
  } finally {
    fs.closeSync(lockFd);
    fs.unlinkSync(lock);
  }
}

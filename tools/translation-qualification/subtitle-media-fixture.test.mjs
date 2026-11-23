import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import {
  assertControlledPath,
  fileSha256,
  SUBTITLE_ARCHIVE_NAME_GUARD,
} from './subtitle-media-toolchain.mjs';
import {
  SUBTITLE_MEDIA_CUES,
  subtitleFixtureVtt,
  inspectSubtitleWebm,
  parseSubtitleMediaRange,
  createSubtitleMediaResponder,
  loadSubtitleMediaFixture,
} from './subtitle-media-fixture.mjs';

test('人工VTT逐字保留尾空格、专名/数字/占位符及合法重叠', () => {
  const text = subtitleFixtureVtt(SUBTITLE_MEDIA_CUES);
  assert.equal((text.match(/ --> /g) ?? []).length, 7);
  assert(text.includes('00:00:00.500 --> 00:00:01.200\nAda counted \n'));
  assert(text.includes('00:00:03.000 --> 00:00:06.000\nA: The blue light is steady.'));
  assert(text.includes('00:00:04.000 --> 00:00:05.500\nB: I can see it too.'));
  assert(text.includes('17 bright stars.'));
  assert(text.includes('Do not remove {0}.'));
  assert(Object.isFrozen(SUBTITLE_MEDIA_CUES));
  assert(SUBTITLE_MEDIA_CUES.every(Object.isFrozen));
});
test('实际PowerShell归档路径门接受固定源，拒绝穿越/绝对/反斜杠/NUL及超长路径', () => {
  const names = [
    'ffmpeg-9.0.2-essentials_build/',
    'ffmpeg-9.0.2-essentials_build/bin/ffmpeg.exe',
    '../escape',
    '/absolute',
    'dir/../escape',
    'dir/./escape',
    String.raw`dir\escape`,
    'C:escape',
    'dir\0escape',
    '',
    'x'.repeat(513),
  ];
  const encoded = Buffer.from(JSON.stringify(names), 'utf8').toString('base64');
  const script = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n${SUBTITLE_ARCHIVE_NAME_GUARD}\n$names=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))|ConvertFrom-Json\n$result=@();foreach($name in $names){try{AssertSubtitleArchiveName $name;$result+=$true}catch{$result+=$false}};$result|ConvertTo-Json -Compress`;
  const result = spawnSync(
    path.resolve('.local-dev/powershell-7.6.5/pwsh.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { windowsHide: true, encoding: 'utf8', timeout: 10000, maxBuffer: 16384 },
  );
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), [
    true,
    true,
    ...Array.from({ length: 9 }, () => false),
  ]);
});
test('单Range/开放结尾/suffix与越界终点按实际字节定位', () => {
  for (const [header, expected] of [
    [undefined, { status: 200, start: 0, end: 9, length: 10 }],
    ['bytes=0-0', { status: 206, start: 0, end: 0, length: 1 }],
    ['bytes=3-', { status: 206, start: 3, end: 9, length: 7 }],
    ['bytes=-3', { status: 206, start: 7, end: 9, length: 3 }],
    ['bytes=7-99', { status: 206, start: 7, end: 9, length: 3 }],
    ['bytes=-99', { status: 206, start: 0, end: 9, length: 10 }],
  ])
    assert.deepEqual(parseSubtitleMediaRange(header, 10), expected);
});
test('多Range/畸形/不可满足/超安全整数拒绝，不返回整个文件', () => {
  for (const header of [
    'bytes=0-1,4-5',
    'bytes=10-',
    'bytes=5-4',
    'bytes=-0',
    'bytes=-',
    'bytes=0-9007199254740992',
    'bytes=9007199254740992-',
    'Bytes=0-1',
    'bytes= 0-1',
    'bytes=0-1\r\n',
    'items=0-1',
    ['bytes=0-1'],
    'x'.repeat(129),
  ])
    assert.deepEqual(parseSubtitleMediaRange(header, 10), { status: 416 });
  assert.deepEqual(parseSubtitleMediaRange('bytes=0-0', 0), { status: 416 });
  assert.throws(() => parseSubtitleMediaRange(undefined, -1));
});
const response = () => ({
  status: null,
  headers: null,
  body: null,
  writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
  },
  end(body) {
    this.body = body;
  },
});
test('响应真实字节片段，HEAD忽略Range且无正文，416/405均无正文', () => {
  const bytes = Buffer.from('0123456789');
  const respond = createSubtitleMediaResponder([
    { route: '/subtitle-media/media-a.webm', mime: 'video/webm', bytes },
  ]);
  bytes.fill(120);
  let result = response();
  assert.equal(
    respond(
      { url: '/subtitle-media/media-a.webm', method: 'GET', headers: { range: 'bytes=3-5' } },
      result,
    ),
    true,
  );
  assert.equal(result.status, 206);
  assert.equal(result.headers['content-range'], 'bytes 3-5/10');
  assert.equal(result.headers['content-length'], '3');
  assert.equal(result.body.toString(), '345');
  result = response();
  respond(
    { url: '/subtitle-media/media-a.webm', method: 'HEAD', headers: { range: 'bytes=0-1' } },
    result,
  );
  assert.equal(result.status, 200);
  assert.equal(result.headers['content-length'], '10');
  assert.equal(result.headers['content-range'], undefined);
  assert.equal(result.body, undefined);
  result = response();
  respond(
    { url: '/subtitle-media/media-a.webm', method: 'GET', headers: { range: 'bytes=99-' } },
    result,
  );
  assert.equal(result.status, 416);
  assert.equal(result.headers['content-range'], 'bytes */10');
  assert.equal(result.body, undefined);
  result = response();
  respond({ url: '/subtitle-media/media-a.webm', method: 'POST', headers: {} }, result);
  assert.equal(result.status, 405);
  assert.equal(result.body, undefined);
  assert.equal(
    respond({ url: '/subtitle-media/../media-a.webm', method: 'GET', headers: {} }, response()),
    false,
  );
});
test('容器检查不把字节中出现Cues标记当真实seek索引', () => {
  const fake = Buffer.concat([
    Buffer.from('1a45dfa38018538067801c53bb6b80', 'hex'),
    Buffer.alloc(40),
  ]);
  assert.throws(() => inspectSubtitleWebm(fake));
  assert.throws(() => inspectSubtitleWebm(Buffer.alloc(4 * 1048576 + 1)));
  assert.throws(() => inspectSubtitleWebm(Buffer.alloc(64)));
});
test('加载仅接固定5资产，字节损坏/重复/路径穿越/链接均不授予响应', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-subtitle-media-test-'));
  try {
    const names = ['media-a.webm', 'media-b.webm', 'track-a.vtt', 'track-a-alt.vtt', 'track-b.vtt'];
    for (const name of names) fs.writeFileSync(path.join(root, name), 'fixture-' + name);
    const assets = names.map((name) => ({
      name,
      route: '/subtitle-media/' + name,
      bytes: fs.statSync(path.join(root, name)).size,
      sha256: fileSha256(path.join(root, name)),
    }));
    const save = (value) =>
      fs.writeFileSync(
        path.join(root, 'manifest.json'),
        JSON.stringify({ version: 1, assets: value }),
      );
    save(assets);
    assert.equal(loadSubtitleMediaFixture(root).entries.length, 5);
    save([assets[0], assets[0], ...assets.slice(2)]);
    assert.throws(() => loadSubtitleMediaFixture(root), /重复/);
    save([{ ...assets[0], name: '../escape.webm' }, ...assets.slice(1)]);
    assert.throws(() => loadSubtitleMediaFixture(root), /非法/);
    save(assets);
    fs.writeFileSync(path.join(root, names[0]), 'changed');
    assert.throws(() => loadSubtitleMediaFixture(root), /摘要/);
    const link = path.join(root, 'linked.webm');
    fs.linkSync(path.join(root, names[1]), link);
    assert.throws(() => assertControlledPath(root, link), /链接/);
    assert.throws(() => assertControlledPath(root, path.resolve(root, '..', 'escape')), /越界/);
    assert.throws(() => assertControlledPath(root, root), /越界/);
  } finally {
    const actual = fs.realpathSync(root);
    assert.equal(path.dirname(actual), fs.realpathSync(os.tmpdir()));
    assert(path.basename(actual).startsWith('aibrowse-subtitle-media-test-'));
    fs.rmSync(actual, { recursive: true });
  }
});

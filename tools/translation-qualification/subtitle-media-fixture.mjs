import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import { performance } from 'node:perf_hooks';
import {
  assertControlledPath,
  fileSha256,
  prepareSubtitleMediaToolchain,
} from './subtitle-media-toolchain.mjs';

export const SUBTITLE_MEDIA_CUES = Object.freeze(
  [
    { id: 'a1', start: 0.5, end: 1.2, text: 'Ada counted ' },
    { id: 'a2', start: 1.2, end: 2, text: '17 bright stars.' },
    { id: 'a3', start: 3, end: 6, text: 'A: The blue light is steady.' },
    { id: 'a4', start: 4, end: 5.5, text: 'B: I can see it too.' },
    { id: 'a5', start: 8, end: 10, text: '[wind] The screen remains clear.' },
    { id: 'a6', start: 12, end: 14, text: 'Do not remove {0}.' },
    { id: 'a7', start: 18, end: 21, text: 'The final signal arrives.' },
  ].map(Object.freeze),
);
const timestamp = (seconds) => {
  const milliseconds = Math.round(seconds * 1000);
  return (
    [
      Math.floor(milliseconds / 3600000),
      Math.floor(milliseconds / 60000) % 60,
      Math.floor(milliseconds / 1000) % 60,
    ]
      .map((value) => String(value).padStart(2, '0'))
      .join(':') +
    '.' +
    String(milliseconds % 1000).padStart(3, '0')
  );
};
export function subtitleFixtureVtt(cues) {
  return (
    'WEBVTT\n\n' +
    cues
      .map((cue) => `${cue.id}\n${timestamp(cue.start)} --> ${timestamp(cue.end)}\n${cue.text}\n`)
      .join('\n')
  );
}

function vint(bytes, offset, identifier = false) {
  const first = bytes[offset];
  if (!first) throw Error('WebM变长字段非法');
  let length = 1,
    marker = 128;
  while (!(first & marker)) {
    marker >>= 1;
    length++;
  }
  if (length > (identifier ? 4 : 8) || offset + length > bytes.length)
    throw Error('WebM变长字段越界');
  let value = BigInt(identifier ? first : first & (marker - 1));
  for (let index = 1; index < length; index++)
    value = (value << 8n) | BigInt(bytes[offset + index]);
  const unknown = !identifier && value === (1n << BigInt(length * 7)) - 1n;
  if (!unknown && value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('WebM字段超预算');
  return { value: unknown ? null : Number(value), length };
}
function elements(bytes, start, end) {
  const result = [];
  for (let offset = start; offset < end;) {
    if (result.length >= 4096) throw Error('WebM元素超预算');
    const id = vint(bytes, offset, true);
    const size = vint(bytes, offset + id.length);
    const data = offset + id.length + size.length;
    const finish = size.value === null ? end : data + size.value;
    if (finish > end || finish < data) throw Error('WebM元素越界');
    result.push({ id: id.value, offset, data, end: finish });
    offset = finish;
  }
  return result;
}
function unsigned(bytes, element) {
  if (!element || element.end <= element.data || element.end - element.data > 6)
    throw Error('WebM整数非法');
  let value = 0;
  for (let index = element.data; index < element.end; index++) value = value * 256 + bytes[index];
  return value;
}
export function inspectSubtitleWebm(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32 || bytes.length > 4 * 1048576)
    throw Error('WebM文件大小非法');
  const roots = elements(bytes, 0, bytes.length);
  const header = roots.find((entry) => entry.id === 0x1a45dfa3);
  const segment = roots.find((entry) => entry.id === 0x18538067);
  if (!header || !segment) throw Error('WebM容器缺少固定元素');
  const docType = elements(bytes, header.data, header.end).find((entry) => entry.id === 0x4282);
  if (!docType || bytes.toString('ascii', docType.data, docType.end) !== 'webm')
    throw Error('媒体不是WebM');
  const children = elements(bytes, segment.data, segment.end);
  const info = children.find((entry) => entry.id === 0x1549a966);
  const cues = children.find((entry) => entry.id === 0x1c53bb6b);
  if (!info || !cues) throw Error('WebM缺少时长或seek索引');
  const metadata = elements(bytes, info.data, info.end);
  const scaleElement = metadata.find((entry) => entry.id === 0x2ad7b1);
  const scale = scaleElement ? unsigned(bytes, scaleElement) : 1000000;
  const duration = metadata.find((entry) => entry.id === 0x4489);
  if (!duration || ![4, 8].includes(duration.end - duration.data)) throw Error('WebM时长字段非法');
  const ticks =
    duration.end - duration.data === 4
      ? bytes.readFloatBE(duration.data)
      : bytes.readDoubleBE(duration.data);
  const durationSeconds = (ticks * scale) / 1e9;
  if (!Number.isFinite(durationSeconds) || Math.abs(durationSeconds - 24) > 1 / 15)
    throw Error('WebM真实时长不符');
  const points = elements(bytes, cues.data, cues.end)
    .filter((entry) => entry.id === 0xbb)
    .map((entry) => {
      const fields = elements(bytes, entry.data, entry.end);
      const time =
        (unsigned(
          bytes,
          fields.find((field) => field.id === 0xb3),
        ) *
          scale) /
        1e9;
      const positions = fields.find((field) => field.id === 0xb7);
      if (!positions) throw Error('WebM索引缺少簇位置');
      const position =
        segment.data +
        unsigned(
          bytes,
          elements(bytes, positions.data, positions.end).find((field) => field.id === 0xf1),
        );
      if (!children.some((child) => child.id === 0x1f43b675 && child.offset === position))
        throw Error('WebM索引未指向真实簇');
      return { time, position };
    });
  if (points.length < 24 || points.length > 360 || points[0].time !== 0 || points.at(-1).time < 23)
    throw Error('WebM关键帧索引覆盖不足');
  for (let index = 1; index < points.length; index++) {
    if (
      points[index].time <= points[index - 1].time ||
      points[index].time - points[index - 1].time > 1 + 1 / 15
    )
      throw Error('WebM索引时间不符');
  }
  return { durationSeconds, timecodeScale: scale, seekPoints: points };
}

export function parseSubtitleMediaRange(header, size) {
  if (!Number.isSafeInteger(size) || size < 0) throw Error('媒体长度非法');
  if (header === undefined) return { status: 200, start: 0, end: size - 1, length: size };
  if (typeof header !== 'string' || header.length > 128 || size === 0) return { status: 416 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return { status: 416 };
  const left = match[1] ? Number(match[1]) : null,
    right = match[2] ? Number(match[2]) : null;
  if (
    (left !== null && !Number.isSafeInteger(left)) ||
    (right !== null && !Number.isSafeInteger(right))
  )
    return { status: 416 };
  if (left === null) {
    if (right === 0) return { status: 416 };
    const start = Math.max(0, size - right);
    return { status: 206, start, end: size - 1, length: size - start };
  }
  if (left >= size || (right !== null && right < left)) return { status: 416 };
  const end = Math.min(right ?? size - 1, size - 1);
  return { status: 206, start: left, end, length: end - left + 1 };
}

export function createSubtitleMediaResponder(entries) {
  const routes = new Map(
    entries.map((entry) => [entry.route, { ...entry, bytes: Buffer.from(entry.bytes) }]),
  );
  return (request, response) => {
    const entry = routes.get(request.url);
    if (!entry) return false;
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, { allow: 'GET, HEAD', 'content-length': '0' });
      response.end();
      return true;
    }
    const range = parseSubtitleMediaRange(
      request.method === 'GET' ? request.headers?.range : undefined,
      entry.bytes.length,
    );
    const headers = {
      'content-type': entry.mime,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    };
    if (range.status === 416) {
      response.writeHead(416, {
        ...headers,
        'content-range': 'bytes */' + entry.bytes.length,
        'content-length': '0',
      });
      response.end();
      return true;
    }
    if (range.status === 206)
      headers['content-range'] = `bytes ${range.start}-${range.end}/${entry.bytes.length}`;
    response.writeHead(range.status, { ...headers, 'content-length': String(range.length) });
    response.end(
      request.method === 'HEAD' ? undefined : entry.bytes.subarray(range.start, range.end + 1),
    );
    return true;
  };
}

export function loadSubtitleMediaFixture(root) {
  const manifestFile = path.join(root, 'manifest.json');
  if (fs.statSync(manifestFile).size > 131072) throw Error('媒体清单超预算');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest.version !== 1 || !Array.isArray(manifest.assets) || manifest.assets.length !== 5)
    throw Error('媒体清单非法');
  const entries = manifest.assets.map((entry) => {
    if (
      !entry ||
      !/^(?:media-[ab]\.webm|track-(?:a|a-alt|b)\.vtt)$/.test(entry.name) ||
      entry.route !== '/subtitle-media/' + entry.name ||
      !/^[a-f0-9]{64}$/.test(entry.sha256)
    )
      throw Error('媒体资产清单非法');
    const file = path.join(root, entry.name),
      stat = fs.lstatSync(file);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.size !== entry.bytes ||
      stat.size > 4 * 1048576 ||
      fileSha256(file) !== entry.sha256
    )
      throw Error('媒体资产摘要不符');
    return {
      route: entry.route,
      mime: entry.name.endsWith('.webm') ? 'video/webm' : 'text/vtt; charset=utf-8',
      bytes: fs.readFileSync(file),
    };
  });
  if (new Set(entries.map((entry) => entry.route)).size !== 5) throw Error('媒体资产重复');
  return { manifest, entries, respond: createSubtitleMediaResponder(entries) };
}

export async function generateSubtitleMediaFixture(workspace = process.cwd()) {
  const root = assertControlledPath(
    workspace,
    path.join(
      workspace,
      'log',
      'translation-integration-20261107',
      'subtitle-media-' + randomUUID(),
    ),
  );
  fs.mkdirSync(root);
  const report = {
    version: 1,
    root,
    source: '受控lavfi合成源及人工WebVTT，非用户视频',
    commands: [],
    completed: false,
  };
  const save = () =>
    fs.writeFileSync(path.join(root, 'generation.json'), JSON.stringify(report, null, 2));
  save();
  try {
    const toolchain = await prepareSubtitleMediaToolchain(workspace);
    report.toolchain = toolchain;
    const assets = [],
      videos = [];
    for (const variant of ['a', 'b']) {
      const name = 'media-' + variant + '.webm',
        file = path.join(root, name);
      const args = [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=15:duration=24',
        ...(variant === 'b' ? ['-vf', 'hflip'] : []),
        '-an',
        '-map_metadata',
        '-1',
        '-c:v',
        'libvpx',
        '-b:v',
        '180k',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-threads',
        '1',
        '-g',
        '15',
        '-auto-alt-ref',
        '0',
        '-lag-in-frames',
        '0',
        '-fflags',
        '+bitexact',
        '-flags:v',
        '+bitexact',
        file,
      ];
      const started = performance.now();
      const encoded = spawnSync(toolchain.ffmpeg, args, {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 131072,
      });
      report.commands.push({
        tool: 'ffmpeg',
        variant,
        args,
        elapsedMs: performance.now() - started,
        status: encoded.status,
        errorCode: encoded.error?.code ?? null,
        stderr: encoded.stderr ?? '',
      });
      save();
      if (encoded.status !== 0 || encoded.error) throw Error('合成录播编码失败');
      const inspection = inspectSubtitleWebm(fs.readFileSync(file));
      const probeArgs = [
        '-v',
        'error',
        '-show_entries',
        'format=duration:stream=codec_name,codec_type,width,height,r_frame_rate:packet=pts_time,flags',
        '-show_packets',
        '-select_streams',
        'v:0',
        '-of',
        'json',
        file,
      ];
      const probed = spawnSync(toolchain.ffprobe, probeArgs, {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 1048576,
      });
      report.commands.push({
        tool: 'ffprobe',
        variant,
        args: probeArgs,
        status: probed.status,
        errorCode: probed.error?.code ?? null,
        stderr: probed.stderr ?? '',
      });
      save();
      if (probed.status !== 0 || probed.error) throw Error('合成录播核验失败');
      const metadata = JSON.parse(probed.stdout);
      const stream = metadata.streams?.[0];
      if (
        metadata.streams?.length !== 1 ||
        stream.codec_name !== 'vp8' ||
        stream.width !== 320 ||
        stream.height !== 180 ||
        stream.r_frame_rate !== '15/1' ||
        Math.abs(Number(metadata.format?.duration) - 24) > 1 / 15 ||
        metadata.packets?.length !== 360
      )
        throw Error('合成录播轨道参数不符');
      const keyframes = metadata.packets
        .filter((packet) => packet.flags.includes('K'))
        .map((packet) => Number(packet.pts_time));
      if (
        keyframes.length < 24 ||
        keyframes[0] !== 0 ||
        keyframes.at(-1) < 23 ||
        keyframes.some(
          (time, index) =>
            index > 0 && (time <= keyframes[index - 1] || time - keyframes[index - 1] > 1 + 1 / 15),
        )
      )
        throw Error('合成录播关键帧不符');
      fs.writeFileSync(path.join(root, 'probe-' + variant + '.json'), probed.stdout, {
        flag: 'wx',
      });
      assets.push({
        name,
        route: '/subtitle-media/' + name,
        bytes: fs.statSync(file).size,
        sha256: fileSha256(file),
      });
      videos.push({
        variant,
        inspection,
        keyframes,
        stream,
        durationSeconds: Number(metadata.format.duration),
      });
    }
    const tracks = [
      { name: 'track-a.vtt', media: 'a', cues: SUBTITLE_MEDIA_CUES },
      {
        name: 'track-a-alt.vtt',
        media: 'a',
        cues: SUBTITLE_MEDIA_CUES.map((cue, index) => ({ ...cue, id: 'alt' + (index + 1) })),
      },
      {
        name: 'track-b.vtt',
        media: 'b',
        cues: SUBTITLE_MEDIA_CUES.map((cue, index) => ({
          ...cue,
          id: 'b' + (index + 1),
          ...(index === 0 ? { text: 'Video B: Ada counted ' } : {}),
        })),
      },
    ];
    for (const track of tracks) {
      const file = path.join(root, track.name);
      fs.writeFileSync(file, subtitleFixtureVtt(track.cues), { flag: 'wx' });
      assets.push({
        name: track.name,
        route: '/subtitle-media/' + track.name,
        bytes: fs.statSync(file).size,
        sha256: fileSha256(file),
      });
    }
    const sources = Object.fromEntries(
      ['subtitle-media-toolchain.mjs', 'subtitle-media-fixture.mjs'].map((name) => [
        'tools/translation-qualification/' + name,
        fileSha256(path.join(workspace, 'tools/translation-qualification', name)),
      ]),
    );
    const manifest = {
      version: 1,
      sources,
      toolchain,
      assets,
      videos,
      tracks,
      boundaries: [
        '未运行Electron或真实播放器',
        '无外网字幕/Provider调用',
        '源与命令可重建，未主张跨环境二进制相同',
        'VTT cue id仅夹具元数据，不是产品权限身份',
      ],
    };
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), {
      flag: 'wx',
    });
    loadSubtitleMediaFixture(root);
    report.completed = true;
    save();
    return { root, manifest };
  } catch (error) {
    report.error = String(error.stack ?? error);
    save();
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await generateSubtitleMediaFixture();
  process.stdout.write(
    JSON.stringify({ root: result.root, assets: result.manifest.assets, completed: true }) + '\n',
  );
}

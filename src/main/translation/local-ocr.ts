import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, rmdir, unlink } from 'node:fs/promises';
import { constants, freemem, setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import type { VisualOcrBox } from '../../shared/types/translation-region';
import { copyVerifiedEngineAsset, type LocalEngineAsset } from './local-whisper';
import { exactTranslationRecord as exact } from './text-protocol';
import { isLocalEnginePath, isUnlinkedEnginePath } from './local-engine-path';

const bundleManifests = new Set([
  '4f1967e6cc16ad075c66516903857e7a709d09692326ea1d99f10e1251edfd35',
  '5f7d2a96b9770c82a573a8f72da14c481d135cf14d0a4504eabccd4bb2b4444c',
]);
const models = [
  ['det.onnx', 4_819_340, '8d7522a27e03f4976b412da76905a227bb07fbcfd434e0ae482051bd19f5f9ce'],
  ['rec.onnx', 16_557_224, '89ba7ff3401f752c1ac7cd5647ebfd2eebb60f3d91ee97f7ead71ec37d332acb'],
  ['dict.txt', 74_012, 'd1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b'],
] as const;

async function approvedBundle(
  folder: string,
  signal: AbortSignal,
): Promise<readonly LocalEngineAsset[] | null> {
  const path = join(folder, 'bundle-assets.json');
  if (!(await isUnlinkedEnginePath(path)) || signal.aborted) return null;
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== 18_895) return null;
    const bytes = Buffer.alloc(info.size);
    if (
      (await file.read(bytes)).bytesRead !== bytes.length ||
      !bundleManifests.has(createHash('sha256').update(bytes).digest('hex'))
    )
      return null;
    const manifest = JSON.parse(bytes.toString('utf8')) as {
      files: { path: string; bytes: number; sha256: string }[];
    };
    return manifest.files.map(({ path, bytes, sha256 }) => [path, bytes, sha256]);
  } finally {
    await file.close();
  }
}

export function parseLocalOcr(
  raw: unknown,
  width: number,
  height: number,
): readonly VisualOcrBox[] | null {
  if (
    !exact(raw, ['width', 'height', 'rows']) ||
    raw.width !== width ||
    raw.height !== height ||
    !Array.isArray(raw.rows) ||
    raw.rows.length > 128
  )
    return null;
  const rows: VisualOcrBox[] = [];
  let characters = 0;
  const coordinate = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1000;
  for (const row of raw.rows as unknown[]) {
    if (!exact(row, ['x', 'y', 'width', 'height', 'source', 'confidence'])) return null;
    const { x, y, width, height, source, confidence } = row;
    if (
      !coordinate(x) ||
      !coordinate(y) ||
      !coordinate(width) ||
      !coordinate(height) ||
      !width ||
      !height ||
      x + width > 1000 ||
      y + height > 1000 ||
      typeof source !== 'string' ||
      !source.trim() ||
      source.length > 2048 ||
      /[\p{Cc}\p{Cs}]/u.test(source) ||
      (characters += source.length) > 16_000 ||
      typeof confidence !== 'number' ||
      !(confidence >= 0 && confidence <= 1)
    )
      return null;
    rows.push({
      x,
      y,
      width,
      height,
      source,
      confidence: confidence >= 0.8 ? 'clear' : 'uncertain',
    });
  }
  return rows;
}

export async function recognizeLocalOcr(
  tempDirectory: string,
  runtime: string,
  modelFolder: string,
  png: Buffer,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<readonly VisualOcrBox[] | null> {
  const current = () => !signal.aborted && isCurrent();
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    !current() ||
    freemem() < 1.5 * 1024 ** 3 ||
    png.length < 33 ||
    png.length > 12 * 1024 ** 2
  )
    return null;
  const system = process.env.SystemRoot;
  if (!system || !/^[a-z]:\\[^\r\n]+$/i.test(system)) return null;
  for (const path of [runtime, modelFolder, tempDirectory]) {
    if (!(await isLocalEnginePath(path, signal)) || !current()) return null;
  }
  const bundle = await approvedBundle(runtime, signal);
  if (!bundle || !current()) return null;
  const directory = await mkdtemp(join(tempDirectory, 'aibrowse-ocr-'));
  const engine = join(directory, 'aibrowse-ocr-preview.exe');
  const staged: string[] = [];
  const folders = new Set<string>();
  try {
    const copy = async (source: string, asset: LocalEngineAsset) => {
      if (!current()) throw new Error('本机识别已取消');
      const target = join(directory, asset[0]);
      let parent = dirname(target);
      while (parent !== directory) {
        folders.add(parent);
        parent = dirname(parent);
      }
      await mkdir(dirname(target), { recursive: true });
      staged.push(target);
      await copyVerifiedEngineAsset(source, directory, asset, signal);
    };
    for (const asset of bundle) await copy(join(runtime, asset[0]), asset);
    for (const asset of models)
      await copy(join(modelFolder, asset[0]), ['models/' + asset[0], asset[1], asset[2]]);
    if (!current()) return null;
    const child = spawn(engine, [join(directory, 'models')], {
      cwd: directory,
      env: { SystemRoot: system, PATH: join(system, 'System32'), TEMP: directory, TMP: directory },
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
    });
    const stdout: Buffer[] = [];
    let size = 0,
      failed = false;
    const stop = () => {
      failed = true;
      child.kill();
    };
    child.on('error', () => {
      failed = true;
    });
    child.stdout.on('data', (data: Buffer) => {
      size += data.length;
      if (size > 128_001) stop();
      else stdout.push(data);
    });
    child.stderr.on('data', (data: Buffer) => {
      size += data.length;
      if (size > 128_001) stop();
    });
    child.stdin.on('error', stop);
    try {
      if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      stop();
    }
    const completed = new Promise<number | null>((done) => child.once('close', done));
    child.stdin.end(png);
    if ((await completed) !== 0 || !current() || failed) return null;
    return parseLocalOcr(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(stdout))),
      png.readUInt32BE(16),
      png.readUInt32BE(20),
    );
  } finally {
    await Promise.allSettled(staged.map((file) => unlink(file)));
    for (const folder of [...folders].sort((a, b) => b.length - a.length))
      await rmdir(folder).catch(() => undefined);
    await rmdir(directory).catch(() => undefined);
  }
}

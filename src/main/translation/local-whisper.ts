import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rmdir, unlink } from 'node:fs/promises';
import { constants, freemem, setPriority } from 'node:os';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { audioEndMs, projectTranscription, type TranscribeAudio } from './audio-transcription';
import { isLocalEnginePath, isUnlinkedEnginePath } from './local-engine-path';

const runtime = [
  ['ggml-base.dll', 689664, 'a5241b52206f61c9dfd6f0f53a8ef19076f9528ead2db1e039a66d7e03817bfc'],
  [
    'ggml-cpu-alderlake.dll',
    864256,
    '5a5b11dcd38e321b13f85c95414940db9eab1132be3da6342f03dfb1d8e51bd5',
  ],
  [
    'ggml-cpu-cannonlake.dll',
    908288,
    '2c858781450b52eda95c381232cc65c9e19cbf621cc7b254d8c44fdbab77791e',
  ],
  [
    'ggml-cpu-cascadelake.dll',
    904704,
    'ddf49bb749b34800afcb3d6224544966a05c5d00f1d0b6565bee9f3b010dd53c',
  ],
  [
    'ggml-cpu-haswell.dll',
    866304,
    '6b772e094b8976e22b4c043be86a1a8deda4b50511dc803a693b652c51b24944',
  ],
  [
    'ggml-cpu-icelake.dll',
    904704,
    'bbd87ea5920edc401054848071ad2ef8c96bbf8007c4e4cd0ea82ba9b9e3bd10',
  ],
  [
    'ggml-cpu-sandybridge.dll',
    860672,
    'de2ad5f84c7dfa557d515b3678d6452ce0216590268b2ca79cc537fe87cf239d',
  ],
  [
    'ggml-cpu-skylakex.dll',
    908288,
    '9fa3f9d984ca42d568181dd345072299db2978b328800343218c2c7f000b7152',
  ],
  [
    'ggml-cpu-sse42.dll',
    846848,
    '740fc769ef433985dfdb24a609a42d5acf188abda52287a4d89b89b567507c19',
  ],
  ['ggml-cpu-x64.dll', 850432, '43ccf32b9b70aa4c47d0a12ac2ed3c241e0045571acdad565ecd9d1f99ffc08b'],
  ['ggml.dll', 62464, 'c6e88687d6aa0238f2e834a87958f38d2dc96075a6a7bf6fb8b9cd728a0faed2'],
  ['whisper-cli.exe', 479232, '19b976e037c02c0de712fa26096842d4ebafca03c976b12e8e6123215e7aab58'],
  ['whisper.dll', 1368576, 'b7bb4ba92bd36b8afe0c00059ca6a0f69c6767193bfb5f0761e9ed27b1087803'],
] as const;
const model = [
  'model.bin',
  190085487,
  'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
] as const;
export type LocalEngineAsset = readonly [name: string, bytes: number, sha256: string];

export async function copyVerifiedEngineAsset(
  source: string,
  directory: string,
  [name, size, digest]: LocalEngineAsset,
  signal: AbortSignal,
) {
  if (signal.aborted || !(await isUnlinkedEnginePath(source)))
    throw new Error('本机引擎文件路径不可用');
  if (signal.aborted) throw new Error('本机引擎任务已取消');
  const file = await open(source, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== size) throw new Error('本机转写资产大小不符');
    const check = createHash('sha256');
    let seen = 0;
    const verified = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        seen += chunk.length;
        if (seen > size) {
          done(new Error('本机转写资产超限'));
          return;
        }
        check.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(
      file.createReadStream({ autoClose: false }),
      verified,
      createWriteStream(join(directory, name), { flags: 'wx', mode: 0o600 }),
      { signal },
    );
    if (seen !== size || check.digest('hex') !== digest) throw new Error('本机转写资产摘要不符');
  } finally {
    await file.close();
  }
}

export function projectWhisperOutput(
  raw: string,
  durationSeconds: number,
): ReturnType<typeof projectTranscription> {
  const segments: { start: number; end: number; text: string }[] = [];
  const value = /^(\d{2}):([0-5]\d):([0-5]\d)\.(\d{3})$/;
  const seconds = (time: string) => {
    const match = time.match(value);
    return match
      ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000
      : NaN;
  };
  for (const line of raw.trim().split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = line.match(/^\[([^\]]+) --> ([^\]]+)\]\s+(\S.*)$/u);
    if (!match || segments.length >= 512) return null;
    segments.push({ start: seconds(match[1]), end: seconds(match[2]), text: match[3].trim() });
  }
  const last = segments.at(-1);
  if (last && last.start < durationSeconds && last.end > durationSeconds) {
    const reportedEndMs = Math.round(last.end * 1000);
    // The pinned CLI reports centiseconds and can place the final endpoint past PCM EOF.
    if (reportedEndMs % 10 === 0 && reportedEndMs - audioEndMs(durationSeconds) <= 100) {
      last.end = durationSeconds;
    }
  }
  return projectTranscription(
    { segments, text: segments.map(({ text }) => text).join(' ') },
    durationSeconds,
  );
}

async function runChunk(
  directory: string,
  ...[audio, , language, signal, isCurrent]: Parameters<TranscribeAudio>
) {
  const wave = Buffer.from(await audio.makeBody().arrayBuffer());
  if (signal.aborted || !isCurrent() || freemem() < 3 * 1024 ** 3) return null;
  const trimmed = trimLocalWhisperWave(wave);
  if (!trimmed) return 'no-speech' as const;
  const { bytes, offsetMs, durationSeconds } = trimmed;
  const system = process.env.SystemRoot;
  if (!system || !/^[a-z]:\\[^\r\n]+$/i.test(system)) return null;
  const child = spawn(
    join(directory, 'whisper-cli.exe'),
    [
      '-m',
      join(directory, model[0]),
      '-f',
      '-',
      '-ng',
      '-t',
      '2',
      '-l',
      language,
      '-np',
      '-of',
      'unused-output',
    ],
    {
      cwd: directory,
      env: { SystemRoot: system, PATH: join(system, 'System32'), TEMP: directory, TMP: directory },
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
    },
  );
  let total = 0;
  let failed = false;
  const chunks: Buffer[] = [];
  const stop = () => {
    failed = true;
    child.kill();
  };
  child.stdout.on('data', (value: Buffer) => {
    total += value.length;
    if (total > 256 * 1024) stop();
    else chunks.push(value);
  });
  child.stderr.on('data', (value: Buffer) => {
    total += value.length;
    if (total > 256 * 1024) stop();
  });
  child.on('error', () => {
    failed = true;
  });
  child.stdin.on('error', stop);
  try {
    if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    stop();
  }
  const completion = new Promise<number | null>((done) => child.once('close', done));
  child.stdin.end(bytes);
  if ((await completion) !== 0 || failed || signal.aborted || !isCurrent()) return null;
  const result = projectWhisperOutput(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
    durationSeconds,
  );
  if (!result || result === 'no-speech' || !offsetMs) return result;
  return {
    cues: result.cues.map(({ startMs, endMs, text }) => ({
      startMs: startMs + offsetMs,
      endMs: endMs + offsetMs,
      text,
    })),
  };
}

/** The waveform planner supplies canonical, bounded 16-bit PCM WAV bytes. */
export function trimLocalWhisperWave(
  input: Buffer,
): { bytes: Buffer; offsetMs: number; durationSeconds: number } | null {
  const rate = input.readUInt32LE(24);
  const stride = input.readUInt16LE(32);
  const frames = (input.length - 44) / stride;
  const empty =
    stride === 4
      ? (frame: number) => input.readUInt32LE(44 + frame * stride) === 0
      : (frame: number) => input.readUInt16LE(44 + frame * stride) === 0;
  let first = 0;
  while (first < frames && empty(first)) first++;
  if (first === frames) return null;
  let end = frames;
  while (end > first + 1 && empty(end - 1)) end--;
  const padding = Math.ceil(rate / 4);
  const offsetSeconds = Math.floor(Math.max(0, first - padding) / rate);
  const start = offsetSeconds * rate;
  end = Math.min(frames, end + padding);
  if (start === 0 && end === frames)
    return { bytes: input, offsetMs: 0, durationSeconds: frames / rate };
  const header = Buffer.from(input.subarray(0, 44));
  const samples = input.subarray(44 + start * stride, 44 + end * stride);
  header.writeUInt32LE(samples.length + 36, 4);
  header.writeUInt32LE(samples.length, 40);
  return {
    bytes: Buffer.concat([header, samples]),
    offsetMs: offsetSeconds * 1000,
    durationSeconds: (end - start) / rate,
  };
}

export interface LocalWhisper {
  transcribe: TranscribeAudio;
  isCurrent(): boolean;
  isCredentialCurrent(): boolean;
  close(): Promise<void>;
}

export async function stageWhisper(
  tempDirectory: string,
  runtimeDirectory: string,
  modelFile: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<LocalWhisper | null> {
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    signal.aborted ||
    !isCurrent() ||
    freemem() < 3 * 1024 ** 3
  )
    return null;
  for (const path of [runtimeDirectory, modelFile, tempDirectory]) {
    if (!(await isLocalEnginePath(path, signal)) || !isCurrent()) return null;
  }
  const directory = await mkdtemp(join(resolve(tempDirectory), 'aibrowse-whisper-'));
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await Promise.allSettled([...runtime, model].map((asset) => unlink(join(directory, asset[0]))));
    await rmdir(directory).catch(() => undefined);
  };
  const current = () => !closed && !signal.aborted && isCurrent();
  try {
    for (const asset of runtime) {
      if (!current()) throw new Error('本机转写任务已取消');
      await copyVerifiedEngineAsset(join(runtimeDirectory, asset[0]), directory, asset, signal);
    }
    if (!current()) throw new Error('本机转写任务已取消');
    await copyVerifiedEngineAsset(modelFile, directory, model, signal);
    if (!current()) throw new Error('本机转写任务已取消');
    return {
      transcribe: (...args) => (current() ? runChunk(directory, ...args) : Promise.resolve(null)),
      isCurrent: current,
      isCredentialCurrent: current,
      close,
    };
  } catch {
    await close();
    return null;
  }
}

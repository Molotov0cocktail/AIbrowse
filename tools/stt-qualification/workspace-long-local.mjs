import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { clearTimeout, setTimeout } from 'node:timers';
import { Buffer } from 'node:buffer';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const assessment = path.join(repository, 'log/stt-assessment-20261107');
const fixtureRoot = path.join(assessment, 'prepared-v2/samples');
const mode = process.argv[2];
const continuous = mode === 'continuous';
assert(
  continuous
    ? process.argv.length === 4
    : process.argv.length === 3 && (mode === 'gap' || mode === 'crossing'),
);
const root = path.join(assessment, `workspace-long-${mode}-${randomUUID()}`);
await mkdir(root);
const temporary = path.join(root, 'temp');
await mkdir(temporary);
const fixtures = [
  {
    name: 'en_us-1548',
    offsetMs: 1000,
    sha256: '2aa36d461b9de2ee8bab4cfc489f1c7a80cae32dfc894e8fdac371faaf7f234f',
    keyword: /satellite/giu,
  },
  {
    name: 'en_us-1510',
    offsetMs: mode === 'gap' ? 300_750 : 237_250,
    sha256: '63b2188b0dc3bd9e7c7f502bf41dcf8cef261bedd0cf89a5aafca8d192457b4b',
    keyword: /global warming/giu,
  },
];
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sampleRate = 16_000;
const sampleBytes = 2;
async function sparseSpeech() {
  const durationMs = 310_000;
  const bytes = Buffer.alloc(44 + (durationMs / 1000) * sampleRate * sampleBytes);
  for (const [mark, offset] of [
    ['RIFF', 0],
    ['WAVEfmt ', 8],
    ['data', 36],
  ])
    bytes.write(mark, offset);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * sampleBytes, 28);
  bytes.writeUInt16LE(sampleBytes, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (const { name, offsetMs, sha256 } of fixtures) {
    const wave = await readFile(path.join(fixtureRoot, `${name}.wav`));
    assert.equal(digest(wave), sha256);
    assert.equal(wave.subarray(36, 40).toString('ascii'), 'data');
    assert.equal(wave.readUInt32LE(24), sampleRate);
    wave.copy(bytes, 44 + (offsetMs / 1000) * sampleRate * sampleBytes, 44);
  }
  return bytes;
}
async function continuousSpeech() {
  const audio = await realpath(process.argv[3]);
  const directory = path.dirname(audio);
  assert.equal(path.dirname(directory), await realpath(assessment));
  assert.match(path.basename(directory), /^continuous-public-speech-[a-f0-9]{32}$/u);
  assert.equal(path.basename(audio), 'chapter10.wav');
  const stat = await lstat(audio);
  assert(stat.isFile() && stat.size >= 14 * 1024 * 1024 && stat.size <= 15 * 1024 * 1024);
  const wave = await readFile(audio);
  assert.equal(wave.length, stat.size);
  assert.equal(wave.subarray(36, 40).toString('ascii'), 'data');
  assert.equal(wave.readUInt32LE(24), sampleRate);
  assert.equal(wave.readUInt16LE(22), 1);
  assert.equal(wave.readUInt16LE(34), sampleBytes * 8);
  return wave;
}
const bytes = continuous ? await continuousSpeech() : await sparseSpeech();
const durationMs = ((bytes.length - 44) * 1000) / (sampleRate * sampleBytes);
await writeFile(path.join(root, 'fixture.wav'), bytes, { flag: 'wx' });
const result = {
  mode,
  durationMs,
  bytes: bytes.length,
  inputSha256: digest(bytes),
  chunks: [],
  externalRequests: 0,
};
const compiled = await build({
  stdin: {
    contents: `export { stageWhisper } from './src/main/translation/local-whisper';
export { TranslationWorkspaceService } from './src/main/translation/translation-workspace-service';
export { parseSubtitleFile } from './src/main/translation/subtitle-file';`,
    resolveDir: repository,
  },
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
});
const source = compiled.outputFiles[0].contents;
result.implementationSha256 = digest(source);
const { TranslationWorkspaceService, stageWhisper, parseSubtitleFile } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);
globalThis.fetch = async () => {
  result.externalRequests++;
  throw Error('长文件本机验证拒绝网络传输');
};
const owner = 'controlled-public-speech-fixture';
const id = randomUUID();
const workspace = new TranslationWorkspaceService({
  resolveModel: async () => {
    throw Error('本机转写不得解析在线模型');
  },
  resolveLocalAudio: async (signal, current) => {
    const engine = await stageWhisper(
      temporary,
      path.join(assessment, 'prepared-v2/assets/whisper/Release'),
      path.join(assessment, 'prepared/assets/ggml-small-q5_1.bin'),
      signal,
      current,
    );
    if (!engine) return null;
    return {
      ...engine,
      async transcribe(chunk, ...args) {
        const start = performance.now();
        const output = await engine.transcribe(chunk, ...args);
        result.chunks.push({
          offsetMs: chunk.offsetMs,
          durationSeconds: chunk.durationSeconds,
          elapsedMs: Math.round(performance.now() - start),
          output,
        });
        return output;
      },
    };
  },
  saveSubtitle: async ({ text }, current) => {
    if (!current()) return 'expired';
    await writeFile(path.join(root, 'transcript.srt'), text, { flag: 'wx' });
    return 'saved';
  },
});
const deadline = setTimeout(() => workspace.cancel(id, owner), continuous ? 240_000 : 150_000);
try {
  result.reply = await workspace.start(
    { id, kind: 'local-audio', sourceLanguage: 'en', bytes: Uint8Array.from(bytes).buffer },
    owner,
    () => true,
  );
  if (result.reply.ok && result.reply.result.kind === 'subtitle') {
    result.save = await workspace.save(id, owner, () => true);
    const reopened = parseSubtitleFile(await readFile(path.join(root, 'transcript.srt'), 'utf8'));
    result.reopened = !!reopened;
    const text = result.reply.result.text;
    const anchors = continuous
      ? [/(?:eight|8) or (?:nine|9) in the morning/giu, /clinging hands slipped from me/giu]
      : fixtures.map(({ keyword }) => keyword);
    result.anchorCounts = anchors.map((keyword) => Array.from(text.matchAll(keyword)).length);
    const sharedChecks =
      result.save === 'saved' &&
      result.reopened &&
      result.externalRequests === 0 &&
      result.chunks.length === 2 &&
      result.chunks[0].offsetMs === 0 &&
      result.chunks[1].offsetMs ===
        (result.chunks[0].durationSeconds - (continuous ? 0 : 2)) * 1000 &&
      result.anchorCounts.every((count) => count === 1);
    if (continuous) {
      const timings = reopened?.rows.map(({ timing }) => timing.split(' --> ')) ?? [];
      const monotonic =
        timings.length > 1 &&
        timings.every(
          ([start, end], index) => start < end && (index === 0 || timings[index - 1][1] <= start),
        );
      result.passed = sharedChecks && monotonic && timings.length > 40;
      result.monotonic = monotonic;
      result.cueCount = timings.length;
      result.requiresListeningAndReferenceCheck = true;
    } else {
      const normal = (value) =>
        value
          .toLowerCase()
          .replace(/you['’]re/gu, 'you are')
          .replace(/u\.n\./gu, 'un')
          .replace(/[^a-z ]/gu, '')
          .replace(/ +/gu, ' ')
          .trim();
      const expected =
        'when you call someone who is thousands of miles away you are using a satellite the un also hopes to finalize a fund to help countries affected by global warming to cope with the impacts';
      const secondStart = reopened?.rows.find(({ source }) => /the u\.?n/iu.test(source))?.timing;
      result.completePhrases =
        normal(reopened?.rows.map(({ source }) => source).join(' ') ?? '') === expected;
      result.secondStart = secondStart;
      result.passed =
        sharedChecks &&
        result.completePhrases &&
        secondStart?.startsWith(mode === 'gap' ? '00:05:0' : '00:03:5') &&
        result.chunks[0].durationSeconds === (mode === 'gap' ? 240 : 237);
    }
  }
} finally {
  clearTimeout(deadline);
  await writeFile(path.join(root, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
  process.stdout.write(
    JSON.stringify({
      root,
      mode,
      passed: result.passed === true,
      code: result.reply?.code,
      chunks: result.chunks.map(({ elapsedMs }) => elapsedMs),
      externalRequests: result.externalRequests,
    }) + '\n',
  );
}
if (result.passed !== true) process.exitCode = 1;

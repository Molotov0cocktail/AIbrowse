import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';
import { editCounts, tokenize } from './score.mjs';

assert(
  process.platform === 'win32' && process.argv.length === 3 && path.isAbsolute(process.argv[2]),
);
const repository = fileURLToPath(new URL('../../', import.meta.url));
const assets = await realpath(process.argv[2]);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifestBytes = await readFile(path.join(assets, 'prepared-v2/manifest.json'));
const manifestSha256 = digest(manifestBytes);
assert.equal(manifestSha256, '3fd7b03e8985da7682490a6de03449f7a540bc9ce5a0292a1f38de88c415fe20');
const manifest = JSON.parse(manifestBytes);
const ids = [
  'en_us-1548',
  'en_us-1620',
  'en_us-1510',
  'en_us-1578',
  'cmn_hans_cn-1579',
  'cmn_hans_cn-1605',
  'ja_jp-1519',
  'ja_jp-1608',
];
assert.deepEqual(
  manifest.samples.map(({ id }) => id),
  ids,
);
const evidence = path.join(
  repository,
  'log/stt-assessment-20261107',
  `workspace-quality-${randomUUID()}`,
);
const temporary = path.join(evidence, 'temp');
await mkdir(temporary, { recursive: true });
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
const { TranslationWorkspaceService, stageWhisper, parseSubtitleFile } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);
const reference = {
  en: { errors: 12, units: 78 },
  zh: { errors: 19, units: 79 },
  ja: { errors: 7, units: 127 },
};
const aggregates = {
  en: { errors: 0, units: 0 },
  zh: { errors: 0, units: 0 },
  ja: { errors: 0, units: 0 },
};
const report = {
  manifestSha256,
  implementationSha256: digest(source),
  externalRequests: 0,
  perSampleBudgetMs: 45_000,
  totalBudgetMs: 180_000,
  reference,
  aggregates,
  samples: [],
  passed: false,
};
globalThis.fetch = async () => {
  report.externalRequests++;
  throw new Error('本机质量验证拒绝网络请求');
};
const deadline = performance.now() + report.totalBudgetMs;
const current = () => performance.now() < deadline;
const owner = 'controlled-fleurs-quality';
try {
  for (const sample of manifest.samples) {
    assert(current(), '整批预算耗尽');
    const bytes = await readFile(path.join(assets, 'prepared-v2/samples', sample.id + '.wav'));
    assert(bytes.length >= 44 && bytes.length <= 900_000 && digest(bytes) === sample.sha256);
    const id = randomUUID();
    const srtPath = path.join(evidence, sample.id + '.srt');
    const start = performance.now();
    let chunks = 0;
    const workspace = new TranslationWorkspaceService({
      resolveModel: async () => {
        throw new Error('本机质量验证不得解析在线模型');
      },
      resolveLocalAudio: async (signal, stillCurrent) => {
        const engine = await stageWhisper(
          temporary,
          path.join(assets, 'prepared-v2/assets/whisper/Release'),
          path.join(assets, 'prepared/assets/ggml-small-q5_1.bin'),
          signal,
          stillCurrent,
        );
        if (!engine) return null;
        return {
          ...engine,
          async transcribe(...args) {
            chunks += 1;
            return engine.transcribe(...args);
          },
        };
      },
      saveSubtitle: async ({ text }, stillCurrent) => {
        if (!stillCurrent()) return 'expired';
        await writeFile(srtPath, text, { flag: 'wx' });
        return 'saved';
      },
    });
    const timer = setTimeout(
      () => workspace.cancel(id, owner),
      Math.min(report.perSampleBudgetMs, deadline - start),
    );
    const row = { id: sample.id, language: sample.language, sha256: sample.sha256 };
    report.samples.push(row);
    try {
      const reply = await workspace.start(
        {
          id,
          kind: 'local-audio',
          sourceLanguage: sample.language,
          bytes: Uint8Array.from(bytes).buffer,
        },
        owner,
        current,
      );
      row.chunks = chunks;
      row.elapsedMs = performance.now() - start;
      row.status = reply.ok ? 'completed' : reply.code;
      assert(
        reply.ok &&
          reply.result.kind === 'subtitle' &&
          chunks === 1 &&
          row.elapsedMs < report.perSampleBudgetMs &&
          current(),
      );
      assert.equal(await workspace.save(id, owner, current), 'saved');
      const exported = await readFile(srtPath, 'utf8');
      assert.equal(exported, reply.result.text);
      const parsed = parseSubtitleFile(exported);
      assert(parsed?.rows.length && parsed.rows.length === reply.result.cueCount);
      const timings = parsed.rows.map(({ timing }) => timing.split(' --> '));
      assert(
        timings.every(
          ([startTime, endTime], i) =>
            startTime < endTime && (i === 0 || timings[i - 1][1] <= startTime),
        ),
      );
      const text = parsed.rows
        .map(({ source }) => source)
        .join(sample.language === 'en' ? ' ' : '');
      row.score = editCounts(
        tokenize(sample.reference, sample.language),
        tokenize(text, sample.language),
      );
      row.cues = parsed.rows.length;
      row.reopened = true;
      aggregates[sample.language].errors += row.score.errors;
      aggregates[sample.language].units += row.score.referenceUnits;
    } finally {
      clearTimeout(timer);
      workspace.cancel(id, owner);
    }
  }
  report.passed =
    report.externalRequests === 0 &&
    report.samples.length === 8 &&
    Object.entries(reference).every(
      ([language, expected]) =>
        aggregates[language].units === expected.units &&
        aggregates[language].errors <= expected.errors,
    );
} catch (error) {
  report.failure = error instanceof Error ? error.message.slice(0, 200) : '本机质量验证失败';
} finally {
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(report, null, 2), {
    flag: 'wx',
  });
  process.stdout.write(
    JSON.stringify({
      evidence,
      passed: report.passed,
      samples: report.samples.length,
      aggregates,
      externalRequests: report.externalRequests,
      failure: report.failure,
    }) + '\n',
  );
}
if (!report.passed) process.exitCode = 1;

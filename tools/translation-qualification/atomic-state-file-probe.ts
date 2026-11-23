import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { TranslationAtomicStateStore } from '../../src/main/translation/atomic-state-store';
import {
  GLOSSARY_LIMITS,
  type TranslationGlossary,
} from '../../src/main/translation/glossary-store';
import type { TranslationClientSettings } from '../../src/main/translation/client-settings';

// Synthetic local files only. This probe does not launch Electron or terminate another process.
const output = path.resolve(process.argv[2] ?? '');
const allowed = path.resolve('log/translation-integration-20261107');
const relative = path.relative(allowed, output);
assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative), '输出目录越界');
assert(!fs.existsSync(output), '不得覆盖已有报告');
const root = path.join(allowed, 'atomic-state-measure-' + randomUUID());
fs.mkdirSync(root);
const initial: TranslationClientSettings = {
  service: 'google',
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual',
  translationPosition: 'after',
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
const durations = (values: number[]) => ({
  count: values.length,
  totalMs: values.reduce((sum, value) => sum + value, 0),
  maxMs: Math.max(...values),
  medianMs: [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)],
});
const report: Record<string, unknown> = {
  status: 'RUNNING',
  workspace: path.relative(allowed, root),
  processVersion: process.version,
  platform: process.platform,
  networkRequests: 0,
  providerCalls: 0,
  native: 'NOT RUN',
  processTermination: 'NOT RUN',
  syntheticOnly: true,
  limits: '时长是本次机器观察，验收依据为实际读写字节和重读计数；未证明断电、长期负载或产品装配。',
};
try {
  const store = new TranslationAtomicStateStore(root, initial);
  const entry = { k: 'synthetic', v: 'x'.repeat(4096) };
  const count = Math.floor(
    (GLOSSARY_LIMITS.bytes - 1024) / (Buffer.byteLength(JSON.stringify(entry)) + 1),
  );
  const term: TranslationGlossary = {
    id: 'custom-volume',
    author: 'self',
    name: '仅合成体积样本',
    glossaries: Array.from({ length: count }, () => ({ ...entry })),
  };
  store.commit({ ...store.beginOperation(), glossary: [term] });
  const manifestFile = path.join(root, 'atomic-state-v1', 'manifest.json');
  const originalManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const bytes = Buffer.byteLength(JSON.stringify(store.readGlossary()));
  assert(bytes <= GLOSSARY_LIMITS.bytes && bytes > GLOSSARY_LIMITS.bytes - 8192);
  report.glossary = { bytes, limit: GLOSSARY_LIMITS.bytes, entries: count };
  const beforeRead = store.metrics();
  const reads: number[] = [];
  for (let i = 0; i < 100; i++) {
    const start = performance.now();
    assert.equal(store.readSettings().values.service, 'google');
    reads.push(performance.now() - start);
  }
  const afterRead = store.metrics();
  const readBytes = afterRead.readBytes - beforeRead.readBytes;
  assert.equal(afterRead.glossaryBlockReads - beforeRead.glossaryBlockReads, 0);
  assert(readBytes < 1024 * 1024, '热设置读取重新扫描大块');
  report.hotSettingsReads = { ...durations(reads), readBytes, glossaryBlockReads: 0 };
  const writes: number[] = [];
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    store.commit({
      ...store.beginOperation(),
      settings: { ...initial, targetLanguage: i % 2 ? 'en' : 'ja' },
    });
    writes.push(performance.now() - start);
  }
  const afterWrite = store.metrics();
  const writtenBytes = afterWrite.writtenBytes - afterRead.writtenBytes;
  assert.equal(afterWrite.glossaryBlockReads - afterRead.glossaryBlockReads, 0);
  assert(writtenBytes < 20 * (16384 + 4096), '小设置写发生大块重写');
  const nextManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.deepEqual(nextManifest.glossary, originalManifest.glossary);
  report.smallSettingsWrites = {
    ...durations(writes),
    writtenBytes,
    readBytes: afterWrite.readBytes - afterRead.readBytes,
    glossaryBlockReads: 0,
    glossaryReferenceUnchanged: true,
  };
  const reopenedStart = performance.now();
  const reopened = new TranslationAtomicStateStore(root, initial);
  assert.equal(reopened.readSettings().revision, 20);
  assert.equal(reopened.metrics().glossaryBlockReads, 1);
  report.coldReopen = { durationMs: performance.now() - reopenedStart, ...reopened.metrics() };
  report.garbageCollection = reopened.collectGarbage();
  assert.equal(reopened.readGlossary().terms[0]?.glossaries?.length, count);
  report.status = 'PASS_FIXED_PARTICIPANT_FILE_PROBE';
} catch (error) {
  report.status = 'FAIL';
  report.error =
    error instanceof Error ? { name: error.name, message: error.message } : { name: 'unknown' };
  process.exitCode = 1;
} finally {
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
}

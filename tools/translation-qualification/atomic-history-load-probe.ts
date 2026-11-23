import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { TranslationAtomicStateStore } from '../../src/main/translation/atomic-state-store';
import {
  GLOSSARY_LIMITS,
  type TranslationGlossary,
} from '../../src/main/translation/glossary-store';

const root = path.resolve(process.argv[2] ?? '');
assert.equal(path.dirname(root), path.resolve('log/translation-integration-20261107'));
assert(/^atomic-history-load-[a-f0-9-]{36}$/.test(path.basename(root)));
const initial = {
  service: 'google' as const,
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN' as const,
  translationMode: 'dual' as const,
  translationPosition: 'after' as const,
  translationTheme: 'none' as const,
  pcFloatBall: { enable: true },
};
const store = new TranslationAtomicStateStore(root, initial);
const terms: TranslationGlossary[] = Array.from({ length: 128 }, (_, lib) => ({
  id: 'custom-' + lib,
  author: 'self',
  name: '界'.repeat(256),
  glossaries: Array.from({ length: lib < 32 ? 157 : 156 }, (_, i) => ({
    k: 'key-' + lib + '-' + i,
    v: 'x'.repeat(320),
    tl: 'zh-CN',
    domain: 'synthetic',
  })),
}));
const targetBytes = GLOSSARY_LIMITS.bytes - 8192;
let remaining = targetBytes - Buffer.byteLength(JSON.stringify(terms));
assert(remaining > 0);
for (const term of terms)
  for (const entry of term.glossaries!) {
    const extra = Math.min(4096 - entry.v!.length, remaining);
    entry.v += 'x'.repeat(extra);
    remaining -= extra;
  }
assert.equal(remaining, 0);
assert.equal(
  terms.reduce((sum, t) => sum + t.glossaries!.length, 0),
  20000,
);
const started = performance.now();
const memoryBefore = process.memoryUsage();
const durations: number[] = [];
for (let batch = 0; batch < 12; batch++) {
  const at = performance.now();
  for (const term of terms) term.order = batch;
  store.commit({ ...store.beginOperation(), glossary: terms });
  durations.push(performance.now() - at);
}
assert.equal(store.listHistory('glossary').total, 1280);
const manifestFile = path.join(root, 'atomic-state-v1', 'manifest.json');
const before = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const metricsBefore = store.metrics();
const settingsAt = performance.now();
store.commit({ ...store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } });
const settingsDuration = performance.now() - settingsAt;
const after = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
assert.deepEqual(after.glossary, before.glossary);
assert.deepEqual(after.termHistory, before.termHistory);
const settingsMetrics = Object.fromEntries(
  Object.entries(store.metrics()).map(([key, value]) => [
    key,
    value - metricsBefore[key as keyof typeof metricsBefore],
  ]),
);
assert.equal(settingsMetrics.glossaryBlockReads, 0);
assert(settingsMetrics.writtenBytes! < 32768);
store.collectGarbage();
const reopenAt = performance.now();
const reopened = new TranslationAtomicStateStore(root, initial);
assert.equal(reopened.listHistory('glossary').total, 1280);
const reopenDuration = performance.now() - reopenAt;
const blockRoot = path.join(root, 'atomic-state-v1', 'blocks');
const diskBytes = fs
  .readdirSync(blockRoot)
  .reduce(
    (sum, name) => sum + fs.statSync(path.join(blockRoot, name)).size,
    fs.statSync(manifestFile).size,
  );
assert(diskBytes < 96 * 1024 * 1024);
const report = {
  pass: true,
  libraries: 128,
  entries: 20000,
  canonicalInputBytes: Buffer.byteLength(JSON.stringify(terms)),
  historyItems: 1280,
  historyBatches: 10,
  diskBytes,
  durationsMs: durations,
  settingsDurationMs: settingsDuration,
  settingsMetrics,
  reopenDurationMs: reopenDuration,
  totalDurationMs: performance.now() - started,
  memoryBefore,
  memoryAfter: process.memoryUsage(),
  network: 0,
  provider: 0,
  native: 'NOT RUN',
};
fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
process.stdout.write(JSON.stringify(report) + '\n');

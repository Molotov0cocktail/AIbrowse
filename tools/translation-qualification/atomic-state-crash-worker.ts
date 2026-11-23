import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import {
  TranslationAtomicStateStore,
  type AtomicStateCheckpoint,
  type AtomicStateCommit,
} from '../../src/main/translation/atomic-state-store';
import type { TranslationClientSettings } from '../../src/main/translation/client-settings';

// Root schedules this worker. It must never point at a real profile or launch Electron.
const mode = process.argv[2];
const root = path.resolve(process.argv[3] ?? '');
const log = path.resolve('log/translation-integration-20261107');
assert.equal(path.dirname(root), log, '只允许指定受控日志目录');
assert(/^atomic-state-crash-[a-f0-9-]{36}$/.test(path.basename(root)), '必须独占合成工作区');
assert(['initialize', 'commit', 'inspect', 'retry'].includes(mode ?? ''), '未知工作模式');
const point = process.argv[4];
const points: AtomicStateCheckpoint[] = [
  'block-written',
  'block-synced',
  'block-linked',
  'block-published',
  'bootstrap-prepared',
  'marker-published',
  'directory-published',
  'marker-active',
  'manifest-synced',
  'before-manifest-publish',
  'manifest-published',
];
if (mode === 'initialize' || mode === 'commit') {
  assert(
    points.some((value) => value === point),
    '未知终止检查点',
  );
  assert(!fs.existsSync(root), '不能复用或覆盖已有崩溃场');
  fs.mkdirSync(root);
} else {
  assert(fs.existsSync(root), '恢复场不存在');
  const reached = JSON.parse(fs.readFileSync(path.join(root, 'reached.json'), 'utf8'));
  assert(
    Object.keys(reached).length === 1 && points.includes(reached.checkpoint),
    '缺少实际终止检查点回执',
  );
}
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
let armed = mode === 'initialize';
const store = new TranslationAtomicStateStore(root, initial, (checkpoint) => {
  if (armed && checkpoint === point) {
    fs.writeFileSync(path.join(root, 'reached.json'), JSON.stringify({ checkpoint }), {
      flag: 'wx',
    });
    process.exit(91);
  }
});
const requestFile = path.join(root, 'operation.json');
if (mode === 'commit') {
  const request: AtomicStateCommit = {
    ...store.beginOperation(),
    settings: { ...initial, targetLanguage: 'ja' },
    glossary: [
      {
        id: 'custom-crash',
        author: 'self',
        name: '合成终止样本',
        glossaries: [{ k: 'fixture', v: '合成' }],
      },
    ],
  };
  fs.writeFileSync(requestFile, JSON.stringify(request), { flag: 'wx' });
  armed = true;
  store.commit(request);
}
if (mode === 'initialize' || mode === 'commit') throw Error('指定终止检查点未命中');
const request: AtomicStateCommit | null = fs.existsSync(requestFile)
  ? JSON.parse(fs.readFileSync(requestFile, 'utf8'))
  : null;
if (mode === 'retry') {
  assert(request, '该场没有提交请求');
  store.commit(request);
}
const snapshot = store.readPair();
const result = {
  mode,
  generation: snapshot.generation,
  settingsRevision: snapshot.settingsRevision,
  glossaryRevision: snapshot.glossaryRevision,
  targetLanguage: snapshot.settings.values.targetLanguage,
  terms: snapshot.glossary.terms.length,
  operation: request ? store.operationStatus(request.operationId) : null,
  networkRequests: 0,
  providerCalls: 0,
  native: 'NOT RUN',
};
fs.writeFileSync(path.join(root, mode + '.json'), JSON.stringify(result, null, 2) + '\n', {
  flag: 'wx',
});
process.stdout.write(JSON.stringify(result) + '\n');

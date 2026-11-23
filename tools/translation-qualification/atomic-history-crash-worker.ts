import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  TranslationAtomicStateStore,
  type AtomicStateCheckpoint,
  type AtomicStateCommit,
} from '../../src/main/translation/atomic-state-store';

const [mode, location, scenario, checkpoint, ordinalText] = process.argv.slice(2);
const root = path.resolve(location ?? '');
assert.equal(path.dirname(root), path.resolve('log/translation-integration-20261107'));
assert(/^atomic-history-crash-[a-f0-9-]{36}$/.test(path.basename(root)));
assert(['crash', 'inspect', 'retry'].includes(mode ?? ''));
assert(['history', 'upgrade', 'delete'].includes(scenario ?? ''));
const points: AtomicStateCheckpoint[] = [
  'block-written',
  'block-synced',
  'block-linked',
  'block-published',
  'manifest-synced',
  'before-manifest-publish',
  'manifest-published',
];
assert(points.includes(checkpoint as AtomicStateCheckpoint));
const ordinal = Number(ordinalText);
assert(Number.isSafeInteger(ordinal) && ordinal >= 1 && ordinal <= 4);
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
const term = {
  id: 'custom-synthetic',
  author: 'self' as const,
  name: '旧',
  glossaries: [{ k: 'key', v: '词' }],
};
let armed = false,
  seen = 0;
function stop(point: AtomicStateCheckpoint) {
  if (armed && checkpoint === point && ++seen === ordinal) {
    fs.writeFileSync(path.join(root, 'reached.json'), JSON.stringify({ point, ordinal }), {
      flag: 'wx',
    });
    process.exit(91);
  }
}
const requestFile = path.join(root, 'request.json');
if (mode === 'crash') {
  assert(!fs.existsSync(root));
  const store = new TranslationAtomicStateStore(root, initial, stop);
  store.commit({ ...store.beginOperation(), glossary: [term] });
  if (scenario === 'upgrade') {
    const manifest = path.join(root, 'atomic-state-v1', 'manifest.json');
    const old = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        version: 1,
        storeId: old.storeId,
        generation: old.generation,
        settings: old.settings,
        glossary: old.glossary,
        operation: old.operation,
      }),
    );
    armed = true;
    new TranslationAtomicStateStore(root, initial, stop);
  } else {
    if (scenario === 'delete')
      store.commit({ ...store.beginOperation(), glossary: [{ ...term, name: '新' }] });
    const request: AtomicStateCommit =
      scenario === 'history'
        ? {
            ...store.beginOperation(),
            operationKind: 'backup-import',
            settings: { ...initial, targetLanguage: 'ja' },
            glossary: [{ ...term, name: '新' }],
          }
        : {
            ...store.beginOperation(),
            operationKind: 'history-delete',
            deleteHistory: {
              kind: 'glossary',
              historyId: store.listHistory('glossary').items[0]!.historyId,
            },
          };
    fs.writeFileSync(requestFile, JSON.stringify(request), { flag: 'wx' });
    armed = true;
    store.commit(request);
  }
  throw Error('未命中预定终止点');
}
assert(fs.existsSync(path.join(root, 'reached.json')));
const store = new TranslationAtomicStateStore(root, initial);
const request: AtomicStateCommit | null = fs.existsSync(requestFile)
  ? JSON.parse(fs.readFileSync(requestFile, 'utf8'))
  : null;
if (mode === 'retry' && request) store.commit(request);
const published = checkpoint === 'manifest-published' || mode === 'retry';
const snapshot = store.readPair();
assert.equal(
  snapshot.generation,
  scenario === 'upgrade' ? 2 : scenario === 'history' ? (published ? 3 : 2) : published ? 4 : 3,
);
assert.equal(
  snapshot.settings.values.targetLanguage,
  scenario === 'history' && published ? 'ja' : 'zh-CN',
);
assert.equal(
  snapshot.glossary.terms[0]!.name,
  scenario === 'delete' || (scenario === 'history' && published) ? '新' : '旧',
);
assert.equal(store.listHistory('settings').total, scenario === 'history' && published ? 1 : 0);
assert.equal(
  store.listHistory('glossary').total,
  scenario === 'history' ? (published ? 1 : 0) : scenario === 'delete' ? (published ? 0 : 1) : 0,
);
if (request)
  assert.equal(
    store.operationStatus(request.operationId).status,
    published ? 'committed' : 'not-committed',
  );
const result = {
  pass: true,
  mode,
  scenario,
  checkpoint,
  ordinal,
  generation: snapshot.generation,
  receipt: request ? store.operationStatus(request.operationId).status : null,
  native: 'NOT RUN',
  network: 0,
  provider: 0,
};
fs.writeFileSync(path.join(root, mode + '.json'), JSON.stringify(result), { flag: 'wx' });
process.stdout.write(JSON.stringify(result) + '\n');

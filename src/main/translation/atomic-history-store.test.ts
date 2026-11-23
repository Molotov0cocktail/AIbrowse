import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { TranslationAtomicStateStore, type AtomicStateCheckpoint } from './atomic-state-store';
import type { TranslationClientSettings } from './client-settings';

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
function fixture(checkpoint?: (point: AtomicStateCheckpoint) => void) {
  const root = path.resolve(
    'log/translation-integration-20261107/atomic-history-source-' + randomUUID(),
  );
  const store = new TranslationAtomicStateStore(root, initial, checkpoint);
  const manifest = path.join(root, 'atomic-state-v1', 'manifest.json');
  return { root, store, manifest, blocks: path.join(root, 'atomic-state-v1', 'blocks') };
}
const term = {
  id: 'custom-one',
  author: 'self' as const,
  name: '合成',
  glossaries: [{ k: 'old', v: '旧' }],
};
afterEach(() => vi.restoreAllMocks());

it('重启后的近期操作仅返回固定已提交元数据，列表和详情返回独立副本', () => {
  const f = fixture();
  const request = {
    ...f.store.beginOperation(),
    operationKind: 'backup-import' as const,
    settings: { ...initial, targetLanguage: 'ja' },
    glossary: [term],
  };
  f.store.commit(request);
  f.store.commit({ ...f.store.beginOperation(), settings: initial });
  const reopened = new TranslationAtomicStateStore(f.root, initial);
  expect(reopened.recentOperations()).toEqual([
    { operationId: request.operationId, kind: 'backup-import', generation: 2 },
  ]);
  const items = reopened.listHistory('settings').items;
  const old = reopened.readHistory('settings', items[0]!.historyId)!;
  old.value.targetLanguage = 'fr';
  expect(reopened.readHistory('settings', items[0]!.historyId)!.value.targetLanguage).toBe('ja');
  items[0]!.reason = 'history-delete';
  expect(reopened.listHistory('settings').items[0]!.reason).toBe('ordinary');
  for (const options of [
    { limit: 0 },
    { limit: 51 },
    { offset: -1 },
    { offset: 1281 },
    { limit: undefined },
  ])
    expect(() => reopened.listHistory('settings', options)).toThrow('invalid');
});

it('严格v1迁移保留storeId/generation/旧intent且不重读legacy', () => {
  const f = fixture();
  const request = { ...f.store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } };
  f.store.commit(request);
  const previous = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
  const legacy = {
    version: 1,
    storeId: previous.storeId,
    generation: previous.generation,
    settings: previous.settings,
    glossary: previous.glossary,
    operation: previous.operation,
  };
  fs.writeFileSync(f.manifest, JSON.stringify(legacy));
  fs.writeFileSync(path.join(f.root, 'client.json'), '无效旧文件不可重新读取');
  const migrated = new TranslationAtomicStateStore(f.root, initial);
  expect(migrated.readPair().generation).toBe(legacy.generation);
  expect(migrated.listHistory('settings').total).toBe(0);
  expect(migrated.commit(request).status).toBe('committed');
  const next = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
  expect(next).toMatchObject({ ...legacy, version: 2, receipts: [] });
});

it.each([
  'block-written',
  'block-synced',
  'block-linked',
  'block-published',
  'manifest-synced',
  'before-manifest-publish',
  'manifest-published',
] as const)('v1升级%s失败保持旧布局或完整新布局，下一实例可恢复', (point) => {
  const f = fixture();
  const current = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
  const legacy = {
    version: 1,
    storeId: current.storeId,
    generation: current.generation,
    settings: current.settings,
    glossary: current.glossary,
    operation: current.operation,
  };
  fs.writeFileSync(f.manifest, JSON.stringify(legacy));
  expect(
    () =>
      new TranslationAtomicStateStore(f.root, initial, (p) => {
        if (p === point) throw Error('合成升级故障');
      }),
  ).toThrow();
  const after = new TranslationAtomicStateStore(f.root, initial);
  expect(after.readPair()).toEqual(f.store.readPair());
  expect(after.listHistory('settings').total).toBe(0);
});

it.each([1, 2, 3, 4])('联合提交第%d个块失败不能半写数据或历史', (ordinal) => {
  let armed = false,
    seen = 0;
  const f = fixture((p) => {
    if (armed && p === 'block-published' && ++seen === ordinal) throw Error('合成块故障');
  });
  f.store.commit({ ...f.store.beginOperation(), glossary: [term] });
  const before = f.store.readPair();
  const request = {
    ...f.store.beginOperation(),
    operationKind: 'backup-import' as const,
    settings: { ...initial, targetLanguage: 'ja' },
    glossary: [{ ...term, name: '新名字' }],
  };
  armed = true;
  expect(() => f.store.commit(request)).toThrow();
  const other = new TranslationAtomicStateStore(f.root, initial);
  expect(other.readPair()).toEqual(before);
  expect(other.listHistory('settings').total).toBe(0);
  expect(other.listHistory('glossary').total).toBe(0);
  expect(other.operationStatus(request.operationId).status).toBe('not-committed');
  other.commit(request);
  expect(other.listHistory('settings').items[0]!.operationId).toBe(request.operationId);
  expect(other.listHistory('glossary').items[0]!.operationId).toBe(request.operationId);
});

it('发布后回调异常可重开确认，后继普通操作不覆盖回执', () => {
  let armed = false;
  const f = fixture((p) => {
    if (armed && p === 'manifest-published') throw Error('合成回调丢失');
  });
  const request = {
    ...f.store.beginOperation(),
    operationKind: 'backup-import' as const,
    settings: { ...initial, targetLanguage: 'ja' },
    glossary: [term],
  };
  armed = true;
  expect(() => f.store.commit(request)).toThrow();
  const other = new TranslationAtomicStateStore(f.root, initial);
  other.commit({ ...other.beginOperation(), settings: initial });
  expect(other.operationStatus(request.operationId).status).toBe('committed');
  const before = other.readPair();
  other.commit(request);
  expect(other.readPair()).toEqual(before);
});

it('未知占用计入128MiB预算，拒绝后当前状态仍可读且未知字节保留', () => {
  const f = fixture(),
    before = f.store.readPair();
  const unknown = path.join(path.dirname(f.manifest), 'unknown.data');
  const fd = fs.openSync(unknown, 'wx');
  try {
    fs.ftruncateSync(fd, 128 * 1024 * 1024);
  } finally {
    fs.closeSync(fd);
  }
  expect(() =>
    f.store.commit({ ...f.store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } }),
  ).toThrow('budget');
  expect(f.store.readPair()).toEqual(before);
  expect(fs.statSync(unknown).size).toBe(128 * 1024 * 1024);
});

it('历史块引用损坏不是空历史，缓存后外部替换也失败关闭', () => {
  const f = fixture();
  f.store.commit({ ...f.store.beginOperation(), glossary: [term] });
  f.store.commit({ ...f.store.beginOperation(), glossary: [] });
  expect(f.store.listHistory('glossary').total).toBe(1);
  const manifest = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
  const index = JSON.parse(fs.readFileSync(path.join(f.blocks, manifest.termHistory.name), 'utf8'));
  fs.writeFileSync(path.join(f.blocks, index.state.batches[0].reference.name), '损坏');
  expect(() => f.store.readPair()).toThrow();
  expect(() => new TranslationAtomicStateStore(f.root, initial)).toThrow();
});

it('索引schema与回执严格闭合，合法hash不能掩盖递归引用', () => {
  const f = fixture();
  const manifest = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
  const indexFile = path.join(f.blocks, manifest.settingsHistory.name);
  const bytes = Buffer.from(
    JSON.stringify({
      version: 1,
      kind: 'settingsHistory',
      genesis: false,
      state: { entries: [], secret: '合成未授权字段' },
    }),
  );
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const name = 'settingsHistory-' + randomUUID() + '-' + sha256 + '.json';
  fs.writeFileSync(path.join(f.blocks, name), bytes);
  fs.writeFileSync(f.manifest, JSON.stringify({ ...manifest, settingsHistory: { name, sha256 } }));
  expect(() => f.store.readPair()).toThrow('corrupt');
  fs.writeFileSync(f.manifest, JSON.stringify({ ...manifest, receipts: [{ id: 'invalid' }] }));
  expect(() => f.store.readPair()).toThrow('corrupt');
  expect(fs.existsSync(indexFile)).toBe(true);
});

it('两个pin保护所有旧历史，第三个拒绝且重复dispose不移除后继pin', () => {
  const f = fixture();
  f.store.commit({ ...f.store.beginOperation(), glossary: [term] });
  f.store.commit({ ...f.store.beginOperation(), glossary: [] });
  const before = fs.readdirSync(f.blocks);
  const pin = f.store.pin(),
    second = f.store.pin();
  expect(() => f.store.pin()).toThrow('budget');
  try {
    const id = f.store.listHistory('glossary').items[0]!.historyId;
    f.store.commit({
      ...f.store.beginOperation(),
      operationKind: 'history-delete',
      deleteHistory: { kind: 'glossary', historyId: id },
    });
    f.store.collectGarbage();
    const manifest = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
    expect(
      before
        .filter((n) => n.startsWith('glossary-'))
        .some((n) => n !== manifest.glossary.name && fs.existsSync(path.join(f.blocks, n))),
    ).toBe(true);
  } finally {
    pin.dispose();
    second.dispose();
  }
  const next = f.store.pin();
  pin.dispose();
  try {
    f.store.collectGarbage();
    expect(f.store.readPair()).toBeDefined();
  } finally {
    next.dispose();
  }
});

it('GC中manifest变化立即停止本轮，不继续删除后续孤儿', () => {
  let armed = false,
    attempts = 0;
  const f = fixture((p) => {
    if (armed && p === 'before-gc-delete') {
      attempts++;
      fs.writeFileSync(f.manifest, fs.readFileSync(f.manifest));
    }
  });
  for (let i = 0; i < 4; i++)
    f.store.commit({ ...f.store.beginOperation(), settings: initial, touchSettings: true });
  armed = true;
  expect(f.store.collectGarbage().removed).toBe(0);
  expect(attempts).toBe(1);
});

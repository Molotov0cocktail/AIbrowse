import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  TranslationAtomicStateStore,
  type AtomicStateCheckpoint,
} from '../../src/main/translation/atomic-state-store';
import type { TranslationClientSettings } from '../../src/main/translation/client-settings';
import { GLOSSARY_LIMITS } from '../../src/main/translation/glossary-store';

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
type Ref = { name: string; sha256: string };
type Manifest = {
  version: number;
  storeId: string;
  generation: number;
  settings: Ref;
  glossary: Ref;
  settingsHistory: Ref;
  termHistory: Ref;
  operation: { id: string; intent: string } | null;
  receipts: unknown[];
};
type History = { state: { entries?: { reference: Ref }[]; batches?: { reference: Ref }[] } };
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
function fixture(checkpoint?: (point: AtomicStateCheckpoint) => void) {
  const root = path.resolve(
    'log/translation-integration-20261107/atomic-history-independent-' + randomUUID(),
  );
  const store = new TranslationAtomicStateStore(root, initial, checkpoint);
  const manifest = path.join(root, 'atomic-state-v1/manifest.json');
  const blocks = path.join(root, 'atomic-state-v1/blocks');
  const read = (): Manifest => JSON.parse(fs.readFileSync(manifest, 'utf8')) as Manifest;
  const graph = () => {
    const m = read();
    const s = JSON.parse(
      fs.readFileSync(path.join(blocks, m.settingsHistory.name), 'utf8'),
    ) as History;
    const t = JSON.parse(fs.readFileSync(path.join(blocks, m.termHistory.name), 'utf8')) as History;
    return [
      ...new Set(
        [
          m.settings,
          m.glossary,
          m.settingsHistory,
          m.termHistory,
          ...s.state.entries!.map((e) => e.reference),
          ...t.state.batches!.map((e) => e.reference),
        ].map((r) => r.name),
      ),
    ];
  };
  return { root, store, manifest, blocks, read, graph };
}
const term = (name: string) => ({
  id: 'custom-review',
  name,
  author: 'self' as const,
  glossaries: [{ k: 'k', v: name }],
});

it('精确8MiB持久词库可提交重开，同一合法结构多一字节拒绝且保留旧态', () => {
  const f = fixture();
  const now = vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
  try {
    const library = {
      ...term('精确字节边界'),
      glossaries: Array.from({ length: 2100 }, (_, i) => ({ k: String(i), v: 'x'.repeat(3900) })),
      lastUserOpTime: '1800000000000',
    };
    const expected = { version: 1, revision: 1, clock: 1800000000000, terms: [library] };
    let remaining = GLOSSARY_LIMITS.bytes - Buffer.byteLength(JSON.stringify(expected));
    expect(remaining).toBeGreaterThan(0);
    for (const entry of library.glossaries) {
      const fill = Math.min(remaining, 4096 - entry.v.length);
      entry.v += 'x'.repeat(fill);
      remaining -= fill;
    }
    expect(remaining).toBe(0);
    expect(Buffer.byteLength(JSON.stringify(expected))).toBe(GLOSSARY_LIMITS.bytes);
    f.store.commit({ ...f.store.beginOperation(), glossary: [library] });
    const second = new TranslationAtomicStateStore(f.root, initial);
    expect(second.readGlossary()).toEqual(expected);
    second.commit({ ...second.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } });
    const before = second.readPair();
    library.glossaries.find((entry) => entry.v.length < 4096)!.v += 'x';
    expect(() => second.commit({ ...second.beginOperation(), glossary: [library] })).toThrow(
      'budget',
    );
    expect(second.readPair()).toEqual(before);
  } finally {
    now.mockRestore();
  }
});

it('第十条历史淘汰前发布失败保留全部旧图，GC后原ID重试才一起淘汰', () => {
  let armed = false;
  const f = fixture((p) => {
    if (armed && p === 'before-manifest-publish') throw Error('独立合成淘汰失败');
  });
  for (let i = 0; i < 11; i++)
    f.store.commit({
      ...f.store.beginOperation(),
      glossary: [term(String(i))],
      settings: { ...initial, targetLanguage: i % 2 ? 'ja' : 'fr' },
    });
  const old = f.store.readPair(),
    history = f.store.listHistory('glossary'),
    graph = f.graph();
  const request = {
    ...f.store.beginOperation(),
    operationKind: 'backup-import' as const,
    glossary: [term('restore')],
    settings: initial,
  };
  armed = true;
  expect(() => f.store.commit(request)).toThrow();
  const second = new TranslationAtomicStateStore(f.root, initial);
  second.collectGarbage();
  expect(second.readPair()).toEqual(old);
  expect(second.listHistory('glossary')).toEqual(history);
  expect(graph.every((n) => fs.existsSync(path.join(f.blocks, n)))).toBe(true);
  second.commit(request);
  expect(second.operationStatus(request.operationId).status).toBe('committed');
  expect(second.listHistory('glossary').total).toBe(10);
  expect(second.readHistory('glossary', history.items.at(-1)!.historyId)).toBeNull();
  expect(
    second.readHistory('glossary', second.listHistory('glossary').items[0]!.historyId)?.value.name,
  ).toBe('10');
});

it('不同实例pin保护完整旧历史图，重复释放不能撤销后来pin', () => {
  const f = fixture();
  for (let i = 0; i < 3; i++)
    f.store.commit({
      ...f.store.beginOperation(),
      glossary: [term(String(i))],
      settings: { ...initial, targetLanguage: i % 2 ? 'ja' : 'fr' },
    });
  const second = new TranslationAtomicStateStore(f.root, initial);
  const disposed = f.store.pin();
  disposed.dispose();
  const active = second.pin(),
    graph = f.graph();
  disposed.dispose();
  try {
    for (let i = 0; i < 12; i++)
      f.store.commit({
        ...f.store.beginOperation(),
        glossary: [term('next-' + i)],
        settings: { ...initial, targetLanguage: i % 2 ? 'ja' : 'fr' },
      });
    f.store.collectGarbage();
    expect(graph.every((n) => fs.existsSync(path.join(f.blocks, n)))).toBe(true);
    expect(active.snapshot.glossary.terms[0]!.name).toBe('2');
  } finally {
    active.dispose();
  }
  f.store.collectGarbage();
  const current = new Set(f.graph());
  expect(
    graph.filter((n) => !current.has(n)).every((n) => !fs.existsSync(path.join(f.blocks, n))),
  ).toBe(true);
});

it('已有历史正文被加硬链接时缓存及另一个实例都拒绝并保留字节', () => {
  const f = fixture();
  f.store.commit({ ...f.store.beginOperation(), glossary: [term('old')] });
  f.store.commit({ ...f.store.beginOperation(), glossary: [term('new')] });
  const m = f.read(),
    index = JSON.parse(fs.readFileSync(path.join(f.blocks, m.termHistory.name), 'utf8')) as History;
  const file = path.join(f.blocks, index.state.batches![0]!.reference.name);
  const bytes = fs.readFileSync(file);
  f.store.listHistory('glossary');
  fs.linkSync(file, path.join(f.root, 'external-hardlink'));
  expect(() => f.store.readSettings()).toThrow('unsafe-path');
  expect(() => new TranslationAtomicStateStore(f.root, initial)).toThrow('unsafe-path');
  expect(fs.readFileSync(file)).toEqual(bytes);
});

it('GC检查后孤儿被同字节替换仍拒绝删除，unknown与硬链接原件保留', () => {
  let armed = false,
    changed = false,
    orphan = '';
  const f = fixture((p) => {
    if (armed && !changed && p === 'before-gc-delete') {
      changed = true;
      fs.renameSync(orphan, orphan + '.saved');
      fs.copyFileSync(orphan + '.saved', orphan);
    }
  });
  const original = f.read().settings.name;
  f.store.commit({ ...f.store.beginOperation(), settings: initial, touchSettings: true });
  orphan = path.join(f.blocks, original);
  const unknown = path.join(f.blocks, 'unknown.data');
  fs.writeFileSync(unknown, '未知字节');
  armed = true;
  expect(f.store.collectGarbage().failed).toBeGreaterThan(0);
  expect(fs.existsSync(orphan)).toBe(true);
  fs.linkSync(orphan, path.join(f.root, 'external-link'));
  expect(f.store.collectGarbage().failed).toBeGreaterThan(0);
  expect(fs.readFileSync(unknown, 'utf8')).toBe('未知字节');
  expect(f.store.readSettings().revision).toBe(1);
});

it('合法索引hash内的悬空引用不能被当空历史且不回读legacy', () => {
  const f = fixture();
  f.store.commit({ ...f.store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } });
  const m = f.read();
  const index = JSON.parse(
    fs.readFileSync(path.join(f.blocks, m.settingsHistory.name), 'utf8'),
  ) as History;
  index.state.entries![0]!.reference.name =
    'settings-' + randomUUID() + '-' + index.state.entries![0]!.reference.sha256 + '.json';
  const bytes = JSON.stringify(index),
    sha256 = hash(bytes),
    name = 'settingsHistory-' + randomUUID() + '-' + sha256 + '.json';
  fs.writeFileSync(path.join(f.blocks, name), bytes);
  fs.writeFileSync(f.manifest, JSON.stringify({ ...m, settingsHistory: { name, sha256 } }));
  fs.writeFileSync(
    path.join(f.root, 'client.json'),
    JSON.stringify({ version: 2, revision: 99, values: initial }),
  );
  expect(() => f.store.readSettings()).toThrow();
  expect(() => new TranslationAtomicStateStore(f.root, initial)).toThrow();
  expect(fs.readFileSync(path.join(f.blocks, name), 'utf8')).toBe(bytes);
});

it('恢复再恢复保护每次被覆盖值且新时钟单调，同ID重放不重复历史', () => {
  const f = fixture();
  f.store.commit({ ...f.store.beginOperation(), glossary: [term('A')] });
  f.store.commit({ ...f.store.beginOperation(), glossary: [term('B')] });
  const old = f.store.readHistory('glossary', f.store.listHistory('glossary').items[0]!.historyId)!;
  const before = f.store.readGlossary();
  const request = {
    ...f.store.beginOperation(),
    operationKind: 'glossary-restore' as const,
    glossary: [old.value],
  };
  f.store.commit(request);
  expect(f.store.readGlossary().clock).toBeGreaterThan(before.clock);
  const restoreBefore = f.store.readHistory(
    'glossary',
    f.store.listHistory('glossary').items[0]!.historyId,
  )!;
  expect(restoreBefore.value.name).toBe('B');
  f.store.commit({
    ...f.store.beginOperation(),
    operationKind: 'glossary-restore',
    glossary: [restoreBefore.value],
  });
  const pair = f.store.readPair(),
    items = f.store.listHistory('glossary');
  f.store.commit(request);
  expect(f.store.readPair()).toEqual(pair);
  expect(f.store.listHistory('glossary')).toEqual(items);
  expect(() => f.store.commit({ ...request, glossary: [term('different')] })).toThrow(
    'operation-mismatch',
  );
});

it('独立计算v1 ordinary意图，升级及GC后仍以同ID恢复且不重复变更', () => {
  const f = fixture();
  const request = { ...f.store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } };
  f.store.commit(request);
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, v]) => [k, sorted(v)]),
          )
        : value;
  const m = f.read();
  fs.writeFileSync(
    f.manifest,
    JSON.stringify({
      version: 1,
      storeId: m.storeId,
      generation: m.generation,
      settings: m.settings,
      glossary: m.glossary,
      operation: {
        id: request.operationId,
        intent: hash(JSON.stringify(sorted({ base: request.base, settings: request.settings }))),
      },
    }),
  );
  const upgraded = new TranslationAtomicStateStore(f.root, initial);
  upgraded.collectGarbage();
  const before = upgraded.readPair();
  expect(upgraded.commit(request).status).toBe('committed');
  expect(upgraded.readPair()).toEqual(before);
  expect(upgraded.listHistory('settings').total).toBe(0);
  fs.renameSync(f.manifest, f.manifest + '.saved');
  fs.writeFileSync(
    path.join(f.root, 'client.json'),
    JSON.stringify({ version: 2, revision: 999, values: initial }),
  );
  expect(() => new TranslationAtomicStateStore(f.root, initial)).toThrow();
});

it('第65个特殊回执淘汰前失败仍保留最早操作，重开后淘汰不能盲重试', () => {
  let armed = false;
  const f = fixture((p) => {
    if (armed && p === 'before-manifest-publish') throw Error('独立回执淘汰失败');
  });
  const first = {
    ...f.store.beginOperation(),
    operationKind: 'backup-import' as const,
    settings: initial,
  };
  f.store.commit(first);
  for (let i = 0; i < 63; i++)
    f.store.commit({
      ...f.store.beginOperation(),
      operationKind: 'settings-reset',
      settings: initial,
    });
  const pending = {
    ...f.store.beginOperation(),
    operationKind: 'settings-reset' as const,
    settings: initial,
  };
  armed = true;
  expect(() => f.store.commit(pending)).toThrow();
  const second = new TranslationAtomicStateStore(f.root, initial);
  expect(second.operationStatus(first.operationId).status).toBe('committed');
  second.commit(pending);
  expect(second.operationStatus(first.operationId).status).toBe('unknown');
  const before = second.readPair();
  expect(() => second.commit(first)).toThrow('conflict');
  expect(second.readPair()).toEqual(before);
});

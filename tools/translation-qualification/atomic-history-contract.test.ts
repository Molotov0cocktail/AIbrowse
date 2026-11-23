import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TranslationAtomicStateStore } from '../../src/main/translation/atomic-state-store';
import type { TranslationClientSettings } from '../../src/main/translation/client-settings';
import type { TranslationGlossary } from '../../src/main/translation/glossary-store';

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
function fixture() {
  const root = path.resolve('log/translation-integration-20261107/atomic-history-' + randomUUID());
  return { root, store: new TranslationAtomicStateStore(root, initial) };
}
afterEach(() => vi.restoreAllMocks());
const term = (id: string, v = '旧'): TranslationGlossary => ({
  id,
  name: id,
  author: 'self',
  glossaries: [{ k: 'key', v }],
});

it('单次128库仅占一个历史批次，同毫秒身份唯一且分页可访问', () => {
  const { store, root } = fixture();
  const libraries = Array.from({ length: 128 }, (_, i) => term('custom-' + i));
  store.commit({ ...store.beginOperation(), glossary: libraries });
  expect(store.listHistory('glossary').total).toBe(0);
  vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
  for (let i = 0; i < 12; i++)
    store.commit({
      ...store.beginOperation(),
      glossary: libraries.map((t) => ({ ...t, name: '版本' + i })),
    });
  const first = store.listHistory('glossary');
  expect(first.total).toBe(1280);
  expect(first.items).toHaveLength(50);
  const ids: string[] = [];
  for (let offset = 0; offset < first.total; offset += 50)
    ids.push(...store.listHistory('glossary', { offset, limit: 50 }).items.map((i) => i.historyId));
  expect(new Set(ids).size).toBe(1280);
  store.collectGarbage();
  const reopened = new TranslationAtomicStateStore(root, initial);
  expect(reopened.listHistory('glossary').total).toBe(1280);
  expect(reopened.readHistory('glossary', ids.at(-1)!)?.value).toMatchObject({ name: '版本1' });
});

it('删除同批单项只移该引用，恢复已删除词库用新时钟且保护恢复前态', () => {
  const { store } = fixture();
  store.commit({ ...store.beginOperation(), glossary: [term('custom-a'), term('custom-b')] });
  const before = store.readGlossary();
  store.commit({ ...store.beginOperation(), glossary: [] });
  const history = store.listHistory('glossary');
  const a = history.items.find((i) => i.name === 'custom-a')!;
  const b = history.items.find((i) => i.name === 'custom-b')!;
  const old = store.readHistory('glossary', a.historyId)!;
  expect(old.value).toMatchObject(term('custom-a'));
  store.commit({
    ...store.beginOperation(),
    operationKind: 'history-delete',
    deleteHistory: { kind: 'glossary', historyId: b.historyId },
  });
  expect(store.readHistory('glossary', b.historyId)).toBeNull();
  const aValue = store.readHistory('glossary', a.historyId)!.value;
  store.commit({
    ...store.beginOperation(),
    operationKind: 'glossary-restore',
    glossary: [aValue],
  });
  expect(store.readGlossary().clock).toBeGreaterThan(before.clock);
  store.commit({ ...store.beginOperation(), glossary: [term('custom-a', '新')] });
  store.commit({
    ...store.beginOperation(),
    operationKind: 'glossary-restore',
    glossary: [aValue],
  });
  const preRestore = store.listHistory('glossary').items[0]!;
  expect(store.readHistory('glossary', preRestore.historyId)?.value.glossaries?.[0]?.v).toBe('新');
  expect(store.readHistory('glossary', a.historyId)).not.toBeNull();
});

it('回执只保留64类操作，淘汰诚实unknown且不同意图拒绝', () => {
  const { store } = fixture();
  const first = {
    ...store.beginOperation(),
    settings: initial,
    operationKind: 'backup-import' as const,
  };
  store.commit(first);
  expect(() => store.commit({ ...first, operationKind: 'settings-reset' })).toThrow(
    'operation-mismatch',
  );
  for (let i = 0; i < 100; i++)
    store.commit({ ...store.beginOperation(), settings: initial, touchSettings: true });
  expect(store.operationStatus(first.operationId).status).toBe('committed');
  for (let i = 0; i < 64; i++)
    store.commit({ ...store.beginOperation(), settings: initial, operationKind: 'settings-reset' });
  expect(store.operationStatus(first.operationId).status).toBe('unknown');
  const next = store.beginOperation();
  expect(store.operationStatus(next.operationId).status).toBe('not-committed');
  expect(store.operationStatus('99999:' + randomUUID()).status).toBe('unknown');
});

it('历史删除严格CAS且不能混合参与者或跳过operationKind', () => {
  const { store } = fixture();
  store.commit({ ...store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } });
  const historyId = store.listHistory('settings').items[0]!.historyId;
  const request = {
    ...store.beginOperation(),
    operationKind: 'history-delete' as const,
    deleteHistory: { kind: 'settings' as const, historyId },
  };
  expect(() => store.commit({ ...request, settings: initial })).toThrow('invalid');
  store.commit({ ...store.beginOperation(), settings: initial });
  expect(() => store.commit(request)).toThrow('conflict');
  const deletion = { ...request, ...store.beginOperation() };
  store.commit(deletion);
  store.commit(deletion);
  expect(store.readHistory('settings', historyId)).toBeNull();
});

it('普通保存后仍能查询备份回执且同ID不重复执行', () => {
  const { store } = fixture();
  const request = {
    ...store.beginOperation(),
    operationKind: 'backup-import' as const,
    settings: { ...initial, targetLanguage: 'ja' },
  };
  store.commit(request);
  store.commit({ ...store.beginOperation(), settings: initial });
  expect(store.operationStatus(request.operationId).status).toBe('committed');
  const before = store.readPair();
  store.commit(request);
  expect(store.readPair()).toEqual(before);
});

it('设置变更保留十个前态，同值touch不制造重复历史', () => {
  const { store } = fixture();
  for (let i = 0; i < 12; i++)
    store.commit({
      ...store.beginOperation(),
      settings: { ...initial, targetLanguage: i % 2 ? 'fr' : 'ja' },
    });
  const before = store.listHistory('settings');
  expect(before.total).toBe(10);
  store.commit({
    ...store.beginOperation(),
    settings: store.readSettings().values,
    touchSettings: true,
  });
  expect(store.listHistory('settings').items).toEqual(before.items);
});

it('首建v2两独立索引并且损坏历史缺块必须失败关闭', () => {
  const { store, root } = fixture();
  store.commit({ ...store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } });
  const file = path.join(root, 'atomic-state-v1', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    version: number;
    settingsHistory: { name: string };
    termHistory: { name: string };
  };
  expect(manifest.version).toBe(2);
  expect(manifest.settingsHistory.name).not.toBe(manifest.termHistory.name);
  fs.unlinkSync(path.join(root, 'atomic-state-v1', 'blocks', manifest.settingsHistory.name));
  expect(() => new TranslationAtomicStateStore(root, initial)).toThrow();
});

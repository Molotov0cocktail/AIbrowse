import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TranslationAtomicStateStore, type AtomicStateCheckpoint } from './atomic-state-store';
import { createAtomicClientStores } from './atomic-client-stores';
import { TranslationClientSettingsStore, type TranslationClientSettings } from './client-settings';
import { TranslationGlossaryStore, glossaryHash } from './glossary-store';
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
const term = {
  id: 'custom-one',
  author: 'self',
  name: '词库',
  description: '元数据',
  matches: ['https://example.test/*'],
  glossaries: [{ k: 'one', v: '一', tl: 'zh-CN', domain: 'example.test' }],
};
function fixture(checkpoint?: (value: AtomicStateCheckpoint) => void) {
  const root = path.resolve('log/translation-integration-20261107/atomic-facade-' + randomUUID());
  fs.mkdirSync(root);
  const atomic = new TranslationAtomicStateStore(root, initial, checkpoint),
    failure = vi.fn();
  return { root, atomic, failure, ...createAtomicClientStores(atomic, failure) };
}
describe('原设置/词库接口共用原子权威', () => {
  it('设置同值保存仍推进版本，另一实例旧CAS拒绝', () => {
    const f = fixture(),
      other = createAtomicClientStores(new TranslationAtomicStateStore(f.root, initial), () => {});
    expect(f.settings.save(0, initial).revision).toBe(1);
    expect(() => other.settings.save(0, initial)).toThrow('conflict');
    expect(other.settings.read()).toEqual(f.settings.read());
  });
  it('词条同值保存推进该词时间，元数据差量保留分域条目', () => {
    const f = fixture(),
      first = f.glossary.save({ term, expectedHash: null });
    expect(first.status).toBe('saved');
    if (first.status !== 'saved') return;
    const second = f.glossary.save({
      term: { id: term.id, author: 'self', name: term.name },
      expectedHash: first.hash,
    });
    expect(second.status).toBe('saved');
    if (second.status !== 'saved') return;
    expect(second.term.glossaries).toEqual(term.glossaries);
    expect(second.term.description).toBe(term.description);
    expect(Number(second.term.lastUserOpTime)).toBeGreaterThan(Number(first.term.lastUserOpTime));
    expect(f.glossary.snapshot().revision).toBe(2);
    expect(f.settings.read().revision).toBe(0);
  });
  it('显式词库替换不重新填充省略元数据，原hash不能覆盖新状态', () => {
    const f = fixture(),
      first = f.glossary.save({ term, expectedHash: null });
    if (first.status !== 'saved') throw Error('夹具失败');
    const second = f.glossary.save({
      term: { id: term.id, author: 'self', name: '替换', glossaries: [] },
      expectedHash: first.hash,
    });
    expect(second.status).toBe('saved');
    if (second.status !== 'saved') return;
    expect(second.term.description).toBeUndefined();
    expect(second.term.glossaries).toEqual([]);
    expect(f.glossary.delete(term.id, first.hash).status).toBe('stale');
    expect(f.glossary.delete(term.id, second.hash).status).toBe('deleted');
    expect(f.glossary.get(term.id)).toBeNull();
  });
  it('两旧文件迁移后原字节保留，新的保存只使用manifest', () => {
    const root = path.resolve('log/translation-integration-20261107/atomic-facade-' + randomUUID());
    fs.mkdirSync(root);
    const settingsFile = path.join(root, 'client.json'),
      glossaryFile = path.join(root, 'glossaries.json');
    new TranslationClientSettingsStore(settingsFile, initial).save(0, initial);
    new TranslationGlossaryStore(glossaryFile).save({ term, expectedHash: null });
    const bytes = [fs.readFileSync(settingsFile), fs.readFileSync(glossaryFile)];
    const stores = createAtomicClientStores(
      new TranslationAtomicStateStore(root, initial),
      () => {},
    );
    stores.settings.save(1, { ...initial, targetLanguage: 'ja' });
    const current = stores.glossary.get(term.id)!;
    stores.glossary.delete(term.id, glossaryHash(current));
    expect(fs.readFileSync(settingsFile)).toEqual(bytes[0]);
    expect(fs.readFileSync(glossaryFile)).toEqual(bytes[1]);
    const reopened = createAtomicClientStores(
      new TranslationAtomicStateStore(root, initial),
      () => {},
    );
    expect(reopened.settings.read().values.targetLanguage).toBe('ja');
    expect(reopened.glossary.list()).toEqual([]);
    fs.unlinkSync(path.join(root, 'atomic-state-v1', 'manifest.json'));
    expect(() => new TranslationAtomicStateStore(root, initial)).toThrow(
      '翻译原子状态操作失败：io',
    );
  });
  it('发布前故障不改任何参与者，错误保持原Store类别', () => {
    let armed = false;
    const f = fixture((point) => {
      if (armed && point === 'before-manifest-publish') throw Error('合成中断');
    });
    const before = f.atomic.readPair();
    armed = true;
    expect(() => f.settings.save(0, { ...initial, targetLanguage: 'ja' })).toThrow(
      '翻译设置操作失败',
    );
    expect(f.atomic.readPair()).toEqual(before);
    expect(() => f.glossary.save({ term, expectedHash: null })).toThrow('术语库操作失败');
    expect(f.atomic.readPair()).toEqual(before);
  });
  it('未知字段和getter不进入保存，返回副本不污染权威', () => {
    const f = fixture();
    let reads = 0;
    expect(() =>
      f.glossary.save({
        get term() {
          reads++;
          return term;
        },
        expectedHash: null,
      }),
    ).toThrow('invalid');
    expect(() => f.glossary.save({ term, expectedHash: null, extra: true })).toThrow('invalid');
    expect(reads).toBe(0);
    const values = f.settings.read();
    values.values.targetLanguage = 'fr';
    expect(f.settings.read().values.targetLanguage).toBe('zh-CN');
  });
  it('有限提交周期回收孤儿，未知文件不删除', () => {
    const f = fixture(),
      blocks = path.join(f.root, 'atomic-state-v1', 'blocks');
    const unknown = path.join(blocks, 'not-owned.txt');
    fs.writeFileSync(unknown, '保留未知数据');
    for (let revision = 0; revision < 96; revision++)
      expect(f.settings.save(revision, initial).revision).toBe(revision + 1);
    expect(fs.readdirSync(blocks).length).toBe(5);
    expect(fs.readFileSync(unknown, 'utf8')).toBe('保留未知数据');
    expect(f.failure).not.toHaveBeenCalled();
  });
  it('清理失败及诊断回调抛错不能把成功保存改报失败', () => {
    const f = fixture();
    const gc = vi.spyOn(f.atomic, 'collectGarbage').mockImplementation(() => {
      throw Error('合成回收失败');
    });
    try {
      const stores = createAtomicClientStores(f.atomic, () => {
        throw Error('合成日志失败');
      });
      for (let revision = 0; revision < 32; revision++)
        expect(stores.settings.save(revision, initial).revision).toBe(revision + 1);
      expect(stores.settings.read().revision).toBe(32);
    } finally {
      gc.mockRestore();
    }
  });
});

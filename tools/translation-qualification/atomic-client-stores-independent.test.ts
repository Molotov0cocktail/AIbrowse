import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  TranslationAtomicStateStore,
  type AtomicStateCheckpoint,
} from '../../src/main/translation/atomic-state-store';
import { createAtomicClientStores } from '../../src/main/translation/atomic-client-stores';
import type { TranslationClientSettings } from '../../src/main/translation/client-settings';
import {
  TranslationGlossaryStore,
  type TranslationGlossary,
} from '../../src/main/translation/glossary-store';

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
const term: TranslationGlossary = {
  id: 'custom-review',
  author: 'self',
  name: '独立合成词库',
  glossaries: [{ k: 'one', v: '一' }],
};
function fixture(checkpoint?: (at: AtomicStateCheckpoint) => void) {
  const root = path.resolve(
    'log/translation-integration-20261107/atomic-facade-independent-' + randomUUID(),
  );
  fs.mkdirSync(root);
  const atomic = new TranslationAtomicStateStore(root, initial, checkpoint);
  return { root, atomic, ...createAtomicClientStores(atomic, () => {}) };
}
afterEach(() => vi.restoreAllMocks());

describe('独立审核原子Store装配', () => {
  it.each(['settings', 'glossary-save', 'glossary-delete'] as const)(
    '%s发布已完成但响应丢失时依operation回执恢复一次成功',
    (kind) => {
      let armed = false;
      const f = fixture((at) => {
        if (armed && at === 'manifest-published') {
          armed = false;
          throw Error('合成发布后回执丢失');
        }
      });
      const saved = f.glossary.save({ term, expectedHash: null });
      if (saved.status !== 'saved') throw Error('合成夹具未保存');
      const before = f.atomic.readPair();
      armed = true;
      if (kind === 'settings') {
        expect(f.settings.save(0, initial).revision).toBe(1);
      } else if (kind === 'glossary-save') {
        expect(f.glossary.save({ term, expectedHash: saved.hash }).status).toBe('saved');
      } else {
        expect(f.glossary.delete(term.id, saved.hash).status).toBe('deleted');
      }
      const after = f.atomic.readPair();
      expect(after.generation).toBe(before.generation + 1);
      expect(after.settingsRevision).toBe(kind === 'settings' ? 1 : 0);
      expect(after.glossaryRevision).toBe(kind === 'settings' ? 1 : 2);
    },
  );

  it('多个词库合计超过条目预算保持旧Store的budget类别', () => {
    const f = fixture();
    const old = new TranslationGlossaryStore(path.join(f.root, 'legacy-comparison.json'));
    const library = (id: string): TranslationGlossary => ({
      ...term,
      id,
      glossaries: Array.from({ length: 7500 }, () => ({ k: 'x', v: 'y' })),
    });
    for (const id of ['custom-one', 'custom-two']) {
      expect(old.save({ term: library(id), expectedHash: null }).status).toBe('saved');
      expect(f.glossary.save({ term: library(id), expectedHash: null }).status).toBe('saved');
    }
    const before = f.atomic.readPair();
    const request = { term: library('custom-three'), expectedHash: null };
    expect(() => old.save(request)).toThrow('budget');
    expect(() => f.glossary.save(request)).toThrow('budget');
    expect(f.atomic.readPair()).toEqual(before);
  });

  it.each(['prototype', 'non-enumerable'] as const)(
    '%s请求信封仍按旧Store严格schema拒绝且不持久化',
    (kind) => {
      const f = fixture();
      const old = new TranslationGlossaryStore(path.join(f.root, 'legacy-comparison.json'));
      const request: unknown =
        kind === 'prototype'
          ? Object.assign(Object.create({ extra: true }), { term, expectedHash: null })
          : Object.defineProperties(
              {},
              {
                term: { value: term, enumerable: false },
                expectedHash: { value: null, enumerable: true },
              },
            );
      expect(() => old.save(request)).toThrow('invalid');
      expect(() => f.glossary.save(request)).toThrow('invalid');
      expect(f.glossary.list()).toEqual([]);
    },
  );

  it('GC返回失败计数且诊断回调抛错仍返回已提交回执', () => {
    const f = fixture();
    vi.spyOn(f.atomic, 'collectGarbage').mockReturnValue({ removed: 0, retained: 2, failed: 1 });
    const report = vi.fn(() => {
      throw Error('合成诊断失败');
    });
    const stores = createAtomicClientStores(f.atomic, report);
    for (let i = 0; i < 32; i++) expect(stores.settings.save(i, initial).revision).toBe(i + 1);
    expect(stores.settings.read().revision).toBe(32);
    expect(report).toHaveBeenCalled();
  });

  it('读取批次期间另一实例提交后拒绝旧base并保留另一参与者', () => {
    const f = fixture();
    const other = new TranslationAtomicStateStore(f.root, initial);
    const nativeBegin = f.atomic.beginOperation.bind(f.atomic);
    vi.spyOn(f.atomic, 'beginOperation').mockImplementationOnce(() => {
      const operation = nativeBegin();
      other.commit({
        ...other.beginOperation(),
        settings: { ...initial, targetLanguage: 'ja' },
      });
      return operation;
    });
    expect(() => f.glossary.save({ term, expectedHash: null })).toThrow('conflict');
    expect(f.settings.read().values.targetLanguage).toBe('ja');
    expect(f.glossary.list()).toEqual([]);
    expect(f.atomic.readPair().generation).toBe(2);
  });

  it('提交前失败不能凭可读旧快照伪称已保存，也不能自动再提交', () => {
    let armed = false;
    let attempts = 0;
    const f = fixture((at) => {
      if (armed && at === 'before-manifest-publish') {
        attempts++;
        throw Error('合成发布前故障');
      }
    });
    const before = f.atomic.readPair();
    armed = true;
    expect(() => f.settings.save(0, initial)).toThrow('io');
    expect(attempts).toBe(1);
    expect(f.atomic.readPair()).toEqual(before);
  });

  it('发布后权威损坏无法确认时保留错误，不能凭内存值宣称成功', () => {
    let armed = false;
    const f = fixture((at) => {
      if (armed && at === 'manifest-published') {
        fs.writeFileSync(path.join(f.root, 'atomic-state-v1', 'manifest.json'), '{invalid');
        throw Error('合成权威损坏');
      }
    });
    armed = true;
    expect(() => f.settings.save(0, initial)).toThrow();
    expect(() => f.settings.read()).toThrow('corrupt');
  });

  it('相同operation的合法touch选择改变仍按不同意图拒绝', () => {
    const f = fixture();
    f.atomic.commit({
      ...f.atomic.beginOperation(),
      glossary: [term, { ...term, id: 'custom-other' }],
    });
    const before = f.atomic.readPair();
    const operation = f.atomic.beginOperation();
    const request = {
      ...operation,
      settings: initial,
      touchSettings: true as const,
      glossary: before.glossary.terms,
      touchGlossaries: [term.id],
    };
    const receipt = f.atomic.commit(request);
    const { touchSettings: omitted, ...withoutSettingsTouch } = request;
    expect(omitted).toBe(true);
    expect(() => f.atomic.commit(withoutSettingsTouch)).toThrow('operation-mismatch');
    expect(() => f.atomic.commit({ ...request, touchGlossaries: ['custom-other'] })).toThrow(
      'operation-mismatch',
    );
    expect(f.atomic.commit(request)).toEqual(receipt);
    expect(f.atomic.readPair().generation).toBe(before.generation + 1);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({}));
import { TranslationUiAuthority, type UiWindowRecord } from '../../src/main/translation/ui-host';
import { UiGlossarySession } from '../../src/main/translation/ui-glossary';
import { TranslationGlossaryStore, glossaryHash } from '../../src/main/translation/glossary-store';
import { allowsTermsTextInput, isTermsRoute } from '../../src/main/translation/ui-glossary-policy';
import { createTranslationUiFacade } from '../../src/main/translation/ui-facade';

const roots: string[] = [];
const origin = 'aibrowse-translation-ui://client/';
const detail = origin + 'options.html#terms/custom-review';
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-ui-review-'));
  roots.push(root);
  const store = new TranslationGlossaryStore(path.join(root, 'glossaries.json'));
  const first = store.save({
    term: {
      id: 'custom-review',
      author: 'self',
      name: '审查',
      glossaries: [{ k: 'one', v: '一' }],
    },
    expectedHash: null,
  });
  if (first.status !== 'saved') throw Error('夹具失败');
  return { root, store, first };
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir())) throw Error('夹具清理越界');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

function authorityFixture() {
  const f = fixture();
  const frame = { url: detail };
  const wc = { id: 510, mainFrame: frame };
  const controller = new AbortController();
  let now = 100;
  const current = vi.fn(() => true);
  const record = {
    webContents: wc,
    binding: { signal: controller.signal, isCurrent: current },
    kind: 'options',
    gestureUntil: -1,
  } as unknown as UiWindowRecord;
  const authority = new TranslationUiAuthority(
    { read: vi.fn(), save: vi.fn() },
    () => now,
    f.store,
  );
  authority.add(record);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  const call = (name: string, data: unknown = {}) =>
    authority.handle(event, { method: 'glossary', data: { name, data } });
  return {
    ...f,
    frame,
    wc,
    controller,
    current,
    record,
    authority,
    event,
    call,
    gesture: () => authority.handle(event, { method: 'gesture', data: {} }),
    expire: () => {
      now += 1501;
    },
  };
}

describe('术语UI独立权限审查', () => {
  it.each(['sender', 'frame', 'current', 'abort', 'removed'] as const)(
    '失效%s拒绝全部术语读写',
    async (fault) => {
      const f = authorityFixture();
      await f.gesture();
      if (fault === 'sender') f.event.sender = { ...f.wc } as typeof f.event.sender;
      if (fault === 'frame')
        Object.defineProperty(f.event, 'senderFrame', { value: { ...f.frame } });
      if (fault === 'current') f.current.mockReturnValue(false);
      if (fault === 'abort') f.controller.abort();
      if (fault === 'removed') f.authority.remove(f.wc.id);
      const before = f.store.snapshot();
      for (const [name, data] of [
        ['queryAllTermsMeta', {}],
        ['queryTerms', 'custom-review'],
        ['saveTermsIfCurrent', { term: f.first.term, expectedHash: f.first.hash }],
        ['deleteTerms', 'custom-review'],
        ['getGlossaryRollbackState', 'custom-review'],
        ['readTermsTimestamp', {}],
        ['notifyTermsChanged', '123'],
      ] as const)
        await expect(f.call(name, data)).rejects.toThrow();
      expect(f.store.snapshot()).toEqual(before);
    },
  );

  it.each([
    'https://client/options.html#terms',
    'aibrowse-translation-ui://other/options.html#terms',
    origin + 'options.html?query#terms',
    origin + 'options.html#services',
    origin + 'options.html#terms/custom-review/extra',
    origin + 'options.html#terms/custom-review?x',
    origin + 'options.html#terms/%64efault',
    origin + 'popup.html',
    origin + 'options.html#terms/',
    origin + 'options.html#terms/custom-',
  ])('错误来源或路由不可写：%s', async (url) => {
    const f = authorityFixture();
    await f.gesture();
    f.frame.url = url;
    await expect(
      f.call('saveTermsIfCurrent', { term: f.first.term, expectedHash: f.first.hash }),
    ).rejects.toThrow();
    expect(f.store.snapshot().revision).toBe(1);
  });

  it('过期gesture拒绝；移除并重加同窗口不继承删除观察', async () => {
    const f = authorityFixture();
    await f.call('queryTerms', 'custom-review');
    await f.gesture();
    f.expire();
    await expect(f.call('deleteTerms', 'custom-review')).rejects.toThrow();
    await f.gesture();
    f.authority.remove(f.wc.id);
    f.authority.add(f.record);
    await expect(f.call('deleteTerms', 'custom-review')).rejects.toThrow();
    expect(f.store.get('custom-review')).toEqual(f.first.term);
  });

  it('两个窗口stale删除/保存不能更新旧观察，metadata读取也不能授删除权', () => {
    const f = fixture();
    const left = new UiGlossarySession(f.store),
      right = new UiGlossarySession(f.store);
    left.handle(detail, false, 'queryTerms', 'custom-review');
    right.handle(detail, false, 'queryTerms', 'custom-review');
    right.handle(detail, true, 'saveTermsIfCurrent', {
      term: { ...f.first.term, name: '外部窗口' },
      expectedHash: f.first.hash,
    });
    expect(
      left.handle(detail, true, 'saveTermsIfCurrent', {
        term: f.first.term,
        expectedHash: f.first.hash,
      }),
    ).toMatchObject({ status: 'stale' });
    expect(() => left.handle(detail, true, 'deleteTerms', 'custom-review')).toThrow();
    left.handle(detail, false, 'queryAllTermsMeta', {});
    expect(() => left.handle(detail, true, 'deleteTerms', 'custom-review')).toThrow();
    expect(() =>
      new UiGlossarySession(f.store).handle(detail, true, 'deleteTerms', 'custom-review'),
    ).toThrow();
    left.handle(detail, false, 'queryTerms', 'custom-review');
    expect(left.handle(detail, true, 'deleteTerms', 'custom-review')).toBe(true);
    expect(f.store.get('custom-review')).toBeNull();
  });

  it('默认库按同样CAS/gesture创建；一次通知拒绝客户端时钟且不跨窗口', () => {
    const f = fixture(),
      a = new UiGlossarySession(f.store),
      b = new UiGlossarySession(f.store);
    const route = origin + 'options.html#terms';
    const input = {
      term: { id: 'default', author: 'self', name: '', glossaries: [{ k: 'LLM', v: '' }] },
      expectedHash: null,
    };
    expect(() => a.handle(route, false, 'saveTermsIfCurrent', input)).toThrow();
    const saved = a.handle(route, true, 'saveTermsIfCurrent', input) as typeof f.first;
    expect(saved.status).toBe('saved');
    expect(saved.term).not.toHaveProperty('hash');
    expect(a.handle(route, true, 'notifyTermsChanged', '999')).toBe(saved.term.lastUserOpTime);
    expect(() => a.handle(route, true, 'notifyTermsChanged', '999')).toThrow();
    expect(() => b.handle(route, true, 'notifyTermsChanged', '999')).toThrow();
    expect(a.handle(route, true, 'saveTermsIfCurrent', input)).toMatchObject({ status: 'stale' });
    expect(() => a.handle(route, true, 'notifyTermsChanged', '999')).toThrow();
  });

  it('当前hash删错详情路由仍拒绝，未知RPC与额外形状拒绝', async () => {
    const f = authorityFixture();
    await f.call('queryTerms', 'custom-review');
    await f.gesture();
    f.frame.url = origin + 'options.html#terms/default';
    await expect(f.call('deleteTerms', 'custom-review')).rejects.toThrow();
    for (const name of ['saveTerms', 'fetch', 'openFile', 'exportTerms', 'importTerms', 'set'])
      await expect(f.call(name)).rejects.toThrow();
    await expect(
      f.authority.handle(f.event, {
        method: 'glossary',
        data: { name: 'queryAllTermsMeta', data: {}, extra: 'x' },
      }),
    ).rejects.toThrow();
    await expect(f.call('queryAllTermsMeta', { key: 'x' })).rejects.toThrow();
    expect(f.store.snapshot().revision).toBe(1);
  });

  it.each([
    ['#terms', 'INPUT', 'text', true, true],
    ['#terms/default', 'INPUT', 'search', true, true],
    ['#terms/custom-review', 'TEXTAREA', '', true, true],
    ['#terms', 'INPUT', 'password', true, false],
    ['#terms', 'INPUT', 'file', true, false],
    ['#terms', 'INPUT', 'text', false, false],
    ['#services', 'INPUT', 'text', true, false],
    ['#services', 'TEXTAREA', '', true, false],
    ['#terms/custom-review/extra', 'INPUT', 'text', true, false],
    ['#terms', 'DIV', '', true, false],
  ] as const)('输入按路由、原生类型、可信事件收窄 %#', (route, tag, type, trusted, allowed) => {
    expect(allowsTermsTextInput(origin + 'options.html' + route, tag, type, trusted)).toBe(allowed);
    expect(isTermsRoute('https://client/options.html' + route)).toBe(false);
  });

  it('snapshot增量返回当前版本与独立投影，不能绕过持久化', () => {
    const f = fixture(),
      one = f.store.snapshot();
    one.terms[0].glossaries![0].v = '改变返回对象';
    expect(f.store.snapshot().terms[0]).toEqual(f.first.term);
    f.store.save({
      term: { id: 'custom-review', author: 'self', name: '新名' },
      expectedHash: f.first.hash,
    });
    const two = f.store.snapshot();
    expect(two.revision).toBe(2);
    expect(two.terms[0].glossaries).toEqual(f.first.term.glossaries);
    expect(glossaryHash(two.terms[0])).not.toBe(f.first.hash);
  });

  it('facade五个原RPC原样传递；未知storage键不进入宿主', async () => {
    const glossary = vi.fn(async () => null);
    const facade = createTranslationUiFacade({
      read: vi.fn(),
      save: vi.fn(),
      command: vi.fn(),
      glossary,
      hasGesture: () => true,
      report: vi.fn(),
    });
    for (const name of [
      'queryAllTermsMeta',
      'queryTerms',
      'saveTermsIfCurrent',
      'deleteTerms',
      'getGlossaryRollbackState',
    ]) {
      await facade.browser.runtime.sendMessage({ payload: { method: name, data: 'synthetic' } });
      expect(glossary).toHaveBeenLastCalledWith(name, 'synthetic');
    }
    for (const data of [{ key: 'x' }, { termsLastSyncTimestamp: '1', token: 'x' }, { token: 'x' }])
      await expect(facade.browser.storage.local.set(data)).rejects.toThrow();
    await expect(facade.browser.storage.local.clear()).rejects.toThrow();
    await expect(facade.browser.storage.local.remove()).rejects.toThrow();
    expect(glossary).toHaveBeenCalledTimes(5);
  });
});

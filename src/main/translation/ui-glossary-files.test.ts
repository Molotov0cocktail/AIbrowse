import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({}));
import { TranslationUiAuthority, type UiWindowRecord } from './ui-host';
import { glossaryHash } from './glossary-store';
import type { GlossaryFileContext, GlossaryFileResult } from './glossary-files';
import { createTranslationUiFacade } from './ui-facade';

const origin = 'aibrowse-translation-ui://client/options.html';
function fixture() {
  let now = 0;
  const frame = { url: origin + '#terms/custom-a' };
  const wc = { id: 7, mainFrame: frame };
  const abort = new AbortController();
  const term = {
    id: 'custom-a',
    name: '词库',
    author: 'self' as const,
    glossaries: [{ k: 'a' }],
    lastUserOpTime: '1',
  };
  const store = { get: vi.fn(() => term), list: vi.fn(() => []), save: vi.fn(), delete: vi.fn() };
  let context: GlossaryFileContext | undefined;
  let complete!: (result: GlossaryFileResult) => void;
  const files = {
    run: vi.fn((_request: unknown, value: GlossaryFileContext) => {
      context = value;
      return new Promise<GlossaryFileResult>((resolve) => {
        complete = resolve;
      });
    }),
  };
  const settings = { read: vi.fn(), save: vi.fn() };
  const authority = new TranslationUiAuthority(settings, () => now, store, files);
  const record = {
    webContents: wc,
    kind: 'options',
    binding: { signal: abort.signal, isCurrent: () => true },
    gestureUntil: -1,
    command: vi.fn(),
  } as unknown as UiWindowRecord;
  authority.add(record);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  const call = (method: string, data: unknown = {}) => authority.handle(event, { method, data });
  return {
    authority,
    call,
    event,
    record,
    frame,
    wc,
    abort,
    store,
    files,
    term,
    context: () => context!,
    complete: (value: GlossaryFileResult) => complete(value),
    tick: () => {
      now += 2000;
    },
  };
}

it('文件入口只允许原术语精确路由、已授权gesture和闭合请求，不收路径或数据', async () => {
  const f = fixture();
  await expect(f.call('glossaryFile', { kind: 'replace', id: 'custom-a' })).rejects.toThrow();
  await f.call('gesture');
  for (const request of [
    { kind: 'create' },
    { kind: 'replace', id: 'custom-b' },
    { kind: 'export', id: 'custom-a', path: 'C:\\secret.csv' },
    { kind: 'replace', id: 'custom-a', bytes: 'secret' },
    { kind: 'remove', id: 'custom-a' },
  ])
    await expect(f.call('glossaryFile', request)).rejects.toThrow();
  f.frame.url = origin + '#terms';
  await expect(f.call('glossaryFile', { kind: 'export', id: 'custom-a' })).rejects.toThrow();
  f.frame.url = origin + '#services';
  await expect(f.call('glossaryFile', { kind: 'create' })).rejects.toThrow();
  expect(f.files.run).not.toHaveBeenCalled();
});

it('dialog期间只保留本次授权且沿用已观察hash；保存刷新缓存不重复写Store', async () => {
  const f = fixture();
  await f.call('glossary', { name: 'queryTerms', data: 'custom-a' });
  await f.call('gesture');
  const pending = f.call('glossaryFile', { kind: 'replace', id: 'custom-a' });
  f.tick();
  expect(f.context().isCurrent()).toBe(true);
  expect(f.context().key).toBe(f.wc);
  expect(f.context().observedHash('custom-a')).toBe(glossaryHash(f.term));
  expect(f.context().observedHash('custom-b')).toBeNull();
  await expect(f.call('glossaryFile', { kind: 'replace', id: 'custom-a' })).rejects.toThrow();
  const term = { ...f.term, glossaries: [{ k: 'new' }], lastUserOpTime: '2' };
  const hash = glossaryHash(term);
  f.context().onSaved(term, hash);
  f.complete({ status: 'saved', term, hash });
  await expect(pending).resolves.toEqual({ status: 'saved', term, hash });
  expect(f.context().observedHash('custom-a')).toBe(hash);
  expect(f.store.save).not.toHaveBeenCalled();
  expect(await f.call('glossary', { name: 'readTermsTimestamp', data: {} })).toBe('2');
});

it.each(['route', 'frame', 'remove', 'abort', 'same-route-navigation'] as const)(
  '异步文件操作在%s失效后不可提交或返回晚结果',
  async (kind) => {
    const f = fixture();
    await f.call('gesture');
    const pending = f.call('glossaryFile', { kind: 'replace', id: 'custom-a' });
    if (kind === 'route') f.frame.url = origin + '#terms';
    if (kind === 'frame') f.wc.mainFrame = { ...f.frame };
    if (kind === 'remove') f.authority.remove(f.wc.id);
    if (kind === 'abort') f.abort.abort();
    if (kind === 'same-route-navigation') f.authority.invalidate(f.wc.id);
    expect(f.context().isCurrent()).toBe(false);
    f.complete({ status: 'exported' });
    await expect(pending).rejects.toThrow();
  },
);

it('原hash路由不吃掉点击手势或续命，但仍撤销此前dialog的epoch', async () => {
  const f = fixture();
  f.store.save.mockReturnValue({ status: 'stale' });
  await f.call('gesture');
  const pending = f.call('glossaryFile', { kind: 'replace', id: 'custom-a' });
  f.authority.invalidate(f.wc.id, true);
  expect(f.context().isCurrent()).toBe(false);
  f.complete({ status: 'cancelled' });
  await expect(pending).rejects.toThrow();
  f.frame.url = origin + '#terms';
  await f.call('glossary', { name: 'saveTermsIfCurrent', data: {} });
  expect(f.store.save).toHaveBeenCalledOnce();
  f.tick();
  f.authority.invalidate(f.wc.id, true);
  await expect(f.call('glossary', { name: 'saveTermsIfCurrent', data: {} })).rejects.toThrow();
  expect(f.store.save).toHaveBeenCalledOnce();
});

it('facade只交闭合文件命令；一次saved广播时间且不发第二次save/notify', async () => {
  const term = fixture().term;
  const file = vi.fn(async (): Promise<GlossaryFileResult> => ({
    status: 'saved',
    term,
    hash: glossaryHash(term),
  }));
  const save = vi.fn(),
    glossary = vi.fn(),
    changed = vi.fn();
  const { browser } = createTranslationUiFacade({
    read: vi.fn(),
    save,
    command: vi.fn(),
    glossary,
    glossaryFile: file,
    hasGesture: () => true,
    report: vi.fn(),
  });
  browser.storage.onChanged.addListener(changed);
  const reply = await browser.runtime.sendMessage({
    payload: { method: 'glossaryFile', data: { kind: 'create' } },
  });
  expect(reply).toMatchObject({ ok: true, data: { status: 'saved', term } });
  expect(changed).toHaveBeenCalledExactlyOnceWith(
    { termsLastSyncTimestamp: { newValue: '1' } },
    'local',
  );
  expect(save).not.toHaveBeenCalled();
  expect(glossary).not.toHaveBeenCalled();
  await expect(
    browser.runtime.sendMessage({
      payload: { method: 'glossaryFile', data: { kind: 'create', path: 'secret' } },
    }),
  ).rejects.toThrow();
  expect(file).toHaveBeenCalledOnce();
});

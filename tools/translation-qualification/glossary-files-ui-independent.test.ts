import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  let next = 0;
  class Window extends EventEmitter {
    static owners = new WeakMap<object, Window>();
    static fromWebContents(key: object) {
      return this.owners.get(key) ?? null;
    }
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      id: ++next,
      mainFrame: { url: '' },
      setWindowOpenHandler: vi.fn(),
    });
    constructor() {
      super();
      Window.owners.set(this.webContents, this);
    }
    async loadURL(url: string) {
      this.webContents.mainFrame.url = url;
    }
    isDestroyed() {
      return this.destroyed;
    }
    show() {}
    destroy() {
      this.destroyed = true;
      this.emit('closed');
    }
  }
  return {
    BrowserWindow: Window,
    protocol: { registerSchemesAsPrivileged: vi.fn() },
    session: {
      fromPartition: vi.fn(() => ({
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        webRequest: { onBeforeRequest: vi.fn() },
        on: vi.fn(),
        protocol: { handle: vi.fn(), unhandle: vi.fn() },
      })),
    },
    dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn() },
  };
});
import { dialog } from 'electron';
import {
  TranslationUiAuthority,
  TranslationUiHost,
  type UiWindowRecord,
} from '../../src/main/translation/ui-host';
import { createTranslationUiFacade } from '../../src/main/translation/ui-facade';
import { createTranslationUiPreloadPort } from '../../src/preload/translation-ui';
import { glossaryHash, TranslationGlossaryStore } from '../../src/main/translation/glossary-store';
import type {
  GlossaryFileContext,
  GlossaryFileResult,
} from '../../src/main/translation/glossary-files';
import { parseUiGlossaryFileRequest } from '../../src/main/translation/ui-glossary-policy';

const evidence = path.resolve(
  'log',
  'translation-integration-20261107',
  'csv-ui-independent-' + randomUUID(),
);
fs.mkdirSync(evidence, { recursive: true });
const origin = 'aibrowse-translation-ui://client/options.html';
afterEach(() => vi.restoreAllMocks());
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function authorityFixture() {
  let now = 0;
  const frame = { url: origin + '#terms/custom-review' };
  const wc = { id: 991, mainFrame: frame };
  const abort = new AbortController();
  const term = {
    id: 'custom-review',
    name: '合成',
    author: 'self' as const,
    glossaries: [{ k: 'one', v: '一' }],
    lastUserOpTime: '1',
  };
  const store = { get: vi.fn(() => term), list: vi.fn(), save: vi.fn(), delete: vi.fn() };
  const waiting = deferred<GlossaryFileResult>();
  let context!: GlossaryFileContext;
  const files = {
    run: vi.fn((_input: unknown, next: GlossaryFileContext) => {
      context = next;
      return waiting.promise;
    }),
  };
  const authority = new TranslationUiAuthority(
    { read: vi.fn(), save: vi.fn() },
    () => now,
    store,
    files,
  );
  const record = {
    webContents: wc,
    binding: { signal: abort.signal, isCurrent: () => true },
    kind: 'options',
    command: vi.fn(),
    gestureUntil: -1,
  } as unknown as UiWindowRecord;
  authority.add(record);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  const call = (method: string, data: unknown = {}) => authority.handle(event, { method, data });
  return {
    authority,
    record,
    event,
    wc,
    frame,
    term,
    store,
    files,
    waiting,
    call,
    context: () => context,
    advance: () => {
      now = 1501;
    },
  };
}

it('独立UI：一个长dialog不延长后续手势，但原授权可完成', async () => {
  const f = authorityFixture();
  await f.call('glossary', { name: 'queryTerms', data: f.term.id });
  await f.call('gesture');
  const pending = f.call('glossaryFile', { kind: 'export', id: f.term.id });
  f.advance();
  expect(f.context().isCurrent()).toBe(true);
  await expect(f.call('glossaryFile', { kind: 'export', id: f.term.id })).rejects.toThrow();
  expect(f.files.run).toHaveBeenCalledTimes(1);
  f.waiting.resolve({ status: 'exported' });
  await expect(pending).resolves.toEqual({ status: 'exported' });
  await expect(f.call('glossaryFile', { kind: 'export', id: f.term.id })).rejects.toThrow();
});

it.each(['navigationABA', 'recordReplaced', 'windowCleared'] as const)(
  '独立UI：%s撤销晚保存回调与晚返回，不更新观察值',
  async (action) => {
    const f = authorityFixture();
    await f.call('glossary', { name: 'queryTerms', data: f.term.id });
    await f.call('gesture');
    const pending = f.call('glossaryFile', { kind: 'replace', id: f.term.id });
    const context = f.context();
    if (action === 'navigationABA') {
      f.frame.url = origin + '#terms';
      f.authority.invalidate(f.wc.id);
      f.frame.url = origin + '#terms/custom-review';
    } else if (action === 'recordReplaced') f.authority.add({ ...f.record });
    else f.authority.clear();
    const saved = { ...f.term, lastUserOpTime: '2' };
    expect(context.isCurrent()).toBe(false);
    expect(() => context.onSaved(saved, glossaryHash(saved))).toThrow();
    expect(context.observedHash(f.term.id)).toBe(glossaryHash(f.term));
    f.waiting.resolve({ status: 'saved', term: saved, hash: glossaryHash(saved) });
    await expect(pending).rejects.toThrow();
    expect(f.store.save).not.toHaveBeenCalled();
  },
);

it.each(['sender', 'subframe', 'popup'] as const)(
  '独立UI：%s不能借相同ID和route调用文件能力',
  async (action) => {
    const f = authorityFixture();
    await f.call('gesture');
    if (action === 'popup') f.record.kind = 'popup';
    const event = {
      ...f.event,
      sender: action === 'sender' ? { ...f.wc } : f.event.sender,
      senderFrame: action === 'subframe' ? { ...f.frame } : f.event.senderFrame,
    } as typeof f.event;
    await expect(
      f.authority.handle(event, {
        method: 'glossaryFile',
        data: { kind: 'replace', id: f.term.id },
      }),
    ).rejects.toThrow();
    expect(f.files.run).not.toHaveBeenCalled();
  },
);

it('独立UI：parser不执行getter、不收隐藏未知键、symbol或路径字段', () => {
  let reads = 0;
  const accessor = {
    get kind() {
      reads++;
      return 'create';
    },
  };
  const hidden = Object.defineProperty({ kind: 'create' }, 'path', { value: 'secret' });
  for (const input of [
    accessor,
    hidden,
    { kind: 'create', [Symbol('hidden')]: 1 },
    Object.create({ kind: 'create' }),
    { kind: 'replace', id: 'custom-review', path: 'private' },
  ])
    expect(parseUiGlossaryFileRequest(input)).toBeNull();
  expect(reads).toBe(0);
});

it('独立UI：已提交文件保存不被广播监听器异常伪装成失败，其他监听器仍通知', async () => {
  const term = authorityFixture().term;
  const saved: GlossaryFileResult = { status: 'saved', term, hash: glossaryHash(term) };
  const file = vi.fn(async () => saved);
  const { browser } = createTranslationUiFacade({
    read: vi.fn(),
    save: vi.fn(),
    command: vi.fn(),
    glossaryFile: file,
    hasGesture: () => true,
    report: vi.fn(),
  });
  browser.storage.onChanged.addListener(() => {
    throw Error('合成监听器错误');
  });
  const next = vi.fn();
  browser.storage.onChanged.addListener(next);
  await expect(
    browser.runtime.sendMessage({ payload: { method: 'glossaryFile', data: { kind: 'create' } } }),
  ).resolves.toEqual({ ok: true, data: saved });
  expect(next).toHaveBeenCalledTimes(1);
  expect(file).toHaveBeenCalledTimes(1);
});

it('独立UI：preload关闭拒绝晚文件结果，不把宿主错误或路径转发', async () => {
  const waiting = deferred<unknown>();
  const invoke = vi.fn(() => waiting.promise);
  const port = createTranslationUiPreloadPort(invoke);
  const pending = port.glossaryFile({ kind: 'create' });
  port.dispose();
  waiting.resolve({ ok: true, data: { status: 'cancelled' } });
  await expect(pending).rejects.toThrow('未接入');
  await expect(port.glossaryFile({ kind: 'create' })).rejects.toThrow('关闭');
  expect(invoke).toHaveBeenCalledTimes(1);
  const failed = createTranslationUiPreloadPort(async () => ({
    ok: false,
    error: 'C:\\private.csv',
  }));
  await expect(failed.glossaryFile({ kind: 'create' })).rejects.toThrow(
    '此控件尚未接入，操作未执行。',
  );
});

async function hostFixture() {
  const root = fs.mkdtempSync(path.join(evidence, 'case-'));
  const storeFile = path.join(root, 'store.json');
  const store = new TranslationGlossaryStore(storeFile);
  const saved = store.save({
    term: { id: 'custom-review', author: 'self', name: 'A/B', glossaries: [{ k: 'old', v: '旧' }] },
    expectedHash: null,
  });
  if (saved.status !== 'saved') throw Error('合成夹具失败');
  const input = path.join(root, 'input.csv');
  const output = path.join(root, 'output.csv');
  fs.writeFileSync(input, "'=1,'+2");
  const ipc = { handle: vi.fn(), removeHandler: vi.fn() };
  const host = new TranslationUiHost(
    ipc,
    new Map(),
    'synthetic-preload',
    { read: vi.fn(), save: vi.fn() },
    store,
  );
  const abort = new AbortController();
  const binding = {
    signal: abort.signal,
    isCurrent: () => true,
    release: vi.fn(),
  } as unknown as UiWindowRecord['binding'];
  const window = await host.open({ kind: 'options', binding, onCommand: vi.fn(), show: false });
  const frame = window.webContents.mainFrame;
  Object.assign(frame, { url: origin + '#terms/custom-review' });
  const event = { sender: window.webContents, senderFrame: frame };
  const handler = ipc.handle.mock.calls[0]![1] as (
    event: object,
    input: unknown,
  ) => Promise<unknown>;
  const call = (method: string, data: unknown = {}) => handler(event, { method, data });
  await call('glossary', { name: 'queryTerms', data: saved.term.id });
  await call('gesture');
  return { root, storeFile, store, saved, input, output, host, window, frame, call };
}

it.each(['preserve', 'restore', 'cancel'] as const)(
  '独立UI：native adapter %s选项固定、父窗口精确且Store一次提交',
  async (choice) => {
    const f = await hostFixture();
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
      canceled: false,
      filePaths: [f.input],
    });
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({
      response: choice === 'preserve' ? 0 : choice === 'restore' ? 1 : 2,
      checkboxChecked: false,
    });
    const before = fs.readFileSync(f.storeFile);
    const reply = await f.call('glossaryFile', { kind: 'replace', id: f.saved.term.id });
    expect(dialog.showOpenDialog).toHaveBeenLastCalledWith(f.window, {
      title: '导入术语 CSV',
      properties: ['openFile'],
      filters: [{ name: '术语文件', extensions: ['csv', 'txt'] }],
    });
    expect(dialog.showMessageBox).toHaveBeenLastCalledWith(
      f.window,
      expect.objectContaining({
        defaultId: 0,
        cancelId: 2,
        buttons: ['保留原文', '还原安全导出', '取消'],
      }),
    );
    if (choice === 'cancel') {
      expect(reply).toEqual({ ok: true, data: { status: 'cancelled' } });
      expect(fs.readFileSync(f.storeFile)).toEqual(before);
    } else {
      expect(reply).toMatchObject({ ok: true, data: { status: 'saved' } });
      expect(f.store.get(f.saved.term.id)?.glossaries).toEqual([
        { k: choice === 'preserve' ? "'=1" : '=1', v: choice === 'preserve' ? "'+2" : '+2' },
      ]);
      expect(f.store.snapshot().revision).toBe(2);
    }
    f.host.dispose();
  },
);

it.each(['navigationABA', 'close', 'multipleFiles', 'dialogError'] as const)(
  '独立UI：真实Host接线%s不提交，错误不带路径',
  async (action) => {
    const f = await hostFixture();
    const before = fs.readFileSync(f.storeFile);
    vi.mocked(dialog.showOpenDialog).mockImplementationOnce(async () => {
      if (action === 'dialogError') throw Error('C:\\private.csv');
      if (action === 'navigationABA') {
        f.window.webContents.emit('did-start-navigation', {
          isMainFrame: true,
          isSameDocument: true,
        });
        Object.assign(f.frame, { url: origin + '#terms' });
        f.window.webContents.emit('did-start-navigation', {
          isMainFrame: true,
          isSameDocument: true,
        });
        Object.assign(f.frame, { url: origin + '#terms/custom-review' });
      } else if (action === 'close') f.window.destroy();
      return {
        canceled: false,
        filePaths: action === 'multipleFiles' ? [f.input, f.input] : [f.input],
      };
    });
    const reply = await f.call('glossaryFile', { kind: 'replace', id: f.saved.term.id });
    expect(reply).toEqual(
      action === 'multipleFiles'
        ? { ok: true, data: { status: 'cancelled' } }
        : { ok: false, error: '此控件尚未接入，或目标页面已变化；操作未执行。' },
    );
    expect(fs.readFileSync(f.storeFile)).toEqual(before);
    f.host.dispose();
  },
);

it('独立UI：导出对话框默认文件名净化、扩展固定、返回值无路径', async () => {
  const f = await hostFixture();
  vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath: f.output });
  expect(await f.call('glossaryFile', { kind: 'export', id: f.saved.term.id })).toEqual({
    ok: true,
    data: { status: 'exported' },
  });
  expect(dialog.showSaveDialog).toHaveBeenLastCalledWith(f.window, {
    title: '导出术语 CSV',
    defaultPath: 'A_B_glossary.csv',
    filters: [{ name: 'CSV 文件', extensions: ['csv'] }],
  });
  expect(fs.readFileSync(f.output, 'utf8')).toBe('source,target,tgt_lng\r\nold,旧,');
  expect(f.store.snapshot().revision).toBe(1);
  f.host.dispose();
});

it.each([
  ['fixedHash', true],
  ['crossDocument', false],
  ['wrongOrigin', false],
  ['wrongKind', false],
  ['legacyFieldOnly', false],
  ['subframe', true],
] as const)('独立UI：Host导航事件%s精确判断是否保留未到期手势', async (variant, allowed) => {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const f = await hostFixture();
  const details = {
    isMainFrame: variant !== 'subframe',
    ...(variant === 'legacyFieldOnly'
      ? { isInPlace: true }
      : { isSameDocument: variant !== 'crossDocument' }),
    url:
      variant === 'wrongOrigin'
        ? 'https://foreign.invalid/options.html#terms/custom-review'
        : variant === 'wrongKind'
          ? 'aibrowse-translation-ui://client/popup.html'
          : origin + '#terms/custom-review',
  };
  f.window.webContents.emit('did-start-navigation', details);
  vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true, filePath: '' });
  const count = vi.mocked(dialog.showSaveDialog).mock.calls.length;
  const reply = await f.call('glossaryFile', { kind: 'export', id: f.saved.term.id });
  expect(reply).toEqual(
    allowed
      ? { ok: true, data: { status: 'cancelled' } }
      : { ok: false, error: '此控件尚未接入，或目标页面已变化；操作未执行。' },
  );
  expect(vi.mocked(dialog.showSaveDialog).mock.calls.length - count).toBe(allowed ? 1 : 0);
  f.host.dispose();
});

it('独立UI：保留手势的真实Host同文档事件仍撤销旧dialog且不延长1500ms期限', async () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const f = await hostFixture();
  const before = fs.readFileSync(f.storeFile);
  const event = { isMainFrame: true, isSameDocument: true, url: origin + '#terms/custom-review' };
  vi.mocked(dialog.showOpenDialog).mockImplementationOnce(async () => {
    f.window.webContents.emit('did-start-navigation', event);
    return { canceled: false, filePaths: [f.input] };
  });
  await expect(
    f.call('glossaryFile', { kind: 'replace', id: f.saved.term.id }),
  ).resolves.toMatchObject({ ok: false });
  expect(fs.readFileSync(f.storeFile)).toEqual(before);
  vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true, filePath: '' });
  await expect(f.call('glossaryFile', { kind: 'export', id: f.saved.term.id })).resolves.toEqual({
    ok: true,
    data: { status: 'cancelled' },
  });
  now = 1501;
  f.window.webContents.emit('did-start-navigation', event);
  const count = vi.mocked(dialog.showSaveDialog).mock.calls.length;
  await expect(
    f.call('glossaryFile', { kind: 'export', id: f.saved.term.id }),
  ).resolves.toMatchObject({ ok: false });
  expect(vi.mocked(dialog.showSaveDialog).mock.calls).toHaveLength(count);
  f.host.dispose();
});

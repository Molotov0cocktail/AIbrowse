import { EventEmitter } from 'node:events';
import type { BrowserWindow, WebContents, WebContentsView, WebFrameMain } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TranslationContentBridge,
  TRANSLATION_CONTENT_CHANNELS as channels,
} from '../../src/main/translation/content-bridge';
import {
  DocumentLeases,
  type UserDocumentBinding,
  type UserDocumentIdentity,
} from '../../src/main/translation/document-leases';
import { DocumentBootstrap } from '../../src/main/translation/document-bootstrap';
import {
  TranslationTextRuntime,
  type TranslationSender,
} from '../../src/main/translation/text-runtime';
import { createTranslationPreloadController } from '../../src/preload/translation';
import { createClientPanelActions } from '../../src/main/translation/client-panel-patch';
import { createClientTrustedInput } from '../../src/main/translation/client-interaction-patch';
import { TranslationUiHost } from '../../src/main/translation/ui-host';
import { UiTextSession } from '../../src/main/translation/ui-text-session';
import { RequestCapacity } from '../../src/main/translation/request-capacity';
import { TranslationPanelDock } from '../../src/main/translation/panel-dock';
import {
  createTranslationUiFacade,
  type TranslationUiPort,
} from '../../src/main/translation/ui-facade';

const native = vi.hoisted(() => ({ createView: null as (() => WebContentsView) | null }));
vi.mock('electron', () => ({
  contextBridge: {},
  ipcRenderer: {},
  webFrame: {},
  WebContentsView: class {
    constructor() {
      return native.createView!();
    }
  },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      webRequest: { onBeforeRequest: vi.fn() },
      on: vi.fn(),
      protocol: { handle: vi.fn(), unhandle: vi.fn() },
    }),
  },
}));
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function documentBinding(tabId: string, id: number) {
  const life = new AbortController();
  const send = vi.fn();
  const nonce = id.toString(16).padStart(32, '0');
  const frame = { send } as unknown as WebFrameMain;
  const sender = {
    executeJavaScriptInIsolatedWorld: vi.fn(async () => nonce),
  } as unknown as WebContents;
  const identity = { tabId, webContentsId: id, generation: 1, navigationSerial: 1, loadSerial: 1 };
  const binding: UserDocumentBinding = {
    identity,
    signal: life.signal,
    mainFrame: frame,
    webContents: sender,
    isCurrent: () => !life.signal.aborted,
    release: vi.fn(),
  };
  return { binding, life, frame, sender, send, nonce };
}
async function bridgeFixture() {
  const a = documentBinding('a', 81),
    b = documentBinding('b', 82);
  const byId = new Map([
    ['a', a],
    ['b', b],
  ]);
  const port = { observeUserDocument: (id: string) => byId.get(id)?.binding ?? null };
  const leases = new DocumentLeases(port),
    bootstrap = new DocumentBootstrap(port, leases);
  const runtime = new TranslationTextRuntime(leases);
  const handlers = new Map<string, (event: TranslationSender, value: unknown) => unknown>();
  const panel = {
    query: vi.fn((identity: UserDocumentIdentity) => !!identity.tabId),
    set: vi.fn(
      async (identity: UserDocumentIdentity, open: boolean) =>
        !!identity.tabId && typeof open === 'boolean',
    ),
  };
  const bridge = new TranslationContentBridge(
    {
      handle: (name, handler) => {
        handlers.set(name, handler);
      },
      removeHandler: (name) => {
        handlers.delete(name);
      },
    },
    port,
    bootstrap,
    leases,
    runtime,
    undefined,
    panel,
  );
  cleanups.push(() => {
    bridge.dispose();
    bootstrap.dispose();
    runtime.dispose();
    leases.dispose();
  });
  const call = (doc: typeof a, channel: string, payload: unknown) =>
    handlers.get(channel)!({ sender: doc.sender, senderFrame: doc.frame }, payload);
  async function activate(doc: typeof a) {
    doc.send.mockClear();
    const pending = bridge.activate(doc.binding.identity.tabId, { translate: async () => [] });
    await vi.waitFor(() =>
      expect(doc.send.mock.calls.some((row) => (row[1] as { type: string }).type === 'grant')).toBe(
        true,
      ),
    );
    const grant = doc.send.mock.calls.find(
      (row) => (row[1] as { type: string }).type === 'grant',
    )![1] as { leaseId: string; nonce: string };
    const auth = { leaseId: grant.leaseId, nonce: grant.nonce };
    expect(call(doc, channels.ready, auth)).toBe(true);
    expect(await pending).toBe(true);
    return auth;
  }
  const authA = await activate(a),
    authB = await activate(b);
  return { a, b, authA, authB, bridge, panel, call, activate };
}

describe('独立侧栏main与私有preload交错反例', () => {
  it('两个已授权文档交换完整租约、nonce或sender均不能指定对方视图', async () => {
    const f = await bridgeFixture();
    for (const [doc, auth, other] of [
      [f.a, f.authA, f.authB],
      [f.b, f.authB, f.authA],
    ] as const) {
      for (const spoofed of [
        other,
        { ...auth, nonce: other.nonce },
        { ...auth, leaseId: other.leaseId },
      ]) {
        expect(await f.call(doc, channels.queryPanel, spoofed)).toBe(false);
        expect(await f.call(doc, channels.setPanel, { ...spoofed, open: false })).toBe(false);
      }
    }
    expect(f.panel.set).not.toHaveBeenCalled();
    expect(f.panel.query).not.toHaveBeenCalled();
    expect(await f.call(f.b, channels.setPanel, { ...f.authB, open: true })).toBe(true);
    expect(f.panel.set).toHaveBeenCalledExactlyOnceWith(f.b.binding.identity, true);
  });
  it('同文档再授权拒绝旧晚成功，旧完成不撤销新授权', async () => {
    const f = await bridgeFixture();
    const pending = deferred<boolean>();
    f.panel.set.mockReturnValueOnce(pending.promise);
    const old = f.call(f.a, channels.setPanel, { ...f.authA, open: true });
    const next = await f.activate(f.a);
    expect(next.leaseId).not.toBe(f.authA.leaseId);
    pending.resolve(true);
    expect(await old).toBe(false);
    expect(await f.call(f.a, channels.queryPanel, f.authA)).toBe(false);
    expect(await f.call(f.a, channels.queryPanel, next)).toBe(true);
    expect(await f.call(f.b, channels.queryPanel, f.authB)).toBe(true);
  });
  it('关闭主授权期间晚完成为false，另一个文档授权保持', async () => {
    const f = await bridgeFixture();
    const pending = deferred<boolean>();
    f.panel.set.mockReturnValueOnce(pending.promise);
    const closing = f.call(f.a, channels.setPanel, { ...f.authA, open: false });
    f.a.life.abort();
    pending.resolve(true);
    expect(await closing).toBe(false);
    expect(await f.call(f.a, channels.queryPanel, f.authA)).toBe(false);
    expect(await f.call(f.b, channels.queryPanel, f.authB)).toBe(true);
  });
  it.each(['getter', 'hidden', 'symbol', 'inherited'] as const)(
    'main的%s输入不能触达宿主',
    async (kind) => {
      const f = await bridgeFixture();
      const getter = vi.fn(() => true);
      const payload = { ...f.authA, open: true };
      if (kind === 'getter')
        Object.defineProperty(payload, 'open', { enumerable: true, get: getter });
      if (kind === 'hidden') Object.defineProperty(payload, 'open', { enumerable: false });
      if (kind === 'symbol') Object.assign(payload, { [Symbol('extra')]: 'target' });
      if (kind === 'inherited') Object.setPrototypeOf(payload, { tabId: 'b' });
      expect(await f.call(f.a, channels.setPanel, payload)).toBe(false);
      expect(f.panel.set).not.toHaveBeenCalled();
      expect(getter).not.toHaveBeenCalled();
    },
  );
  it.each(['query', 'set'] as const)(
    '私有preload %s返回后的第二次nonce检查期间换授权，不能回传晚成功',
    async (method) => {
      let nonce = 'a'.repeat(32);
      const nonceWait = deferred<unknown>();
      const readNonce = vi.fn(async (): Promise<unknown> => nonce);
      const invoke = vi.fn(async () => true);
      const document = {};
      const preload = createTranslationPreloadController({
        getDocument: () => document,
        readNonce,
        invoke,
        mainFrame: true,
      });
      cleanups.push(preload.dispose);
      const auth = { leaseId: 'old', nonce };
      await preload.onAuthorization({ ...auth, type: 'grant' });
      readNonce.mockResolvedValueOnce(nonce).mockReturnValueOnce(nonceWait.promise);
      const pending =
        method === 'query' ? preload.api.queryPanel(auth) : preload.api.setPanel(auth, false);
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
      nonce = 'b'.repeat(32);
      await preload.onAuthorization({ type: 'grant', leaseId: 'new', nonce });
      nonceWait.resolve(auth.nonce);
      expect(await pending).toBe(false);
      expect(await preload.api.queryPanel({ leaseId: 'new', nonce })).toBe(true);
    },
  );
  it('getter或隐藏授权在preload读取nonce之前拒绝', async () => {
    const readNonce = vi.fn(async () => 'a'.repeat(32)),
      invoke = vi.fn(async () => true);
    const document = {};
    const preload = createTranslationPreloadController({
      getDocument: () => document,
      readNonce,
      invoke,
      mainFrame: true,
    });
    cleanups.push(preload.dispose);
    const auth = { leaseId: 'one', nonce: 'a'.repeat(32) };
    await preload.onAuthorization({ ...auth, type: 'grant' });
    readNonce.mockClear();
    invoke.mockClear();
    const getter = vi.fn(() => auth.nonce);
    for (const expected of [
      Object.defineProperty({ ...auth }, 'nonce', { enumerable: true, get: getter }),
      Object.defineProperty({ ...auth }, 'nonce', { enumerable: false }),
      Object.assign({ ...auth }, { [Symbol('target')]: 'b' }),
    ]) {
      expect(await preload.api.queryPanel(expected)).toBe(false);
      expect(await preload.api.setPanel(expected, true)).toBe(false);
    }
    expect(readNonce).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(getter).not.toHaveBeenCalled();
  });
});

function hostFixture() {
  let nextViewId = 900;
  const views: ReturnType<typeof view>[] = [];
  function view() {
    let dead = false;
    const loading = deferred<void>();
    const wc = Object.assign(new EventEmitter(), {
      id: nextViewId++,
      mainFrame: { url: 'aibrowse-translation-ui://client/side-panel.html' },
      getURL: () => 'aibrowse-translation-ui://client/side-panel.html',
      isDestroyed: () => dead,
      setWindowOpenHandler: vi.fn(),
      loadURL: vi.fn(() => loading.promise),
      focus: vi.fn(),
      close: vi.fn(() => {
        dead = true;
        wc.emit('destroyed');
      }),
    });
    return { wc, loading, view: { webContents: wc, setVisible: vi.fn(), setBounds: vi.fn() } };
  }
  native.createView = () => {
    const made = view();
    views.push(made);
    return made.view as unknown as WebContentsView;
  };
  const owner = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    isDestroyed: () => false,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  });
  const host = new TranslationUiHost(
    { handle: vi.fn(), removeHandler: vi.fn() },
    new Map(),
    'private.cjs',
    {
      read: () => ({ revision: 1 }),
      save: vi.fn(),
    } as unknown as ConstructorParameters<typeof TranslationUiHost>[3],
    undefined,
    {
      owner: owner as unknown as BrowserWindow,
      onState: vi.fn(),
      createTextSession: (binding, isCurrent) =>
        new UiTextSession({
          capacity: new RequestCapacity(),
          signal: binding.signal,
          isCurrent,
          resolveAdapter: async () => null,
        }),
    },
  );
  cleanups.push(() => host.dispose());
  return { host, views };
}
describe('独立真实Host类pending/identity交错', () => {
  it.each(['show', 'restore', 'shrink'] as const)(
    'owner首次合法布局等待%s，不要求renderer再发相同尺寸且恢复复核边界',
    (mode) => {
      let visible = mode === 'restore',
        minimized = mode === 'restore',
        width = 1000;
      const owner = Object.assign(new EventEmitter(), {
        webContents: new EventEmitter(),
        isDestroyed: () => false,
        isVisible: () => visible,
        isMinimized: () => minimized,
        getContentSize: () => [width, 800],
        contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      });
      const dock = new TranslationPanelDock({
        owner: owner as unknown as BrowserWindow,
        onState: vi.fn(),
      });
      cleanups.push(() => dock.dispose());
      const view = {
        webContents: Object.assign(new EventEmitter(), {
          isDestroyed: () => false,
          close: vi.fn(),
        }),
        setVisible: vi.fn(),
        setBounds: vi.fn(),
      };
      const token = dock.open(view as unknown as WebContentsView, vi.fn());
      const bounds = { x: 600, y: 100, width: 400, height: 700 };
      expect(dock.setBounds({ token, bounds })).toBe(false);
      expect(view.setVisible).toHaveBeenLastCalledWith(false);
      expect(
        dock.setBounds({
          token: '00000000-0000-4000-8000-000000000000',
          bounds: { x: 0, y: 0, width: 1, height: 1 },
        }),
      ).toBe(false);
      visible = true;
      minimized = false;
      if (mode === 'shrink') width = 500;
      owner.emit(mode === 'restore' ? 'restore' : 'show');
      if (mode === 'shrink') expect(view.setVisible).not.toHaveBeenCalledWith(true);
      else {
        expect(view.setBounds).toHaveBeenLastCalledWith(bounds);
        expect(view.setVisible).toHaveBeenLastCalledWith(true);
      }
    },
  );
  it.each(['resolve', 'reject'] as const)(
    'A旧load晚%s不能关闭B新视图，也不能返回A已开',
    async (settle) => {
      const f = hostFixture(),
        a = documentBinding('a', 100),
        b = documentBinding('b', 101);
      const first = f.host.openPanel({ binding: a.binding, onCommand: vi.fn() });
      const firstSettled = Promise.allSettled([first]);
      const second = f.host.openPanel({ binding: b.binding, onCommand: vi.fn() });
      expect(f.views).toHaveLength(2);
      expect(f.views[0].wc.close).toHaveBeenCalledOnce();
      expect(f.host.closePanelFor(a.binding.identity)).toBe(false);
      const bToken = f.host.panelState().token;
      f.views[1].loading.resolve();
      await second;
      if (settle === 'resolve') f.views[0].loading.resolve();
      else f.views[0].loading.reject(Error('旧load失败'));
      expect((await firstSettled)[0].status).toBe('rejected');
      expect(f.host.panelState().token).toBe(bToken);
      expect(f.host.isPanelOpen(a.binding.identity)).toBe(false);
      expect(f.host.isPanelOpen(b.binding.identity)).toBe(true);
      expect(f.views[1].wc.close).not.toHaveBeenCalled();
      expect(a.binding.release).toHaveBeenCalledOnce();
    },
  );
  it('双重pending打开随后同identity关闭；两个旧promise全拒，新视图保持', async () => {
    const f = hostFixture(),
      a = documentBinding('a', 100);
    const extraRelease = vi.fn();
    const first = f.host.openPanel({ binding: a.binding, onCommand: vi.fn() });
    const second = f.host.openPanel({
      binding: { ...a.binding, release: extraRelease },
      onCommand: vi.fn(),
    });
    const settled = Promise.allSettled([first, second]);
    expect(f.views).toHaveLength(1);
    expect(f.host.isPanelOpen(a.binding.identity)).toBe(false);
    expect(f.host.closePanelFor(a.binding.identity)).toBe(true);
    expect(f.host.panelState().token).toBeNull();
    const third = f.host.openPanel({
      binding: { ...a.binding, release: vi.fn() },
      onCommand: vi.fn(),
    });
    f.views[1].loading.resolve();
    await third;
    const token = f.host.panelState().token;
    f.views[0].loading.resolve();
    expect((await settled).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(f.host.panelState().token).toBe(token);
    expect(f.host.isPanelOpen(a.binding.identity)).toBe(true);
    expect(extraRelease).toHaveBeenCalledOnce();
    expect(a.binding.release).toHaveBeenCalledOnce();
    expect(f.views[0].wc.focus).not.toHaveBeenCalled();
  });
  it.each(['tabId', 'webContentsId', 'generation', 'navigationSerial', 'loadSerial'] as const)(
    '真实Host拒绝不同%s关闭，原identity仍可关闭',
    async (key) => {
      const f = hostFixture(),
        a = documentBinding('a', 100);
      const open = f.host.openPanel({ binding: a.binding, onCommand: vi.fn() });
      f.views[0].loading.resolve();
      await open;
      const other = { ...a.binding.identity, [key]: key === 'tabId' ? 'other' : 999 };
      expect(f.host.closePanelFor(other)).toBe(false);
      expect(f.host.isPanelOpen(a.binding.identity)).toBe(true);
      expect(f.views[0].wc.close).not.toHaveBeenCalled();
      expect(f.host.closePanelFor(a.binding.identity)).toBe(true);
      expect(f.host.isPanelOpen(a.binding.identity)).toBe(false);
      expect(f.views[0].wc.close).toHaveBeenCalledOnce();
    },
  );
});

describe('独立内容事件与原popup最窄兼容', () => {
  it('页面公开Event/原型/Proxy均不能以isTrusted伪属性授意图', () => {
    const life = { isActive: () => true },
      set = vi.fn(async () => true);
    const panel = createClientPanelActions(life, createClientTrustedInput(life), {
      query: async () => false,
      set,
    });
    for (const e of [
      new Event('click'),
      new CustomEvent('immersive-translate'),
      Object.create(Event.prototype),
      { isTrusted: true },
      new Proxy(new Event('click'), {}),
    ])
      expect(panel.capture(e)).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });
  it('异步重入只能派发一次；失败不返还意图；旧life query不触达host', async () => {
    let alive = true;
    const pending = deferred<boolean>(),
      set = vi.fn(() => pending.promise),
      query = vi.fn(async () => true);
    const panel = createClientPanelActions({ isActive: () => alive }, () => true, { query, set });
    const event = {},
      commit = panel.capture(event)!;
    const first = commit(true);
    expect(await commit(false)).toBe(false);
    expect(panel.capture(event)).toBeNull();
    pending.reject(Error('opaque'));
    expect(await first).toBe(false);
    expect(await commit(true)).toBe(false);
    expect(set).toHaveBeenCalledExactlyOnceWith(true);
    alive = false;
    expect(await panel.query()).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
  it.each(['popup', 'options', 'side-panel'] as const)(
    '缺targetTab兼容在%s中保持既有kind门',
    async (kind) => {
      const command = vi.fn(async () => true);
      const facade = createTranslationUiFacade({
        kind,
        hasGesture: () => true,
        command,
        report: vi.fn(),
      } as unknown as TranslationUiPort);
      const request = facade.browser.runtime.sendMessage({
        payload: {
          method: 'toggleSidePanel',
          data: { source: 'popup_more_settings', open: true, windowId: undefined },
        },
      });
      if (kind === 'popup') {
        expect(await request).toEqual({ ok: true, data: true });
        expect(command).toHaveBeenCalledExactlyOnceWith('openSidePanel', {});
      } else {
        await expect(request).rejects.toThrow();
        expect(command).not.toHaveBeenCalled();
      }
    },
  );
  it.each(['files', 'video', 'image', 'reward', 'text-invalid'])(
    '原popup明确%s目标不能借省略兼容进入text',
    async (targetTab) => {
      const command = vi.fn(async () => true);
      const facade = createTranslationUiFacade({
        kind: 'popup',
        hasGesture: () => true,
        command,
        report: vi.fn(),
      } as unknown as TranslationUiPort);
      await expect(
        facade.browser.runtime.sendMessage({
          payload: {
            method: 'toggleSidePanel',
            data: { source: 'popup_more_settings', open: true, targetTab },
          },
        }),
      ).rejects.toThrow();
      expect(command).not.toHaveBeenCalled();
    },
  );
  it('popup兼容不会缓存成功，主进程失败后可重试；闭合状态读取不虚报viewport', async () => {
    const command = vi.fn(async (method: string, data: unknown): Promise<unknown> => {
      void method;
      void data;
      return false;
    });
    const facade = createTranslationUiFacade({
      kind: 'popup',
      hasGesture: () => true,
      read: async () => ({
        settings: { revision: 1, values: {} },
        target: { id: 9, url: 'https://fixture.invalid/', title: '合成' },
      }),
      command,
      report: vi.fn(),
    } as unknown as TranslationUiPort);
    const send = (method: string, data: unknown) =>
      facade.browser.runtime.sendMessage({ payload: { method, data } });
    const content = (method: string, data: unknown) =>
      facade.browser.tabs.sendMessage(9, { payload: { method, data } });
    const data = { source: 'popup_more_settings', open: true };
    await expect(send('toggleSidePanel', data)).rejects.toThrow();
    command.mockResolvedValue(true);
    expect(await send('toggleSidePanel', data)).toEqual({ ok: true, data: true });
    command.mockResolvedValue(false);
    expect(await content('getSidePanelViewportSnapshot', {})).toEqual({
      ok: true,
      data: { kind: 'aibrowse-owned-side', open: false },
    });
    expect(
      await content('isNativeSidePanelVisible', {
        before: { kind: 'aibrowse-owned-side', open: true },
      }),
    ).toEqual({ ok: true, data: false });
  });
});

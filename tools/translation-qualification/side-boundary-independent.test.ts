import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import type { BrowserWindow, WebContentsView, IpcMainInvokeEvent } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestCapacity } from '../../src/main/translation/request-capacity';
import { UiTextSession } from '../../src/main/translation/ui-text-session';
import {
  parseTranslationBatch,
  parseTranslationOutput,
} from '../../src/main/translation/text-protocol';
import type {
  TextTranslationAdapter,
  TranslationBatch,
} from '../../src/main/translation/text-runtime';
import { TranslationPanelDock } from '../../src/main/translation/panel-dock';
import { isPanelBoundsPayload } from '../../src/shared/types/translation-panel';
import { createFixedClientProtocol } from '../../src/main/translation/client-protocol';
import { parseTranslationTermReferences } from '../../src/shared/translation-glossary';
import {
  TranslationUiHost,
  TranslationUiAuthority,
  type UiWindowRecord,
} from '../../src/main/translation/ui-host';
import { createUiSideFacade } from '../../src/main/translation/ui-side-facade';
import { createTranslationUiFacade } from '../../src/main/translation/ui-facade';
import type { UserDocumentBinding } from '../../src/main/translation/document-leases';

const native = vi.hoisted(() => ({
  createView: null as (() => WebContentsView) | null,
  createSession: null as (() => unknown) | null,
}));
vi.mock('electron', () => ({
  WebContentsView: class {
    constructor() {
      return native.createView!();
    }
  },
  session: { fromPartition: () => native.createSession!() },
}));

const selected = { sourceLanguage: 'en', targetLanguages: ['zh-CN'], services: ['google'] };
const batch = {
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  paragraphs: [{ id: 'p0', text: 'hello' }],
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function textSession(
  capacity = new RequestCapacity(),
  resolver?: () => Promise<TextTranslationAdapter | null>,
) {
  const life = new AbortController();
  const translate = vi.fn(async (request: TranslationBatch) =>
    request.paragraphs.map(({ id }) => ({ id, text: '译文' })),
  );
  const session = new UiTextSession({
    capacity,
    signal: life.signal,
    isCurrent: () => true,
    resolveAdapter: resolver ?? (async () => ({ translate })),
  });
  const request = { ...batch, ...session.begin(selected), requestId: 'r0', service: 'google' };
  return { session, life, translate, request };
}
afterEach(() => vi.useRealTimers());

describe('侧栏独立并发与协议反例', () => {
  it.each([
    ['google', 'pt', 'pt-br'],
    ['bing', 'ku', 'ckb'],
    ['bing', 'zh-Hans', 'zh-Hans'],
  ] as const)(
    'auto经%s协议%s到typed session再Adapter只映射一次',
    async (service, wire, canonical) => {
      const received: TranslationBatch[] = [];
      const f = textSession(undefined, async () => ({
        translate: async (value) => {
          received.push(value);
          return value.paragraphs;
        },
      }));
      const side = createUiSideFacade({
        kind: 'side-panel',
        hasGesture: () => true,
        sideTextBegin: async (input) => f.session.begin(input),
        sideTextTranslate: (input) => f.session.translate(input),
        sideTextCancel: async (input) => f.session.cancel(input),
      });
      const generation = await side.begin({
        sourceLanguage: 'auto',
        targetLanguages: ['fr'],
        services: [service],
      });
      const request =
        service === 'google'
          ? {
              url: 'https://translate-pa.googleapis.com/v1/translateHtml',
              method: 'POST',
              headers: {
                'content-type': 'application/json+protobuf',
                'x-goog-api-key': 'aibrowse-public-client',
              },
              body: JSON.stringify([[['hello'], wire, 'fr'], 'te_lib']),
            }
          : {
              url: `https://edge.microsoft.com/translate/translatetext?from=${wire}&to=fr&isEnterpriseClient=false`,
              method: 'POST',
              headers: { accept: '*/*', 'content-type': 'application/json' },
              body: '["hello"]',
            };
      await side.fetch({ ...generation, service, request });
      expect(received).toHaveLength(1);
      expect(received[0].sourceLanguage).toBe(canonical);
      expect(
        createFixedClientProtocol(parseTranslationTermReferences).mapLanguage(
          service,
          received[0].sourceLanguage,
        ),
      ).toBe(wire);
      await side.cancel(generation);
      f.session.dispose();
    },
  );
  it('真实Authority对侧栏精确sender/frame/route和旧代拒绝，设置保存即时取消旧物理任务', async () => {
    const frame = { url: 'aibrowse-translation-ui://client/side-panel.html' };
    const wc = { id: 914, mainFrame: frame };
    let now = 0,
      revision = 1;
    const pending = deferred<unknown>();
    const adapter = { translate: vi.fn(async () => pending.promise) };
    const f = textSession(undefined, async () => adapter);
    const record = {
      webContents: wc,
      binding: { signal: f.life.signal, isCurrent: () => true },
      kind: 'side-panel',
      gestureUntil: -1,
      text: f.session,
    } as unknown as UiWindowRecord;
    const store = {
      read: () => ({ revision }),
      save: () => ({ revision: ++revision }),
    } as unknown as ConstructorParameters<typeof TranslationUiAuthority>[0];
    const authority = new TranslationUiAuthority(store, () => now);
    authority.add(record);
    const event = { sender: wc, senderFrame: frame } as unknown as IpcMainInvokeEvent;
    const call = (method: string, data: unknown = {}) => authority.handle(event, { method, data });
    await expect(call('sideTextBegin', selected)).rejects.toThrow();
    await call('gesture');
    const generation = (await call('sideTextBegin', selected)) as { generation: number };
    for (const spoofed of [
      { ...event, sender: { ...wc } },
      { ...event, senderFrame: { ...frame } },
    ])
      await expect(
        authority.handle(spoofed as typeof event, { method: 'sideTextBegin', data: selected }),
      ).rejects.toThrow();
    frame.url += '?forged';
    await expect(call('sideLifecycle')).rejects.toThrow();
    frame.url = frame.url.split('?')[0];
    const result = call('sideTextTranslate', { ...f.request, ...generation });
    await vi.waitFor(() => expect(adapter.translate).toHaveBeenCalledOnce());
    await call('save', { revision: 1, values: {} });
    expect(await result).toEqual({ ok: false, code: 'cancelled' });
    expect(
      await call('sideTextTranslate', { ...f.request, ...generation, requestId: 'after-save' }),
    ).toEqual({ ok: false, code: 'denied' });
    pending.resolve(batch.paragraphs);
    await f.session.drain();
    now = 1501;
    await expect(call('sideTextBegin', selected)).rejects.toThrow();
    authority.clear();
  });
  it.each([false, true])('整代取消撤销后续新ID授权，含有在途=%s', async (inFlight) => {
    const pending = deferred<unknown>();
    const adapter = { translate: vi.fn(async () => pending.promise) };
    const f = textSession(undefined, async () => adapter);
    const first = inFlight ? f.session.translate(f.request) : null;
    if (first) await vi.waitFor(() => expect(adapter.translate).toHaveBeenCalledOnce());
    expect(f.session.cancel({ generation: f.request.generation })).toBe(true);
    if (first) expect(await first).toEqual({ ok: false, code: 'cancelled' });
    pending.resolve(batch.paragraphs);
    await f.session.drain();
    expect(await f.session.translate({ ...f.request, requestId: 'late-new-id' })).toEqual({
      ok: false,
      code: 'denied',
    });
    expect(adapter.translate).toHaveBeenCalledTimes(inFlight ? 1 : 0);
    expect((await f.session.translate({ ...f.request, ...f.session.begin(selected) })).ok).toBe(
      true,
    );
    f.session.dispose();
  });
  it('容量release幂等，不能通过重复释放制造第九槽', () => {
    const capacity = new RequestCapacity();
    const leases = Array.from({ length: 8 }, () => capacity.tryAcquire()!);
    expect(capacity.tryAcquire()).toBeNull();
    leases[0]();
    leases[0]();
    const next = capacity.tryAcquire();
    expect(next).not.toBeNull();
    expect(capacity.tryAcquire()).toBeNull();
    next!();
    leases.forEach((release) => release());
  });
  it('关闭的两个侧栏占满八槽，第三会话仅在真实resolve/reject后逐槽恢复', async () => {
    const capacity = new RequestCapacity();
    const outstanding = Array.from({ length: 8 }, () => deferred<unknown>());
    let index = 0;
    const adapter = { translate: vi.fn(() => outstanding[index++].promise) };
    const first = textSession(capacity, async () => adapter),
      second = textSession(capacity, async () => adapter);
    const replies = [first, second].flatMap((f) =>
      Array.from({ length: 4 }, (_, i) =>
        f.session.translate({ ...f.request, requestId: 'r' + i }),
      ),
    );
    await vi.waitFor(() => expect(adapter.translate).toHaveBeenCalledTimes(8));
    first.life.abort();
    second.life.abort();
    expect(await Promise.all(replies)).toEqual(
      Array.from({ length: 8 }, () => ({ ok: false, code: 'cancelled' })),
    );
    const next = textSession(capacity);
    expect(await next.session.translate(next.request)).toEqual({ ok: false, code: 'budget' });
    outstanding[0].reject(Error('private raw failure'));
    await vi.waitFor(async () =>
      expect((await next.session.translate(next.request)).ok).toBe(true),
    );
    expect(next.translate).toHaveBeenCalledOnce();
    outstanding.slice(1).forEach((p) => p.resolve([{ id: 'p0', text: 'late' }]));
    await Promise.all([first.session.drain(), second.session.drain()]);
    next.session.dispose();
  });
  it.each(['reject', 'resolve'] as const)(
    'resolver超时后%s不启动Adapter且排水等真实settle',
    async (mode) => {
      vi.useFakeTimers();
      const capacity = new RequestCapacity(1),
        pending = deferred<TextTranslationAdapter | null>();
      const adapter = { translate: vi.fn(async () => batch.paragraphs) };
      const f = textSession(capacity, async () => pending.promise);
      const result = f.session.translate(f.request);
      await vi.advanceTimersByTimeAsync(30000);
      expect(await result).toEqual({ ok: false, code: 'timeout' });
      expect(capacity.tryAcquire()).toBeNull();
      let drained = false;
      const drain = f.session.drain().then(() => {
        drained = true;
      });
      await Promise.resolve();
      expect(drained).toBe(false);
      if (mode === 'resolve') pending.resolve(adapter);
      else pending.reject(Error('private resolver'));
      await drain;
      expect(adapter.translate).not.toHaveBeenCalled();
      const release = capacity.tryAcquire();
      expect(release).not.toBeNull();
      release!();
      f.session.dispose();
    },
  );
  it('被拒的请求不消耗请求ID，但已接纳失败请求计入生命周期512次预算', async () => {
    const f = textSession(undefined, async () => null);
    expect(await f.session.translate({ ...f.request, url: 'https://forbidden' })).toEqual({
      ok: false,
      code: 'denied',
    });
    for (let i = 0; i < 512; i++) {
      expect(await f.session.translate({ ...f.request, ...f.session.begin(selected) })).toEqual({
        ok: false,
        code: 'service-error',
      });
    }
    expect(await f.session.translate({ ...f.request, ...f.session.begin(selected) })).toEqual({
      ok: false,
      code: 'budget',
    });
    f.session.dispose();
  });
  it('总字符上限精确到最后一字符，clear/begin及服务失败不退账', async () => {
    const f = textSession(undefined, async () => null);
    const paragraphs = Array.from({ length: 8 }, (_, i) => ({
      id: 'p' + i,
      text: 'x'.repeat(8192),
    }));
    for (let i = 0; i < 16; i++) {
      const items =
        i === 15
          ? paragraphs.map((p, j) => ({ ...p, text: j === 0 ? p.text.slice(1) : p.text }))
          : paragraphs;
      expect(
        await f.session.translate({
          ...f.request,
          ...f.session.begin(selected),
          paragraphs: items,
        }),
      ).toEqual({ ok: false, code: 'service-error' });
    }
    f.session.clear();
    const generation = f.session.begin(selected);
    expect(
      await f.session.translate({
        ...f.request,
        ...generation,
        paragraphs: [{ id: 'p0', text: 'xy' }],
      }),
    ).toEqual({ ok: false, code: 'budget' });
    expect(
      await f.session.translate({
        ...f.request,
        ...generation,
        paragraphs: [{ id: 'p0', text: 'x' }],
      }),
    ).toEqual({ ok: false, code: 'service-error' });
    expect(await f.session.translate({ ...f.request, ...f.session.begin(selected) })).toEqual({
      ok: false,
      code: 'budget',
    });
    f.session.dispose();
  });
  it.each(['getter', 'hidden', 'symbol', 'prototype', 'sparse'] as const)(
    '正文严格拒绝%s而不读取访问器',
    (kind) => {
      const item = { id: 'p0', text: 'hello' };
      let reads = 0;
      let paragraphs: unknown = [item];
      if (kind === 'getter')
        Object.defineProperty(item, 'text', {
          enumerable: true,
          get() {
            reads++;
            return 'bad';
          },
        });
      if (kind === 'hidden')
        Object.defineProperty(item, 'text', { enumerable: false, value: 'bad' });
      if (kind === 'symbol') Object.defineProperty(item, Symbol('secret'), { value: true });
      if (kind === 'prototype') Object.setPrototypeOf(item, { extra: true });
      if (kind === 'sparse') paragraphs = new Array(1);
      expect(parseTranslationBatch({ ...batch, paragraphs })).toBeNull();
      expect(parseTranslationOutput(paragraphs, batch)).toBeNull();
      expect(reads).toBe(0);
    },
  );
  it('冻结正文副本，异步resolver期间调用者修改不能改变送出的文本', async () => {
    const resolver = deferred<TextTranslationAdapter | null>();
    const f = textSession(undefined, async () => resolver.promise);
    const request = { ...f.request, paragraphs: [{ id: 'p0', text: 'before' }] };
    const reply = f.session.translate(request);
    request.paragraphs[0].text = 'after';
    const adapter = {
      translate: vi.fn(async (received: TranslationBatch) => {
        expect(Object.isFrozen(received.paragraphs[0])).toBe(true);
        return received.paragraphs;
      }),
    };
    resolver.resolve(adapter);
    expect(await reply).toEqual({ ok: true, translations: [{ id: 'p0', text: 'before' }] });
    f.session.dispose();
  });
  it('固定Google/Bing协议只接受原语种映射及精确端点，映射结果不能误称canonical', () => {
    const protocol = createFixedClientProtocol(parseTranslationTermReferences);
    const approved = { sourceLanguage: 'zh-CN', targetLanguage: 'zh-TW' };
    const request = {
      url: 'https://edge.microsoft.com/translate/translatetext?from=zh-Hans&to=zh-Hant&isEnterpriseClient=false',
      method: 'POST',
      headers: { accept: '*/*', 'content-type': 'application/json' },
      body: '["hello"]',
    };
    expect(protocol.parse('bing', approved, request)).toMatchObject({
      sourceLanguage: 'zh-Hans',
      targetLanguage: 'zh-Hant',
    });
    for (const url of [
      request.url + '&to=en',
      request.url.replace('edge.microsoft.com', 'evil.example'),
      request.url.replace('zh-Hans', 'en'),
    ])
      expect(() => protocol.parse('bing', approved, { ...request, url })).toThrow();
    expect(protocol.mapLanguage('google', 'pt-br')).toBe('pt');
    expect(protocol.mapLanguage('google', 'pt')).toBe('pt-PT');
  });
});

function dockFixture() {
  const renderer = new EventEmitter();
  const owner = Object.assign(new EventEmitter(), {
    webContents: renderer,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    getContentSize: () => [1200, 800],
  });
  const dock = new TranslationPanelDock({
    owner: owner as unknown as BrowserWindow,
    onState: vi.fn(),
  });
  const view = () => {
    let destroyed = false;
    const wc = Object.assign(new EventEmitter(), {
      isDestroyed: () => destroyed,
      close: vi.fn(() => {
        destroyed = true;
        wc.emit('destroyed');
      }),
    });
    return {
      webContents: wc,
      setBounds: vi.fn(),
      setVisible: vi.fn(),
    } as unknown as WebContentsView;
  };
  return { dock, owner, view };
}
describe('侧栏独立容器反例', () => {
  it('原popup在panel关闭后立即重开必须再次调用真实Host，不能缓存成功', async () => {
    let opened = false;
    const command = vi.fn(async (method: string) => {
      if (method === 'isSidePanelOpen') return opened;
      opened = true;
      return true;
    });
    const facade = createTranslationUiFacade({
      kind: 'popup',
      hasGesture: () => true,
      command,
      report: vi.fn(),
      read: async () => {
        throw Error('unexpected read');
      },
      save: async () => {
        throw Error('unexpected save');
      },
    });
    const input = {
      payload: {
        method: 'openSidePanelTab',
        data: { trigger: 'popup', openOnly: true, targetTab: 'text' },
      },
    };
    expect(await facade.browser.runtime.sendMessage(input)).toEqual({ ok: true, data: true });
    expect(opened).toBe(true);
    opened = false;
    expect(
      await facade.browser.runtime.sendMessage({ payload: { method: 'isOpenSidePanel' } }),
    ).toEqual({ ok: true, data: false });
    expect(await facade.browser.runtime.sendMessage(input)).toEqual({ ok: true, data: true });
    expect(opened).toBe(true);
    expect(
      await facade.browser.runtime.sendMessage({ payload: { method: 'isOpenSidePanel' } }),
    ).toEqual({ ok: true, data: true });
    expect(command.mock.calls.filter(([method]) => method === 'openSidePanel')).toHaveLength(2);
  });
  it('工具栏能够进入页内翻译及原有设置，旧侧栏订阅已退役', () => {
    const source = fs.readFileSync('src/renderer/src/App.tsx', 'utf8');
    expect(source).toMatch(
      /onOpenTranslation=\{\(\) => \{[\s\S]*?pageTranslationBar\.current\?\.toggle\(\)/u,
    );
    expect(source).toMatch(
      /<PageTranslationBar[\s\S]+?onTools=\{\(\) => \{[\s\S]*?openSettings\('translation'\);/u,
    );
    for (const member of ['TranslationPanel', 'onPanelChanged', 'getPanelState']) {
      expect(source).not.toContain(member);
    }
  });
  it('主UI只有主frame跨文档导航退役侧栏；子frame和hash导航不丢所有权', () => {
    const f = dockFixture(),
      view = f.view(),
      close = vi.fn();
    const token = f.dock.open(view, close);
    f.owner.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    f.owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    expect(f.dock.state().token).toBe(token);
    f.owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(f.dock.state().token).toBeNull();
    expect(close).toHaveBeenCalledOnce();
    expect(view.webContents.close).toHaveBeenCalledOnce();
    f.dock.dispose();
  });
  it('实际TranslationPanel的effect重放不关闭新实例，真正卸载仅关闭当前token', () => {
    const source = fs.readFileSync('src/renderer/src/translation/TranslationPanel.tsx', 'utf8');
    const output = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const refs: { current: unknown }[] = [];
    const microtasks: (() => void)[] = [];
    let cursor = 0,
      effect: (() => () => void) | undefined;
    const setPanelBounds = vi.fn(async () => true),
      closePanel = vi.fn(async () => true);
    const port = { setPanelBounds, closePanel };
    const exports: {
      TranslationPanel?: (props: {
        token: string;
        onClose: () => void;
        port: typeof port;
      }) => unknown;
    } = {};
    vm.runInNewContext(output, {
      exports,
      require: (name: string) =>
        name === 'react'
          ? {
              useRef: (initial: unknown) =>
                refs[cursor++] ?? (refs[cursor - 1] = { current: initial }),
              useLayoutEffect: (callback: () => () => void) => {
                effect = callback;
              },
            }
          : { jsx: () => null, jsxs: () => null },
      window: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      document: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      queueMicrotask: (fn: () => void) => microtasks.push(fn),
    });
    const render = (token: string) => {
      cursor = 0;
      exports.TranslationPanel!({ token, port, onClose: vi.fn() });
      refs[0].current = {
        getBoundingClientRect: () => ({ x: 700, y: 100, width: 300, height: 700 }),
      };
      return effect!();
    };
    const flush = () => microtasks.splice(0).forEach((fn) => fn());
    const first = render('old');
    first();
    const strictReplay = render('old');
    flush();
    expect(closePanel).not.toHaveBeenCalled();
    strictReplay();
    const replacement = render('new');
    flush();
    expect(closePanel).not.toHaveBeenCalled();
    replacement();
    flush();
    expect(closePanel).toHaveBeenCalledExactlyOnceWith({ token: 'new' });
    expect(setPanelBounds).toHaveBeenLastCalledWith({
      token: 'new',
      bounds: { x: 700, y: 100, width: 300, height: 700 },
    });
  });
  it.each(['TranslationPanelBounds', 'TranslationPanelClose'])(
    '正常主进程不注册已退役的 %s',
    (channel) => {
      const source = ts.createSourceFile(
        'index.ts',
        fs.readFileSync('src/main/index.ts', 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const handlers: string[] = [];
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && /(?:^|\.)handle$/u.test(node.expression.getText(source))) {
          handlers.push(node.arguments[0]?.getText(source) ?? '');
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      expect(handlers).toContain('IPC.TranslationWorkspaceRun');
      expect(handlers).not.toContain(`IPC.${channel}`);
      expect(source.text).not.toContain('LocalTranslationFeature');
      const build = fs.readFileSync('electron.vite.config.ts', 'utf8');
      expect(build).not.toMatch(/preload\/(?:translation-ui|user-content)\.ts/u);
    },
  );
  it.each(['success', 'failure'])('重复开窗等待实际加载%s，成功后崩溃撤销并排水', async (mode) => {
    const f = dockFixture();
    f.dock.dispose();
    let dead = false;
    const frame = { url: 'aibrowse-translation-ui://client/side-panel.html' };
    const loading = deferred<void>();
    const wc = Object.assign(new EventEmitter(), {
      id: 313,
      mainFrame: frame,
      getURL: () => frame.url,
      isDestroyed: () => dead,
      setWindowOpenHandler: vi.fn(),
      loadURL: vi.fn(async () => loading.promise),
      focus: vi.fn(),
      close: vi.fn(() => {
        dead = true;
        wc.emit('destroyed');
      }),
    });
    native.createView = () =>
      ({ webContents: wc, setVisible: vi.fn(), setBounds: vi.fn() }) as unknown as WebContentsView;
    native.createSession = () =>
      Object.assign(new EventEmitter(), {
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        webRequest: { onBeforeRequest: vi.fn() },
        protocol: { handle: vi.fn(), unhandle: vi.fn() },
      });
    const life = new AbortController(),
      release = vi.fn();
    const binding = {
      identity: {
        tabId: 'target',
        webContentsId: 7,
        generation: 1,
        navigationSerial: 1,
        loadSerial: 1,
      },
      signal: life.signal,
      isCurrent: () => true,
      release,
    } as unknown as UserDocumentBinding;
    const pending = deferred<unknown>();
    const adapter = { translate: vi.fn(async () => pending.promise) };
    let owned: UiTextSession | undefined;
    let rpc: ((event: IpcMainInvokeEvent, input: unknown) => Promise<unknown>) | undefined;
    const settings = {
      read: () => ({ revision: 1 }),
      save: vi.fn(),
    } as unknown as ConstructorParameters<typeof TranslationUiHost>[3];
    const host = new TranslationUiHost(
      {
        handle: (_channel, handler) => {
          rpc = handler;
        },
        removeHandler: vi.fn(),
      },
      new Map(),
      'controlled-preload.cjs',
      settings,
      undefined,
      {
        owner: f.owner as unknown as BrowserWindow,
        onState: vi.fn(),
        createTextSession: (_binding, isCurrent) => {
          owned = new UiTextSession({
            capacity: new RequestCapacity(),
            signal: life.signal,
            isCurrent,
            resolveAdapter: async () => adapter,
          });
          return owned;
        },
      },
    );
    const firstOpen = host.openPanel({ binding, onCommand: vi.fn() });
    expect(host.isPanelOpen(binding.identity)).toBe(false);
    const extraRelease = vi.fn();
    let secondSettled = false;
    const secondOpen = host.openPanel({
      binding: { ...binding, release: extraRelease },
      onCommand: vi.fn(),
    });
    void secondOpen.then(
      () => {
        secondSettled = true;
      },
      () => {
        secondSettled = true;
      },
    );
    const opens = Promise.allSettled([firstOpen, secondOpen]);
    await Promise.resolve();
    await Promise.resolve();
    try {
      expect(secondSettled).toBe(false);
    } catch (error) {
      loading.resolve();
      await opens;
      host.dispose();
      throw error;
    }
    if (mode === 'failure') loading.reject(Error('controlled load failure'));
    else loading.resolve();
    const opened = await opens;
    expect(extraRelease).toHaveBeenCalledOnce();
    expect(wc.loadURL).toHaveBeenCalledOnce();
    if (mode === 'failure') {
      expect(opened.map((result) => result.status)).toEqual(['rejected', 'rejected']);
      expect(host.panelState().token).toBeNull();
      expect(release).toHaveBeenCalledOnce();
      host.dispose();
      return;
    }
    expect(opened.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(host.isPanelOpen(binding.identity)).toBe(true);
    expect(host.isPanelOpen({ ...binding.identity, generation: 2 })).toBe(false);
    const event = { sender: wc, senderFrame: frame } as unknown as IpcMainInvokeEvent;
    await rpc!(event, { method: 'gesture', data: {} });
    await rpc!(event, { method: 'sideTextBegin', data: selected });
    const reply = owned!.translate({
      ...batch,
      generation: 1,
      requestId: 'native-owned',
      service: 'google',
    });
    await vi.waitFor(() => expect(adapter.translate).toHaveBeenCalledOnce());
    wc.emit('render-process-gone', {}, { reason: 'crashed' });
    try {
      expect(host.panelState().token).toBeNull();
      expect(host.isPanelOpen(binding.identity)).toBe(false);
      expect(wc.close).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
      expect(await reply).toEqual({ ok: false, code: 'cancelled' });
      let drained = false;
      const drain = host.drain().then(() => {
        drained = true;
      });
      await Promise.resolve();
      expect(drained).toBe(false);
      pending.resolve(batch.paragraphs);
      await drain;
    } finally {
      pending.resolve(batch.paragraphs);
      host.dispose();
      await owned!.drain();
    }
  });
  it.each(['x', 'y', 'width', 'height'])('不可枚举的非法%s不能绕过矩形数值门', (key) => {
    const bounds = { x: 0, y: 0, width: 20, height: 20 };
    Object.defineProperty(bounds, key, { value: 'invalid', enumerable: false });
    expect(isPanelBoundsPayload({ token: '00000000-0000-4000-8000-000000000000', bounds })).toBe(
      false,
    );
  });
  it('原生挂载失败关闭精确view且注销一次，后继仍可正常打开', () => {
    const f = dockFixture(),
      first = f.view(),
      close = vi.fn();
    f.owner.contentView.addChildView.mockImplementationOnce(() => {
      throw Error('attach failed');
    });
    expect(() => f.dock.open(first, close)).toThrow();
    expect(first.webContents.close).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(f.dock.state().token).toBeNull();
    const second = f.view(),
      token = f.dock.open(second, vi.fn());
    expect(f.dock.setBounds({ token, bounds: { x: 800, y: 100, width: 400, height: 700 } })).toBe(
      true,
    );
    expect(second.setVisible).toHaveBeenLastCalledWith(true);
    f.dock.dispose();
  });
  it('旧view已排队destroyed回调不能关闭替代view', () => {
    const f = dockFixture(),
      first = f.view(),
      second = f.view();
    f.dock.open(first, vi.fn());
    const late = first.webContents.listeners('destroyed')[0];
    const token = f.dock.open(second, vi.fn());
    late();
    expect(f.dock.state().token).toBe(token);
    expect(second.webContents.close).not.toHaveBeenCalled();
    f.owner.webContents.emit('render-process-gone');
    expect(second.webContents.close).toHaveBeenCalledOnce();
    f.dock.dispose();
  });
});

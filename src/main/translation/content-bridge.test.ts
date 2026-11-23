import { describe, it, expect, vi, afterEach } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import { DocumentLeases, type UserDocumentBinding } from './document-leases';
import { DocumentBootstrap } from './document-bootstrap';
import { InputTranslationSession } from './input-session';
import { HoverTranslationSession } from './hover-session';
import { SelectionTranslationSession } from './selection-session';
import { SubtitleTranslationSession } from './subtitle-session';
import { TranslationTextRuntime, type TranslationSender } from './text-runtime';
import {
  TranslationContentBridge,
  TRANSLATION_CONTENT_CHANNELS as channels,
} from './content-bridge';
const nonce = 'a'.repeat(32);
function fixture() {
  const handlers = new Map<string, (e: TranslationSender, p: unknown) => unknown>();
  const ipc = {
    handle: (c: string, h: (e: TranslationSender, p: unknown) => unknown) => {
      if (handlers.has(c)) throw new Error('重复');
      handlers.set(c, h);
    },
    removeHandler: vi.fn((c: string) => handlers.delete(c)),
  };
  const send = vi.fn();
  const execute = vi.fn(async () => nonce);
  const sender = { executeJavaScriptInIsolatedWorld: execute } as unknown as WebContents;
  const frame = { send } as unknown as WebFrameMain;
  const abort = new AbortController();
  const binding: UserDocumentBinding = {
    identity: {
      tabId: 'user',
      webContentsId: 1,
      generation: 1,
      navigationSerial: 1,
      loadSerial: 1,
    },
    webContents: sender,
    mainFrame: frame,
    signal: abort.signal,
    isCurrent: () => !abort.signal.aborted,
    release: vi.fn(),
  };
  const port = { observeUserDocument: (id: string) => (id === 'user' ? binding : null) };
  const leases = new DocumentLeases(port);
  const bootstrap = new DocumentBootstrap(port, leases);
  const runtime = new TranslationTextRuntime(leases);
  const openOptions = vi.fn(
    async (identity: UserDocumentBinding['identity']) => identity.tabId === 'user',
  );
  const panel = {
    query: vi.fn((identity: UserDocumentBinding['identity']) => identity.tabId === 'user'),
    set: vi.fn(
      async (identity: UserDocumentBinding['identity'], open: boolean) =>
        identity.tabId === 'user' && typeof open === 'boolean',
    ),
    saveEntry: vi.fn(
      (
        identity: UserDocumentBinding['identity'],
        revision: number,
        entry: 'hidden' | 'hover' | 'pin',
      ) => {
        if (identity.tabId !== 'user') throw Error('错误文档');
        return { revision: revision + 1, entry };
      },
    ),
  };
  const guide = { read: vi.fn(() => true), dismiss: vi.fn(() => true) };
  const bridge = new TranslationContentBridge(
    ipc,
    port,
    bootstrap,
    leases,
    runtime,
    openOptions,
    panel,
    guide,
  );
  const adapter = { translate: vi.fn(async () => [{ id: 'p1', text: '译文' }]) };
  const event = { sender, senderFrame: frame };
  const packet = () => {
    const p = send.mock.calls.find((c) => c[1]?.type === 'grant')?.[1] as {
      leaseId: string;
      nonce: string;
    };
    return { leaseId: p.leaseId, nonce: p.nonce };
  };
  const call = (channel: string, p: unknown, e: TranslationSender = event) =>
    handlers.get(channel)!(e, p);
  const activate = async (
    input?: InputTranslationSession,
    hover?: HoverTranslationSession,
    selection?: SelectionTranslationSession,
    subtitle?: SubtitleTranslationSession,
  ) => {
    const pending = bridge.activate('user', adapter, input, hover, selection, subtitle);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    const p = packet();
    expect(call(channels.ready, { leaseId: p.leaseId, nonce: p.nonce })).toBe(true);
    expect(await pending).toBe(true);
    return p;
  };
  const request = (p: { leaseId: string; nonce: string }) => ({
    ...p,
    requestId: 'r1',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p1', text: 'Original' }],
  });
  return {
    handlers,
    openOptions,
    panel,
    guide,
    ipc,
    send,
    execute,
    sender,
    frame,
    abort,
    binding,
    leases,
    bootstrap,
    runtime,
    bridge,
    adapter,
    event,
    packet,
    call,
    activate,
    request,
    dispose: () => {
      bridge.dispose();
      bootstrap.dispose();
      runtime.dispose();
      leases.dispose();
    },
  };
}
afterEach(() => vi.useRealTimers());
describe('TranslationContentBridge', () => {
  it('划词commit严格绑定ready/frame/nonce/op，错误输入零保存，导航撤销', async () => {
    const f = fixture();
    let preference = {
      revision: 0,
      inputTargetLanguage: 'en',
      selectionService: 'bing' as 'bing' | 'google' | 'aibrowse-model',
    };
    const save = vi.fn((revision: number, service: typeof preference.selectionService) => {
      preference = { ...preference, revision: revision + 1, selectionService: service };
      return { previousRevision: revision, revision: revision + 1, service };
    });
    const resolveAdapter = vi.fn(async () => f.adapter);
    const session = new SelectionTranslationSession({
      signal: f.abort.signal,
      targetLanguage: 'zh-CN',
      isCurrent: () => true,
      supportsLanguage: () => true,
      readPreference: () => preference,
      saveServicePreference: save,
      resolveAdapter,
    });
    const auth = await f.activate(undefined, undefined, session);
    expect(
      await f.call(channels.beginSelection, {
        ...auth,
        operationId: 's',
        requestedTargetLanguage: 'zh-CN',
      }),
    ).toMatchObject({ service: 'bing' });
    expect(resolveAdapter).not.toHaveBeenCalled();
    const payload = { ...auth, operationId: 's', generation: 1, service: 'google' };
    for (const event of [
      { sender: {} as WebContents, senderFrame: f.frame },
      { sender: f.sender, senderFrame: {} as WebFrameMain },
      { ...f.event, senderFrame: null },
    ])
      expect(f.call(channels.commitSelectionService, payload, event)).toBeNull();
    const getter = vi.fn(() => 'google');
    for (const value of [
      { ...payload, nonce: 'stale' },
      { ...payload, generation: 2 },
      { ...payload, preferences: preference },
      Object.defineProperty({ ...payload }, 'service', { get: getter }),
    ])
      expect(f.call(channels.commitSelectionService, value)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(f.call(channels.commitSelectionService, payload)).toEqual({
      operationId: 's',
      generation: 1,
      service: 'google',
      baseRevision: 0,
      previousRevision: 0,
      revision: 1,
      preferences: { inputTargetLanguage: 'en', selectionService: 'google' },
    });
    f.abort.abort();
    expect(f.call(channels.commitSelectionService, payload)).toBeNull();
    expect(
      await f.call(channels.beginSelection, {
        ...auth,
        operationId: 'new',
        requestedTargetLanguage: 'zh-CN',
      }),
    ).toBeNull();
    expect(save).toHaveBeenCalledOnce();
    f.dispose();
  });
  it('悬停仅已ready精确frame文档可begin/cancel，旧授权及getter零resolver', async () => {
    const f = fixture();
    const resolveAdapter = vi.fn(async () => f.adapter);
    const hover = new HoverTranslationSession({
      signal: f.abort.signal,
      service: 'bing',
      targetLanguage: 'zh-CN',
      supportsLanguage: () => true,
      isCurrent: () => true,
      resolveAdapter,
    });
    const auth = await f.activate(undefined, hover);
    const payload = { ...auth, operationId: 'h', requestedTargetLanguage: 'zh-CN' };
    for (const event of [
      { sender: {} as WebContents, senderFrame: f.frame },
      { sender: f.sender, senderFrame: {} as WebFrameMain },
      { sender: f.sender, senderFrame: null },
    ]) {
      expect(await f.call(channels.beginHover, payload, event)).toBeNull();
      expect(f.call(channels.cancelHover, { ...auth, operationId: 'h' }, event)).toBe(false);
    }
    const getter = vi.fn(() => auth.leaseId);
    expect(
      await f.call(
        channels.beginHover,
        Object.defineProperty({ ...payload }, 'leaseId', { get: getter }),
      ),
    ).toBeNull();
    expect(await f.call(channels.beginHover, { ...payload, nonce: 'old' })).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    expect(resolveAdapter).not.toHaveBeenCalled();
    expect(await f.call(channels.beginHover, payload)).toEqual({
      operationId: 'h',
      generation: 1,
      service: 'bing',
      targetLanguages: ['zh-CN'],
    });
    expect(
      await f.call(channels.translate, {
        ...f.request(auth),
        hoverOperation: { operationId: 'h', generation: 1 },
      }),
    ).toEqual({ ok: true, translations: [{ id: 'p1', text: '译文' }] });
    expect(f.call(channels.cancelHover, { ...auth, operationId: 'h' })).toBe(true);
    f.abort.abort();
    expect(await f.call(channels.beginHover, { ...payload, operationId: 'next' })).toBeNull();
    expect(resolveAdapter).toHaveBeenCalledOnce();
    f.dispose();
  });
  it('目标提交精确授权/op/target，getter与旧文档均零提交', async () => {
    const f = fixture();
    const session = new InputTranslationSession({
      signal: f.abort.signal,
      service: 'google',
      isCurrent: () => true,
      supportsLanguage: (code) => ['en', 'ja'].includes(code),
      resolveAdapter: async () => f.adapter,
    });
    const commit = vi.spyOn(session, 'commitTarget').mockReturnValue(null);
    const auth = await f.activate(session);
    const payload = { ...auth, operationId: 'one', generation: 1, targetLanguage: 'ja' };
    expect(f.call(channels.commitInputTarget, payload)).toBeNull();
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      operationId: 'one',
      generation: 1,
      targetLanguage: 'ja',
    });
    commit.mockClear();
    const getter = vi.fn(() => 'ja');
    for (const value of [
      { ...payload, values: {} },
      { ...payload, nonce: 'wrong' },
      Object.defineProperty({ ...payload }, 'targetLanguage', { get: getter }),
    ])
      expect(f.call(channels.commitInputTarget, value)).toBeNull();
    expect(
      f.call(channels.commitInputTarget, payload, { ...f.event, senderFrame: {} as WebFrameMain }),
    ).toBeNull();
    f.abort.abort();
    expect(f.call(channels.commitInputTarget, payload)).toBeNull();
    expect(commit).not.toHaveBeenCalled();
    expect(getter).not.toHaveBeenCalled();
    f.dispose();
  });
  it('引导在ready之前无存储调用，失败不破坏翻译通道且新文档可重新读取', async () => {
    const f = fixture();
    const pending = f.bridge.activate('user', f.adapter);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalled());
    const auth = f.packet();
    expect(f.call(channels.readGuide, auth)).toBe(false);
    expect(f.call(channels.dismissGuide, auth)).toBe(false);
    expect(f.guide.read).not.toHaveBeenCalled();
    expect(f.guide.dismiss).not.toHaveBeenCalled();
    expect(f.call(channels.ready, auth)).toBe(true);
    expect(await pending).toBe(true);
    f.guide.dismiss.mockImplementationOnce(() => {
      throw Error('private');
    });
    expect(f.call(channels.dismissGuide, auth)).toBe(false);
    expect(await f.call(channels.translate, f.request(auth))).toEqual({
      ok: true,
      translations: [{ id: 'p1', text: '译文' }],
    });
    expect(f.call(channels.readGuide, auth)).toBe(true);
    f.dispose();
  });
  it('引导仅精确ready文档可读/关闭，错frame/nonce/getter/导航零存储调用', async () => {
    const f = fixture();
    const auth = await f.activate();
    for (const channel of ['translation-content:read-guide', 'translation-content:dismiss-guide']) {
      expect(await f.call(channel, auth)).toBe(true);
      f.guide.read.mockClear();
      f.guide.dismiss.mockClear();
      expect(await f.call(channel, { ...auth, key: 'other' })).toBe(false);
      expect(await f.call(channel, { ...auth, nonce: 'b'.repeat(32) })).toBe(false);
      expect(await f.call(channel, auth, { ...f.event, senderFrame: {} as WebFrameMain })).toBe(
        false,
      );
      expect(await f.call(channel, auth, { ...f.event, sender: {} as WebContents })).toBe(false);
      const getter = vi.fn(() => auth.nonce);
      expect(
        await f.call(
          channel,
          Object.defineProperty({ leaseId: auth.leaseId }, 'nonce', {
            get: getter,
            enumerable: true,
          }),
        ),
      ).toBe(false);
      expect(getter).not.toHaveBeenCalled();
      expect(f.guide.read).not.toHaveBeenCalled();
      expect(f.guide.dismiss).not.toHaveBeenCalled();
    }
    f.abort.abort();
    expect(await f.call('translation-content:read-guide', auth)).toBe(false);
    expect(await f.call('translation-content:dismiss-guide', auth)).toBe(false);
    expect(f.guide.read).not.toHaveBeenCalled();
    expect(f.guide.dismiss).not.toHaveBeenCalled();
    f.dispose();
  });
  it('输入用途只能来自已ready的精确文档，伪frame与getter不调用runtime', async () => {
    const f = fixture();
    const begin = vi.spyOn(f.runtime, 'beginInput').mockResolvedValue(null);
    const cancel = vi.spyOn(f.runtime, 'cancelInput').mockReturnValue(true);
    expect(
      await f.call(channels.beginInput, {
        leaseId: 'none',
        nonce,
        operationId: 'input_1',
        requestedTargetLanguage: 'ja',
      }),
    ).toBeNull();
    const auth = await f.activate();
    const payload = { ...auth, operationId: 'input_1', requestedTargetLanguage: 'ja' };
    expect(
      await f.call(channels.beginInput, payload, { ...f.event, senderFrame: {} as WebFrameMain }),
    ).toBeNull();
    const getter = vi.fn(() => auth.leaseId);
    const hostile = { ...payload };
    Object.defineProperty(hostile, 'leaseId', { get: getter, enumerable: true });
    expect(await f.call(channels.beginInput, hostile)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(await f.call(channels.beginInput, payload)).toBeNull();
    expect(begin).toHaveBeenCalledWith(f.event, payload);
    expect(f.call(channels.cancelInput, { ...auth, operationId: 'input_1' })).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    f.bridge.deactivate('user');
    expect(f.call(channels.cancelInput, { ...auth, operationId: 'input_1' })).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    f.dispose();
  });
  it('侧栏入口设置只接受固定三态与CAS版本，不获得任意设置保存权限', async () => {
    const f = fixture();
    const auth = await f.activate();
    for (const entry of ['hidden', 'hover', 'pin'] as const) {
      expect(await f.call(channels.setPanelEntry, { ...auth, revision: 0, entry })).toEqual({
        revision: 1,
        entry,
      });
      expect(f.panel.saveEntry).toHaveBeenLastCalledWith(f.binding.identity, 0, entry);
    }
    f.panel.saveEntry.mockClear();
    for (const input of [
      { ...auth, revision: -1, entry: 'hover' },
      { ...auth, revision: 1.2, entry: 'hover' },
      { ...auth, revision: Number.MAX_SAFE_INTEGER, entry: 'hover' },
      { ...auth, revision: 0, entry: 'script' },
      { ...auth, revision: 0, entry: 'hover', values: {} },
      { ...auth, nonce: 'b'.repeat(32), revision: 0, entry: 'hover' },
    ])
      expect(await f.call(channels.setPanelEntry, input)).toBeNull();
    const getter = vi.fn(() => 'hover');
    expect(
      await f.call(
        channels.setPanelEntry,
        Object.defineProperty({ ...auth, revision: 0 }, 'entry', { enumerable: true, get: getter }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    expect(f.panel.saveEntry).not.toHaveBeenCalled();
    expect(
      await f.call(
        channels.setPanelEntry,
        { ...auth, revision: 0, entry: 'hover' },
        { sender: f.sender, senderFrame: {} as WebFrameMain },
      ),
    ).toBeNull();
    f.panel.saveEntry.mockImplementationOnce(() => {
      throw Error('conflict');
    });
    expect(
      await f.call(channels.setPanelEntry, { ...auth, revision: 0, entry: 'hover' }),
    ).toBeNull();
    f.abort.abort();
    expect(
      await f.call(channels.setPanelEntry, { ...auth, revision: 0, entry: 'hover' }),
    ).toBeNull();
    expect(f.panel.saveEntry).toHaveBeenCalledOnce();
    f.dispose();
  });
  it('侧栏查询和开关只作用于冻结原生文档，不能携带目标或窗口token', async () => {
    const f = fixture();
    const auth = await f.activate();
    expect(await f.call(channels.queryPanel, auth)).toBe(true);
    expect(f.panel.query).toHaveBeenCalledExactlyOnceWith(f.binding.identity);
    expect(await f.call(channels.setPanel, { ...auth, open: true })).toBe(true);
    expect(await f.call(channels.setPanel, { ...auth, open: false })).toBe(true);
    expect(f.panel.set.mock.calls).toEqual([
      [f.binding.identity, true],
      [f.binding.identity, false],
    ]);
    f.panel.query.mockClear();
    f.panel.set.mockClear();
    for (const extra of [{ token: 'other' }, { tabId: 'task' }, { url: 'https://evil' }]) {
      expect(await f.call(channels.queryPanel, { ...auth, ...extra })).toBe(false);
      expect(await f.call(channels.setPanel, { ...auth, open: true, ...extra })).toBe(false);
    }
    for (const open of [undefined, null, 1, 'true'])
      expect(await f.call(channels.setPanel, { ...auth, open })).toBe(false);
    expect(f.panel.query).not.toHaveBeenCalled();
    expect(f.panel.set).not.toHaveBeenCalled();
    f.dispose();
  });
  it('侧栏拒绝错frame/sender/nonce/未ready，撤销后晚到结果为false并释放观察', async () => {
    const f = fixture();
    const auth = await f.activate();
    for (const event of [
      { sender: {} as WebContents, senderFrame: f.frame },
      { sender: f.sender, senderFrame: {} as WebFrameMain },
      { sender: f.sender, senderFrame: null },
    ]) {
      expect(await f.call(channels.queryPanel, auth, event)).toBe(false);
      expect(await f.call(channels.setPanel, { ...auth, open: true }, event)).toBe(false);
    }
    expect(await f.call(channels.queryPanel, { ...auth, nonce: 'b'.repeat(32) })).toBe(false);
    expect(f.panel.query).not.toHaveBeenCalled();
    expect(f.panel.set).not.toHaveBeenCalled();
    let finish!: (value: boolean) => void;
    f.panel.set.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = f.call(channels.setPanel, { ...auth, open: true });
    await vi.waitFor(() => expect(f.panel.set).toHaveBeenCalledOnce());
    vi.mocked(f.binding.release).mockClear();
    f.abort.abort();
    // The fixture shares one spy for the lease observation and this operation's observation.
    expect(f.binding.release).toHaveBeenCalledOnce();
    finish(true);
    expect(await pending).toBe(false);
    expect(f.binding.release).toHaveBeenCalledTimes(2);
    expect(await f.call(channels.queryPanel, auth)).toBe(false);
    expect(await f.call(channels.setPanel, { ...auth, open: false })).toBe(false);
    expect(f.panel.set).toHaveBeenCalledOnce();
    f.dispose();
  });
  it('侧栏拒绝隐藏字段和getter，不执行对象访问器；未ready不查询', async () => {
    const f = fixture();
    const pending = f.bridge.activate('user', f.adapter);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalled());
    const auth = f.packet();
    expect(await f.call(channels.queryPanel, auth)).toBe(false);
    expect(await f.call(channels.setPanel, { ...auth, open: true })).toBe(false);
    expect(f.call(channels.ready, auth)).toBe(true);
    expect(await pending).toBe(true);
    const getter = vi.fn(() => true);
    const accessor = Object.defineProperty({ ...auth }, 'open', { enumerable: true, get: getter });
    const hidden = Object.defineProperty({ ...auth }, 'open', { enumerable: false, value: true });
    for (const payload of [accessor, hidden])
      expect(await f.call(channels.setPanel, payload)).toBe(false);
    expect(getter).not.toHaveBeenCalled();
    expect(f.panel.query).not.toHaveBeenCalled();
    expect(f.panel.set).not.toHaveBeenCalled();
    f.dispose();
  });
  it('设置开窗并发拒绝不释放首个操作，撤销后晚开窗结果拒绝', async () => {
    const f = fixture();
    const auth = await f.activate();
    let finish!: (value: boolean) => void;
    f.openOptions.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = f.call(channels.openOptions, auth);
    expect(await f.call(channels.openOptions, auth)).toBe(false);
    expect(await f.call(channels.openOptions, auth)).toBe(false);
    expect(f.openOptions).toHaveBeenCalledOnce();
    f.abort.abort();
    finish(true);
    expect(await first).toBe(false);
    f.dispose();
  });
  it('设置打开只接受当前原生文档租约且拒绝URL及伪sender', async () => {
    const f = fixture();
    const auth = await f.activate();
    const channel = 'translation-content:open-options';
    expect(f.handlers.has(channel)).toBe(true);
    for (const input of [
      { ...auth, nonce: 'b'.repeat(32) },
      { ...auth, url: 'https://evil' },
      { nonce: auth.nonce },
    ])
      expect(await f.call(channel, input)).toBe(false);
    for (const event of [
      { sender: {} as WebContents, senderFrame: f.frame },
      { sender: f.sender, senderFrame: {} as WebFrameMain },
      { sender: f.sender, senderFrame: null },
    ])
      expect(await f.call(channel, auth, event)).toBe(false);
    expect(f.openOptions).not.toHaveBeenCalled();
    expect(await f.call(channel, auth)).toBe(true);
    expect(f.openOptions).toHaveBeenCalledExactlyOnceWith(f.binding.identity);
    f.abort.abort();
    expect(await f.call(channel, auth)).toBe(false);
    expect(f.openOptions).toHaveBeenCalledOnce();
    f.dispose();
  });
  it('仅main可activate；等待精确文档ready并只注册闭合IPC', async () => {
    const f = fixture();
    expect([...f.handlers.keys()].sort()).toEqual(
      [
        channels.ready,
        channels.beginInput,
        channels.cancelInput,
        channels.beginHover,
        channels.cancelHover,
        channels.beginSelection,
        channels.cancelSelection,
        channels.beginSubtitle,
        channels.cancelSubtitle,
        channels.commitSelectionService,
        channels.commitInputTarget,
        channels.translate,
        channels.cancel,
        channels.openOptions,
        channels.queryPanel,
        channels.setPanel,
        channels.setPanelEntry,
        channels.readGuide,
        channels.dismissGuide,
      ].sort(),
    );
    expect(await f.bridge.activate('task', f.adapter)).toBe(false);
    expect(f.bridge.getAuthorization('task')).toBeNull();
    expect(f.bridge.getAuthorization('user')).toBeNull();
    const p = await f.activate();
    expect(f.bridge.getAuthorization('user')).toEqual(p);
    expect(await f.call(channels.translate, f.request(p))).toEqual({
      ok: true,
      translations: [{ id: 'p1', text: '译文' }],
    });
    f.dispose();
    expect(f.bridge.getAuthorization('user')).toBeNull();
    expect(f.handlers.size).toBe(0);
    f.bridge.dispose();
    expect(f.ipc.removeHandler).toHaveBeenCalledTimes(19);
  });
  it('未ready、otherwc、iframe、nullframe均不能用租约', async () => {
    const f = fixture();
    const pending = f.bridge.activate('user', f.adapter);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalled());
    const p = f.packet();
    expect(f.bridge.getAuthorization('user')).toBeNull();
    expect(await f.call(channels.translate, f.request(p))).toEqual({ ok: false, code: 'denied' });
    for (const event of [
      { sender: {} as WebContents, senderFrame: f.frame },
      { sender: f.sender, senderFrame: {} as WebFrameMain },
      { sender: f.sender, senderFrame: null },
    ])
      expect(f.call(channels.ready, { leaseId: p.leaseId, nonce: p.nonce }, event)).toBe(false);
    expect(f.call(channels.ready, { leaseId: p.leaseId, nonce: p.nonce })).toBe(true);
    expect(await pending).toBe(true);
    expect(
      await f.call(channels.translate, f.request(p), {
        sender: f.sender,
        senderFrame: {} as WebFrameMain,
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(f.adapter.translate).not.toHaveBeenCalled();
    f.dispose();
  });
  it('真实导航abort撤销grant及旧ready，取消未返回请求', async () => {
    const f = fixture();
    const p = await f.activate();
    let resolve!: (v: { id: string; text: string }[]) => void;
    f.adapter.translate.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const work = f.call(channels.translate, f.request(p));
    await vi.waitFor(() => expect(f.adapter.translate).toHaveBeenCalled());
    f.abort.abort();
    expect(await work).toEqual({ ok: false, code: 'cancelled' });
    expect(f.call(channels.ready, { leaseId: p.leaseId, nonce: p.nonce })).toBe(false);
    expect(f.send).toHaveBeenLastCalledWith(channels.authorize, {
      type: 'revoke',
      leaseId: p.leaseId,
    });
    resolve([{ id: 'p1', text: 'late' }]);
    f.dispose();
  });
  it('disable中尚未完成bootstrap不能晚到grant', async () => {
    const f = fixture();
    let resolve!: (n: string) => void;
    f.execute.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const hover = new HoverTranslationSession({
      signal: f.abort.signal,
      service: 'bing',
      targetLanguage: 'zh-CN',
      supportsLanguage: () => true,
      isCurrent: () => true,
      resolveAdapter: async () => f.adapter,
    });
    const dispose = vi.spyOn(hover, 'dispose');
    const pending = f.bridge.activate('user', f.adapter, undefined, hover);
    f.bridge.disable();
    expect(dispose).toHaveBeenCalledOnce();
    expect(await hover.begin({ operationId: 'late', requestedTargetLanguage: 'zh-CN' })).toBeNull();
    expect(await pending).toBe(false);
    resolve(nonce);
    await Promise.resolve();
    await Promise.resolve();
    expect(f.send).not.toHaveBeenCalled();
    expect(await f.bridge.activate('user', f.adapter)).toBe(false);
    f.dispose();
  });
  it('并发activate旧完成不能撤销或替换新grant', async () => {
    const f = fixture();
    let old!: (n: string) => void;
    f.execute.mockImplementationOnce(
      () =>
        new Promise((done) => {
          old = done;
        }),
    );
    const first = f.bridge.activate('user', f.adapter);
    const second = f.bridge.activate('user', f.adapter);
    expect(await first).toBe(false);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalled());
    const p = f.packet();
    expect(f.call(channels.ready, { leaseId: p.leaseId, nonce: p.nonce })).toBe(true);
    expect(await second).toBe(true);
    old(nonce);
    await Promise.resolve();
    await Promise.resolve();
    expect(await f.call(channels.translate, f.request(p))).toMatchObject({ ok: true });
    f.dispose();
  });
  it('ready旧nonce/额外字段拒绝；内容未知字段及重复ID不能调用adapter', async () => {
    const f = fixture();
    const pending = f.bridge.activate('user', f.adapter);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalled());
    const p = f.packet();
    expect(f.call(channels.ready, { leaseId: p.leaseId, nonce: 'b'.repeat(32) })).toBe(false);
    expect(f.call(channels.ready, { leaseId: p.leaseId, nonce: p.nonce, activate: true })).toBe(
      false,
    );
    expect(f.call(channels.ready, { leaseId: p.leaseId, nonce: p.nonce })).toBe(true);
    await pending;
    expect(await f.call(channels.translate, { ...f.request(p), url: 'https://x' })).toEqual({
      ok: false,
      code: 'denied',
    });
    await f.call(channels.translate, f.request(p));
    expect(await f.call(channels.translate, f.request(p))).toEqual({ ok: false, code: 'denied' });
    expect(f.adapter.translate).toHaveBeenCalledTimes(1);
    f.dispose();
  });
  it('未ready超时和dispose都失效且不重注册通道', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const pending = f.bridge.activate('user', f.adapter);
    await vi.advanceTimersByTimeAsync(10001);
    expect(await pending).toBe(false);
    f.dispose();
    expect(f.handlers.size).toBe(0);
    expect(await f.bridge.activate('user', f.adapter)).toBe(false);
  });
});

it('字幕通道只在精确ready租约与可选main session下可用，deactivate销毁session', async () => {
  const f = fixture();
  const source = {
    operationId: 'subtitle',
    mediaId: 'media',
    trackId: 'track',
    trackRevision: 1,
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    cues: [{ id: 'p1', start: 0, end: 2, text: 'Original' }],
  };
  expect(await f.call(channels.beginSubtitle, { leaseId: 'unknown', nonce, ...source })).toBeNull();
  const session = new SubtitleTranslationSession({
    signal: f.abort.signal,
    service: 'bing',
    targetLanguage: 'zh-CN',
    isCurrent: () => !f.abort.signal.aborted,
    supportsLanguage: () => true,
    resolveAdapter: async () => f.adapter,
  });
  const dispose = vi.spyOn(session, 'dispose');
  const auth = await f.activate(undefined, undefined, undefined, session);
  expect(
    await f.call(
      channels.beginSubtitle,
      { ...auth, ...source },
      { ...f.event, senderFrame: {} as WebFrameMain },
    ),
  ).toBeNull();
  expect(await f.call(channels.beginSubtitle, { ...auth, ...source, nonce: 'wrong' })).toBeNull();
  const grant = await f.call(channels.beginSubtitle, { ...auth, ...source });
  expect(grant).toMatchObject({
    operationId: 'subtitle',
    generation: 1,
    service: 'bing',
    targetLanguage: 'zh-CN',
  });
  const token = { operationId: 'subtitle', generation: 1 };
  expect(
    await f.call(channels.translate, { ...f.request(auth), subtitleOperation: token }),
  ).toEqual({ ok: true, translations: [{ id: 'p1', text: '译文' }] });
  expect(
    await f.call(
      channels.cancelSubtitle,
      { ...auth, ...token },
      { ...f.event, sender: {} as WebContents },
    ),
  ).toBe(false);
  expect(await f.call(channels.cancelSubtitle, { ...auth, ...token })).toBe(true);
  f.bridge.deactivate('user');
  expect(dispose).toHaveBeenCalled();
  expect(
    await f.call(channels.beginSubtitle, { ...auth, ...source, operationId: 'later' }),
  ).toBeNull();
  expect(await f.call(channels.cancelSubtitle, { ...auth, ...token })).toBe(false);
  f.dispose();
});

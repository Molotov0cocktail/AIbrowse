import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, WebContents, WebFrameMain } from 'electron';
import { LocalTranslationFeature } from '../../src/main/translation/feature';
import { TranslationClientCoordinator } from '../../src/main/translation/client-coordinator';
import {
  DocumentLeases,
  type UserDocumentBinding,
  type UserDocumentIdentity,
} from '../../src/main/translation/document-leases';
import {
  DocumentBootstrap,
  DOCUMENT_BOOTSTRAP_SCRIPT,
} from '../../src/main/translation/document-bootstrap';
import {
  TranslationContentBridge,
  TRANSLATION_CONTENT_CHANNELS as channels,
} from '../../src/main/translation/content-bridge';
import {
  TranslationTextRuntime,
  type TextTranslationAdapter,
  type TranslationSender,
  type TranslationBatch,
} from '../../src/main/translation/text-runtime';
import { RequestCapacity } from '../../src/main/translation/request-capacity';
import type { ClientAssets } from '../../src/main/translation/client-assets';
import type { ClientSettingsSnapshot } from '../../src/main/translation/client-settings';
import type { TranslationUiOpenOptions } from '../../src/main/translation/ui-host';
import { logWarn } from '../../src/main/logger';

vi.mock('electron', () => ({
  ipcMain: {},
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
}));
vi.mock('../../src/main/logger', () => ({ logWarn: vi.fn() }));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const flush = () => new Promise<void>((done) => setImmediate(done));
const batch = {
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  paragraphs: [{ id: 'p0', text: 'synthetic' }],
};
function fixture(count = 2, capacity = new RequestCapacity()) {
  const handlers = new Map<string, (event: TranslationSender, value: unknown) => unknown>();
  const settings: ClientSettingsSnapshot = {
    version: 2,
    revision: 1,
    values: {
      service: 'aibrowse-model',
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'zh-CN',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'none',
      pcFloatBall: { enable: true },
    },
  };
  const native = vi.fn(async (_id: string, code: string): Promise<unknown> =>
    code === DOCUMENT_BOOTSTRAP_SCRIPT
      ? 'a'.repeat(32)
      : code.startsWith('INSTALL')
        ? true
        : {
            ok: true,
            data:
              code.includes('prepareRefresh') || code.includes('getPageStatus')
                ? 'Original'
                : undefined,
          },
  );
  const docs = Array.from({ length: count }, (_, index) => {
    const id = `user-${index}`;
    const state = {
      generation: 1,
      closed: false,
      task: false,
      observations: new Set<AbortController>(),
    };
    const contents = {
      id: index + 100,
      getURL: () => `https://review.test/${id}`,
      executeJavaScriptInIsolatedWorld: (_world: number, scripts: { code: string }[]) =>
        native(id, scripts[0].code),
    } as unknown as WebContents;
    const frame = {
      send: (channel: string, value: { type: string; leaseId: string; nonce: string }) => {
        if (channel === channels.authorize && value.type === 'grant')
          queueMicrotask(() =>
            handlers.get(channels.ready)?.(
              { sender: contents, senderFrame: frame },
              { leaseId: value.leaseId, nonce: value.nonce },
            ),
          );
      },
    } as unknown as WebFrameMain;
    const identity = (): UserDocumentIdentity => ({
      tabId: id,
      webContentsId: contents.id,
      generation: state.generation,
      navigationSerial: state.generation,
      loadSerial: state.generation,
    });
    const retire = () => {
      for (const abort of [...state.observations]) abort.abort();
    };
    return {
      id,
      state,
      contents,
      frame,
      identity,
      navigate: () => {
        state.generation++;
        retire();
      },
      close: () => {
        state.closed = true;
        retire();
      },
    };
  });
  let active = docs[0].id;
  const observe = vi.fn((id: string): UserDocumentBinding | null => {
    const doc = docs.find((entry) => entry.id === id);
    if (!doc || doc.state.closed || doc.state.task) return null;
    const identity = doc.identity();
    const abort = new AbortController();
    doc.state.observations.add(abort);
    let released = false;
    return {
      identity,
      webContents: doc.contents,
      mainFrame: doc.frame,
      signal: abort.signal,
      isCurrent: () =>
        !abort.signal.aborted &&
        !doc.state.closed &&
        !doc.state.task &&
        doc.state.generation === identity.generation,
      release: () => {
        if (released) return;
        released = true;
        doc.state.observations.delete(abort);
        abort.abort();
      },
    };
  });
  const controller = {
    observeUserDocument: observe,
    getActiveTab: vi.fn(async () => ({ id: active })),
    registerTranslationProjection: vi.fn(() => () => undefined),
  };
  const leases = new DocumentLeases(controller);
  const bootstrap = new DocumentBootstrap(controller, leases);
  const text = new TranslationTextRuntime(leases, capacity);
  const bridge = new TranslationContentBridge(
    {
      handle: (channel, handler) => {
        handlers.set(channel, handler);
      },
      removeHandler: (channel) => {
        handlers.delete(channel);
      },
    },
    controller,
    bootstrap,
    leases,
    text,
  );
  const resolveAdapter = vi.fn(
    async (
      _service: 'google' | 'bing' | 'aibrowse-model',
    ): Promise<TextTranslationAdapter | null> => {
      void _service;
      return null;
    },
  );
  const client = new TranslationClientCoordinator({
    controller,
    bridge,
    assets: {} as ClientAssets,
    inputLanguages: ['en', 'ja', 'zh-CN'],
    readSettings: () => settings,
    resolveAdapter,
    isOpen: () => true,
    buildScript: (_assets, snapshot) => ({
      script: `INSTALL ${snapshot.revision}`,
      patches: [],
      sha256: 'independent-synthetic',
    }),
  });
  const windows: TranslationUiOpenOptions[] = [];
  const ui = {
    open: vi.fn(async (options: TranslationUiOpenOptions) => {
      windows.push(options);
    }),
    openPanel: vi.fn(async () => {}),
    dispose: () => {
      for (const window of windows.splice(0)) window.binding.release();
    },
    drain: async () => undefined,
  };
  const runtime = { client, bridge, bootstrap, text, leases, ui };
  const feature = new LocalTranslationFeature({
    owner: { isDestroyed: () => false } as BrowserWindow,
    controller: controller as unknown as ConstructorParameters<
      typeof LocalTranslationFeature
    >[0]['controller'],
    dataRoot: 'D:\\fixture',
    uiPreload: 'unused.cjs',
    isOpen: () => true,
    resolveAdapter: async () => null,
  });
  Reflect.set(feature, 'runtime', runtime);
  let nextRequest = 0;
  const translate = (index = 0) => {
    const doc = docs[index];
    const auth = bridge.getAuthorization(doc.id);
    if (!auth) throw Error('测试未建立文档租约');
    return text.translate(
      { sender: doc.contents, senderFrame: doc.frame },
      { ...auth, ...batch, requestId: `r${++nextRequest}` },
    );
  };
  return {
    feature,
    client,
    bridge,
    text,
    resolveAdapter,
    native,
    docs,
    windows,
    ui,
    settings,
    controller,
    translate,
    activate: (index: number) => {
      active = docs[index].id;
    },
    changed: () => Reflect.apply(Reflect.get(feature, 'settingsChanged'), feature, [runtime]),
    close: () => feature.drainBeforeClose(),
  };
}
afterEach(() => vi.clearAllMocks());

describe('工具栏准备入口独立组合反例', () => {
  it('无Key打开只安装原文客户端，不请求Provider，也不阻塞UI；显式翻译才失败且不fallback', async () => {
    const f = fixture();
    const installation = deferred<unknown>();
    f.native.mockImplementation(async (_id, code) =>
      code === DOCUMENT_BOOTSTRAP_SCRIPT
        ? 'a'.repeat(32)
        : code.startsWith('INSTALL')
          ? installation.promise
          : { ok: true },
    );
    expect(await f.feature.open()).toBe(true);
    expect(f.ui.open).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(f.native.mock.calls.some(([, code]) => code.startsWith('INSTALL'))).toBe(true),
    );
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    expect(f.native.mock.calls.some(([, code]) => code.includes('"translatePage"'))).toBe(false);
    installation.resolve(true);
    await flush();
    expect(await f.translate()).toEqual({ ok: false, code: 'service-error' });
    expect(f.resolveAdapter.mock.calls).toEqual([['aibrowse-model']]);
    await f.close();
  });
  it('prepare安装失败保留明确意图，保存后恢复同文档且不查询后来活动Tab', async () => {
    const f = fixture();
    let installs = 0;
    f.native.mockImplementation(async (_id, code) =>
      code === DOCUMENT_BOOTSTRAP_SCRIPT
        ? 'a'.repeat(32)
        : code.startsWith('INSTALL')
          ? ++installs > 1
          : { ok: true },
    );
    await f.feature.open('options');
    await flush();
    expect(f.bridge.getAuthorization(f.docs[0].id)).toBeNull();
    f.activate(1);
    f.settings.revision++;
    f.changed();
    await flush();
    expect(installs).toBe(2);
    expect(f.bridge.getAuthorization(f.docs[0].id)).not.toBeNull();
    expect(f.bridge.getAuthorization(f.docs[1].id)).toBeNull();
    expect(f.controller.getActiveTab).toHaveBeenCalledOnce();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    await f.close();
  });
  it('refresh还原失败后prepare与再次设置不得绕过封闭，导航清除旧意图也不自动准备新文档', async () => {
    const f = fixture();
    await f.feature.open();
    await flush();
    const old = f.docs[0].identity();
    f.native.mockImplementation(async (_id, code) =>
      code.includes('prepareRefresh')
        ? { ok: false }
        : code === DOCUMENT_BOOTSTRAP_SCRIPT
          ? 'a'.repeat(32)
          : code.startsWith('INSTALL')
            ? true
            : { ok: true },
    );
    f.settings.revision++;
    f.changed();
    await flush();
    await expect(f.client.prepare(old)).rejects.toThrow();
    f.changed();
    await flush();
    expect(f.native.mock.calls.filter(([, code]) => code.startsWith('INSTALL'))).toHaveLength(1);
    f.docs[0].navigate();
    f.changed();
    await flush();
    expect(f.native.mock.calls.filter(([, code]) => code.startsWith('INSTALL'))).toHaveLength(1);
    expect(await f.feature.open('options', old)).toBe(false);
    expect(await f.feature.open()).toBe(true);
    await flush();
    expect(f.native.mock.calls.filter(([, code]) => code.startsWith('INSTALL'))).toHaveLength(2);
    await f.close();
  });
  it('任务页与旧UI身份不能激活；旧UI回调不能跟随新活动Tab', async () => {
    const f = fixture();
    f.docs[1].state.task = true;
    expect(await f.feature.open('popup', f.docs[1].identity())).toBe(false);
    await f.feature.open();
    await flush();
    const callback = f.windows[0].onOpenOptions!;
    const old = f.docs[0].identity();
    f.docs[0].navigate();
    f.activate(1);
    await expect(callback(old)).rejects.toThrow();
    await expect(f.client.prepare(old)).rejects.toThrow();
    expect(f.native.mock.calls.filter(([, code]) => code.startsWith('INSTALL'))).toHaveLength(1);
    expect(f.controller.getActiveTab).toHaveBeenCalledOnce();
    await f.close();
  });
  it('64份成功准备意图有界，关闭释放名额，65号UI仍可打开且需新显式意图才装载', async () => {
    const f = fixture(65);
    for (let i = 0; i < 65; i++) {
      expect(await f.feature.open('popup', f.docs[i].identity())).toBe(true);
      await flush();
    }
    expect(f.native.mock.calls.filter(([, code]) => code.startsWith('INSTALL'))).toHaveLength(64);
    expect(f.bridge.getAuthorization(f.docs[64].id)).toBeNull();
    f.docs[0].close();
    await flush();
    expect(await f.feature.open('popup', f.docs[64].identity())).toBe(true);
    await flush();
    expect(f.native.mock.calls.filter(([, code]) => code.startsWith('INSTALL'))).toHaveLength(65);
    expect(f.bridge.getAuthorization(f.docs[64].id)).not.toBeNull();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    await f.close();
  });
  it('每次页面请求重新解析唯一服务，null不缓存；后续合法adapter可恢复', async () => {
    const f = fixture();
    const one = { translate: vi.fn(async (value: TranslationBatch) => value.paragraphs) };
    const two = { translate: vi.fn(async (value: TranslationBatch) => value.paragraphs) };
    f.resolveAdapter
      .mockResolvedValueOnce(one)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(two);
    await f.feature.open();
    await flush();
    expect((await f.translate()).ok).toBe(true);
    expect(await f.translate()).toEqual({ ok: false, code: 'service-error' });
    expect((await f.translate()).ok).toBe(true);
    expect(f.resolveAdapter.mock.calls).toEqual([
      ['aibrowse-model'],
      ['aibrowse-model'],
      ['aibrowse-model'],
    ]);
    expect(one.translate).toHaveBeenCalledOnce();
    expect(two.translate).toHaveBeenCalledOnce();
    await f.close();
  });
  it('resolver等待跨设置刷新仍占物理槽，晚settle不调用旧adapter，新请求再解析新服务', async () => {
    const f = fixture(2, new RequestCapacity(1));
    await f.feature.open();
    await flush();
    const pending = deferred<TextTranslationAdapter | null>();
    const old = { translate: vi.fn(async (value: TranslationBatch) => value.paragraphs) };
    f.resolveAdapter.mockReturnValueOnce(pending.promise);
    const result = f.translate();
    await vi.waitFor(() => expect(f.resolveAdapter).toHaveBeenCalledOnce());
    f.settings.revision++;
    f.settings.values.service = 'google';
    f.changed();
    await flush();
    expect(await result).toEqual({ ok: false, code: 'cancelled' });
    expect(await f.translate()).toEqual({ ok: false, code: 'budget' });
    pending.resolve(old);
    await flush();
    expect(old.translate).not.toHaveBeenCalled();
    f.resolveAdapter.mockResolvedValueOnce(old);
    expect((await f.translate()).ok).toBe(true);
    expect(f.resolveAdapter.mock.calls).toEqual([['aibrowse-model'], ['google']]);
    await f.close();
  });
  it('shutdown释放所有准备观察，晚安装成功不重建runtime也不记录敌手正文', async () => {
    const f = fixture();
    const pending = deferred<unknown>();
    f.native.mockImplementation(async (_id, code) =>
      code === DOCUMENT_BOOTSTRAP_SCRIPT
        ? 'a'.repeat(32)
        : code.startsWith('INSTALL')
          ? pending.promise
          : { ok: true },
    );
    await f.feature.open();
    await vi.waitFor(() =>
      expect(f.native.mock.calls.some(([, code]) => code.startsWith('INSTALL'))).toBe(true),
    );
    const shutdown = f.close();
    pending.resolve(true);
    await shutdown;
    await flush();
    expect(f.docs[0].state.observations.size).toBe(0);
    expect(await f.feature.open()).toBe(false);
    expect(JSON.stringify(vi.mocked(logWarn).mock.calls)).not.toContain('synthetic');
  });
  it('resolver等待中导航撤销旧租约，迟到adapter不开始翻译也不准备新文档', async () => {
    const f = fixture();
    await f.feature.open();
    await flush();
    const pending = deferred<TextTranslationAdapter | null>();
    const adapter = { translate: vi.fn(async (value: TranslationBatch) => value.paragraphs) };
    f.resolveAdapter.mockReturnValueOnce(pending.promise);
    const result = f.translate();
    await vi.waitFor(() => expect(f.resolveAdapter).toHaveBeenCalledOnce());
    f.docs[0].navigate();
    expect(await result).toEqual({ ok: false, code: 'cancelled' });
    pending.resolve(adapter);
    await flush();
    expect(adapter.translate).not.toHaveBeenCalled();
    f.changed();
    await flush();
    expect(f.native.mock.calls.filter(([, code]) => code.startsWith('INSTALL'))).toHaveLength(1);
    await f.close();
  });
  it('真实adapter等待后的revision变化拒绝晚译文，不要求刷新回调先开始', async () => {
    const f = fixture();
    const output = deferred<unknown>();
    const translate = vi.fn(async () => output.promise);
    f.resolveAdapter.mockResolvedValue({ translate });
    await f.feature.open();
    await flush();
    const result = f.translate();
    await vi.waitFor(() => expect(translate).toHaveBeenCalledOnce());
    f.settings.revision++;
    output.resolve([{ id: 'p0', text: 'late result' }]);
    expect(await result).toEqual({ ok: false, code: 'service-error' });
    expect(f.resolveAdapter).toHaveBeenCalledExactlyOnceWith('aibrowse-model');
    await f.close();
  });
});

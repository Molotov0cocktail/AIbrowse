import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, WebContents, WebFrameMain } from 'electron';
import { LocalTranslationFeature } from './feature';
import type { UserDocumentBinding, UserDocumentIdentity } from './document-leases';
import type { TranslationUiOpenOptions } from './ui-host';
import { logWarn } from '../logger';

vi.mock('electron', () => ({
  ipcMain: {},
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
}));
vi.mock('../logger', () => ({ logWarn: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}
function fixture() {
  let generation = 1;
  const bindings: UserDocumentBinding[] = [];
  const aborts: AbortController[] = [];
  const identity = (): UserDocumentIdentity => ({
    tabId: 'user',
    webContentsId: 7,
    generation,
    navigationSerial: generation,
    loadSerial: generation,
  });
  const observeUserDocument = vi.fn((id: string): UserDocumentBinding | null => {
    if (id !== 'user') return null;
    const frozen = identity();
    const abort = new AbortController();
    aborts.push(abort);
    const binding: UserDocumentBinding = {
      identity: frozen,
      webContents: {} as WebContents,
      mainFrame: {} as WebFrameMain,
      signal: abort.signal,
      isCurrent: () => generation === frozen.generation && !abort.signal.aborted,
      release: vi.fn(() => abort.abort()),
    };
    bindings.push(binding);
    return binding;
  });
  const getActiveTab = vi.fn(async () => ({ id: 'user' }));
  const prepare = vi.fn(async (_identity: UserDocumentIdentity) => {
    void _identity;
  });
  const refreshSettings = vi.fn(async () => {});
  const runtime = {
    client: { prepare, refreshSettings, command: vi.fn(), dispose: vi.fn(async () => {}) },
    ui: {
      open: vi.fn(async (_options: TranslationUiOpenOptions) => {
        void _options;
      }),
      openPanel: vi.fn(async () => {}),
      dispose: vi.fn(),
      drain: vi.fn(async () => {}),
    },
    bridge: { disable: vi.fn(), dispose: vi.fn() },
    bootstrap: { dispose: vi.fn() },
    text: { dispose: vi.fn() },
    leases: { dispose: vi.fn() },
  };
  const feature = new LocalTranslationFeature({
    owner: { isDestroyed: () => false } as BrowserWindow,
    controller: { getActiveTab, observeUserDocument } as unknown as ConstructorParameters<
      typeof LocalTranslationFeature
    >[0]['controller'],
    dataRoot: 'D:\\fixture',
    uiPreload: 'fixture.cjs',
    isOpen: () => true,
    resolveAdapter: vi.fn(async () => null),
  });
  // Inject an already initialized runtime; these tests exercise native opening ownership without IO.
  Reflect.set(feature, 'runtime', runtime);
  return {
    feature,
    runtime,
    prepare,
    refreshSettings,
    identity,
    bindings,
    getActiveTab,
    changed: () => Reflect.apply(Reflect.get(feature, 'settingsChanged'), feature, [runtime]),
    navigate: () => {
      generation++;
      for (const abort of aborts) abort.abort();
    },
  };
}
afterEach(() => vi.clearAllMocks());

describe('工具栏明确打开时准备原客户端', () => {
  it('成功准备后仍保存原文档意图，后续设置可恢复不存在的content且导航撤销', async () => {
    const f = fixture();
    await f.feature.open();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const preparation = f.bindings[1];
    expect(preparation.release).not.toHaveBeenCalled();
    f.changed();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.prepare.mock.calls).toEqual([[f.identity()], [f.identity()]]);
    expect(f.getActiveTab).toHaveBeenCalledOnce();
    f.navigate();
    expect(preparation.release).toHaveBeenCalledOnce();
    f.changed();
    expect(f.prepare).toHaveBeenCalledTimes(2);
    await f.feature.drainBeforeClose();
  });
  it('popup/options/side-panel使用冻结用户文档准备，不调用页面翻译', async () => {
    for (const kind of ['popup', 'options', 'side-panel'] as const) {
      const f = fixture();
      expect(await f.feature.open(kind)).toBe(true);
      expect(f.prepare).toHaveBeenCalledExactlyOnceWith(f.identity());
      expect(f.runtime.client.command).not.toHaveBeenCalled();
      await f.feature.drainBeforeClose();
    }
  });
  it('准备未结束不阻塞设置UI，失败固定日志且保存仍可重试同一文档', async () => {
    const f = fixture();
    const pending = deferred<void>();
    f.prepare.mockReturnValueOnce(pending.promise);
    expect(await f.feature.open('options')).toBe(true);
    expect(f.runtime.ui.open).toHaveBeenCalledOnce();
    pending.reject(Error('PRIVATE_BODY'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(logWarn).toHaveBeenCalledWith('translation', expect.stringContaining('准备未完成'));
    expect(JSON.stringify(vi.mocked(logWarn).mock.calls)).not.toContain('PRIVATE_BODY');
    f.changed();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.prepare).toHaveBeenCalledTimes(2);
    expect(f.prepare.mock.calls.every(([value]) => value.generation === 1)).toBe(true);
    expect(f.getActiveTab).toHaveBeenCalledOnce();
    await f.feature.drainBeforeClose();
  });
  it('准备等待期间保存被合并，失败后重试最新配置而不并发准备', async () => {
    const f = fixture();
    const pending = deferred<void>();
    f.prepare.mockReturnValueOnce(pending.promise);
    await f.feature.open('options');
    f.changed();
    f.changed();
    f.changed();
    expect(f.prepare).toHaveBeenCalledOnce();
    pending.reject(Error('not ready'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.prepare).toHaveBeenCalledTimes(2);
    await f.feature.drainBeforeClose();
  });
  it('导航清除失败准备意图，旧UI不能借保存或openOptions激活新文档', async () => {
    const f = fixture();
    f.prepare.mockRejectedValue(Error('not ready'));
    await f.feature.open('options');
    await new Promise<void>((resolve) => setImmediate(resolve));
    const old = f.prepare.mock.calls[0][0];
    f.navigate();
    f.changed();
    expect(await f.feature.open('options', old)).toBe(false);
    expect(f.prepare).toHaveBeenCalledOnce();
    expect(f.getActiveTab).toHaveBeenCalledOnce();
    await f.feature.drainBeforeClose();
  });
  it('任务页/未知文档和不匹配身份不准备也不打开原UI', async () => {
    const f = fixture();
    expect(await f.feature.open('options', { ...f.identity(), tabId: 'task' })).toBe(false);
    expect(await f.feature.open('options', { ...f.identity(), generation: 2 })).toBe(false);
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.runtime.ui.open).not.toHaveBeenCalled();
    await f.feature.drainBeforeClose();
  });
  it('关闭宿主立即释放未完成准备观察，晚失败不重复释放或重试', async () => {
    const f = fixture();
    const pending = deferred<void>();
    f.prepare.mockReturnValue(pending.promise);
    await f.feature.open();
    const preparation = f.bindings[1];
    f.feature.beginShutdown();
    expect(preparation.release).toHaveBeenCalledOnce();
    pending.reject(Error('late'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(preparation.release).toHaveBeenCalledOnce();
    expect(f.prepare).toHaveBeenCalledOnce();
    await f.feature.drainBeforeClose();
  });
  it('刷新失败仅记录固定错误，不抛出已保存设置通知', async () => {
    const f = fixture();
    f.refreshSettings.mockRejectedValue(Error('PRIVATE_BODY'));
    expect(() => f.changed()).not.toThrow();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(logWarn).toHaveBeenCalledWith('translation', expect.stringContaining('设置已保存'));
    expect(JSON.stringify(vi.mocked(logWarn).mock.calls)).not.toContain('PRIVATE_BODY');
    await f.feature.drainBeforeClose();
  });
});

import { EventEmitter } from 'node:events';
import type { BaseWindow, Session, WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserControllerImpl } from './browser-controller';
import type { SessionManager } from './session-manager';
import { DocumentLeases } from '../translation/document-leases';
import { PageReader } from './page-reader';

const mock = vi.hoisted(() => ({ views: [] as Array<{ webContents: MockContents }> }));
class MockContents extends EventEmitter {
  id = mock.views.length + 1;
  mainFrame = { detached: false };
  destroyed = false;
  currentUrl = '';
  loading = false;
  navigationHistory = {
    canGoBack: () => true,
    canGoForward: () => true,
    goBack: vi.fn(),
    goForward: vi.fn(),
  };
  setWindowOpenHandler = vi.fn();
  focus = vi.fn();
  reload = vi.fn();
  stop = vi.fn();
  isDestroyed = (): boolean => this.destroyed;
  isCrashed = (): boolean => false;
  isLoadingMainFrame = (): boolean => this.loading;
  getURL = (): string => this.currentUrl;
  getTitle = (): string => '';
  loadURL = async (url: string): Promise<void> => {
    this.start();
    this.commit(url);
  };
  start(): void {
    this.loading = true;
    this.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  }
  commit(url = 'https://example.com/'): void {
    this.currentUrl = url;
    this.emit('did-navigate', {}, url);
    this.loading = false;
    this.emit('did-finish-load');
  }
  close = (): void => {
    this.destroyed = true;
    this.emit('destroyed');
  };
}
vi.mock('electron', () => ({
  WebContentsView: class {
    webContents = new MockContents();
    setVisible = vi.fn();
    setBounds = vi.fn();
    constructor() {
      mock.views.push(this);
    }
  },
}));
vi.mock('../logger', () => ({
  logDebug: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
}));
const controllers: BrowserControllerImpl[] = [];
function harness(): BrowserControllerImpl {
  const ownerWindow = Object.assign(new EventEmitter(), {
    contentView: Object.assign(new EventEmitter(), {
      addChildView: vi.fn(),
      removeChildView: vi.fn(),
    }),
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFullScreen: () => false,
    setFullScreen: vi.fn(),
  }) as unknown as BaseWindow;
  const controller = new BrowserControllerImpl({
    ownerWindow,
    sessionManager: { getSession: () => ({}) as Session } as SessionManager,
    getFallbackBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
  });
  controllers.push(controller);
  return controller;
}
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  mock.views.length = 0;
});

describe('翻译用户文档生命周期接点', () => {
  it('原文保护登记只绑定精确用户文档，导航撤销后不返回原采集路径', async () => {
    const protect = vi.fn();
    const register = vi
      .spyOn(PageReader.prototype, 'registerTranslationProjection')
      .mockReturnValue(protect);
    try {
      const c = harness();
      const user = await c.createTab('https://example.com/');
      const wc = mock.views[0]!.webContents;
      const task = await c.createTaskTab('https://example.com/');
      expect(
        c.registerTranslationProjection(task.id, { nonce: 'a'.repeat(32), isCurrent: () => true }),
      ).toBeNull();
      const release = c.registerTranslationProjection(user.id, {
        nonce: 'a'.repeat(32),
        isCurrent: () => true,
      });
      expect(register).toHaveBeenCalledOnce();
      const [contents, registration] = register.mock.calls[0]!;
      expect(contents).toBe(wc);
      expect(registration.documentId).toBe(c.getUserDocumentIdentity(user.id)?.generation);
      expect(registration.isCurrent()).toBe(true);
      wc.start();
      expect(protect).toHaveBeenCalledOnce();
      expect(registration.isCurrent()).toBe(false);
      release?.();
      expect(protect).toHaveBeenCalledOnce();
    } finally {
      register.mockRestore();
    }
  });
  it('同文档history完成允许新租约，跨文档失败后inpage不恢复', async () => {
    const c = harness();
    const user = await c.createTab('https://example.com/');
    const wc = mock.views[0]!.webContents;
    const old = c.observeUserDocument(user.id)!;
    const leases = new DocumentLeases(c);
    const nonce = 'h'.repeat(32);
    const oldChallenge = leases.prepare(user.id)!;
    const oldLease = leases.acquire(oldChallenge.id, nonce, old.webContents, old.mainFrame)!;
    await c.goBack(user.id);
    wc.emit('did-navigate-in-page', {}, 'https://example.com/#back', true);
    expect(old.signal.aborted).toBe(true);
    expect(c.getUserDocumentIdentity(user.id)).not.toBeNull();
    expect(leases.validate(oldLease.id, nonce, old.webContents, old.mainFrame)).toBeNull();
    expect(leases.acquire(oldChallenge.id, nonce, old.webContents, old.mainFrame)).toBeNull();
    const renewed = leases.acquire(
      leases.prepare(user.id)?.id ?? 'missing',
      nonce,
      old.webContents,
      old.mainFrame,
    )!;
    expect(renewed).not.toBeNull();
    await c.goForward(user.id);
    wc.start();
    wc.loading = false;
    wc.emit('did-fail-load', {}, -3, 'abort', 'https://example.com/', true);
    wc.emit('did-navigate-in-page', {}, 'https://example.com/#forged', true);
    expect(c.getUserDocumentIdentity(user.id)).toBeNull();
    expect(renewed.signal.aborted).toBe(true);
    leases.dispose();
  });
  it('旧观察者晚到cleanup不删除后继文档观察者', async () => {
    const c = harness();
    const user = await c.createTab('https://example.com/');
    const wc = mock.views[0]!.webContents;
    const old = c.observeUserDocument(user.id)!;
    wc.start();
    wc.commit();
    const successor = c.observeUserDocument(user.id)!;
    old.release();
    old.release();
    wc.start();
    expect(successor.signal.aborted).toBe(true);
  });
  it('同URL任务页不能准入；固定用户目标不跟随活动Tab', async () => {
    const c = harness();
    const user = await c.createTab('https://example.com/');
    const binding = c.observeUserDocument(user.id)!;
    const task = await c.createTaskTab('https://example.com/');
    expect(c.getUserDocumentIdentity(task.id)).toBeNull();
    expect(binding.identity.tabId).toBe(user.id);
    expect(binding.isCurrent()).toBe(true);
    expect(c.getUserDocumentIdentity((await c.createTab()).id)).toBeNull();
    expect(c.getUserDocumentIdentity((await c.createTab('about:blank')).id)).toBeNull();
  });
  it('导航开始即撤销；失败和晚到finish不能复活旧文档', async () => {
    const c = harness();
    const user = await c.createTab('https://example.com/');
    const wc = mock.views[0]!.webContents;
    const binding = c.observeUserDocument(user.id)!;
    wc.start();
    expect(binding.signal.aborted).toBe(true);
    expect(c.getUserDocumentIdentity(user.id)).toBeNull();
    wc.loading = false;
    wc.emit('did-fail-load', {}, -3, 'abort', 'https://example.com/', true);
    wc.emit('did-finish-load');
    expect(c.getUserDocumentIdentity(user.id)).toBeNull();
    wc.commit();
    expect(binding.isCurrent()).toBe(false);
    expect(c.getUserDocumentIdentity(user.id)?.generation).not.toBe(binding.identity.generation);
  });
  it('loadURL同步失败不恢复旧租约，frame更换也不能沿用绑定', async () => {
    const c = harness();
    const user = await c.createTab('https://example.com/');
    const wc = mock.views[0]!.webContents;
    const original = c.observeUserDocument(user.id)!;
    wc.mainFrame = { detached: false };
    expect(original.isCurrent()).toBe(false);
    const next = c.observeUserDocument(user.id)!;
    wc.loadURL = () => {
      throw new Error('受控同步加载失败');
    };
    expect(await c.navigate(user.id, 'https://example.com/new')).toBe(false);
    expect(next.signal.aborted).toBe(true);
    wc.emit('did-finish-load');
    expect(c.observeUserDocument(user.id)).toBeNull();
  });
  it.each(['reload', 'goBack', 'goForward'] as const)(
    '%s平台事件之前即撤销且不能重获旧身份',
    async (method) => {
      const c = harness();
      const user = await c.createTab('https://example.com/');
      const binding = c.observeUserDocument(user.id)!;
      await c[method](user.id);
      expect(binding.signal.aborted).toBe(true);
      expect(c.observeUserDocument(user.id)).toBeNull();
    },
  );
  it('crash/close/dispose/shutdown撤销并清理监听器', async () => {
    for (const action of ['crash', 'close', 'dispose', 'shutdown']) {
      const c = harness();
      const user = await c.createTab('https://example.com/');
      const wc = mock.views.at(-1)!.webContents;
      const binding = c.observeUserDocument(user.id)!;
      if (action === 'crash') {
        wc.emit('render-process-gone');
        wc.emit('did-finish-load');
      }
      if (action === 'close') await c.closeTab(user.id);
      if (action === 'dispose') c.dispose();
      if (action === 'shutdown') c.beginSnapshotShutdown();
      expect(binding.signal.aborted).toBe(true);
      expect(c.getUserDocumentIdentity(user.id)).toBeNull();
      c.dispose();
      expect(wc.listenerCount('did-start-navigation')).toBe(0);
    }
  });
  it('真实引用与身份重验；拒绝子frame并丢弃导航后异步返回', async () => {
    const c = harness();
    const user = await c.createTab('https://example.com/');
    const binding = c.observeUserDocument(user.id)!;
    const leases = new DocumentLeases(c);
    const nonce = 'n'.repeat(32);
    const lease = leases.acquire(
      leases.prepare(user.id)?.id ?? 'missing',
      nonce,
      binding.webContents,
      binding.mainFrame,
    )!;
    expect(leases.validate(lease.id, nonce, {} as WebContents, binding.mainFrame)).toBeNull();
    const wc = mock.views[0]!.webContents;
    wc.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(lease.signal.aborted).toBe(false);
    wc.start();
    wc.commit();
    expect(leases.validate(lease.id, nonce, binding.webContents, binding.mainFrame)).toBeNull();
    leases.dispose();
    binding.release();
  });
});

// BrowserController: 浏览器能力的统一入口 —— UI 与未来 AI Tool Layer 只能经它操作浏览器.
// Contract source: doc/detailed-design.md §2.1/§4/§5/§6（定稿，T1）.
// 分层方向（不可反向）：UI → BrowserController → TabManager / SessionManager → Electron APIs.
// 失败语义（§4）：参数/状态问题安全返回 false/null，不抛异常；仅未预期内部异常 reject。

import type { BaseWindow, Rectangle } from 'electron';
import type {
  ElementActionResult,
  PageSnapshot,
  ScrollActionResult,
  TabInfo,
  TabsState,
  CreateTabGroupPayload,
  UpdateTabGroupPayload,
  SetTabGroupPayload,
} from '../../shared/types/browser';
import type { ClickAllowedKind } from '../../shared/types/agent';
import type { ContentBounds } from '../../shared/types/ipc';
import { logInfo, logWarn } from '../logger';
import { redactTabIdForLog, redactUrlForLog } from '../../shared/url';
import { PageReader } from './page-reader';
import type { SessionManager } from './session-manager';
import { TabManager, type TabEntry, type TabManagerOptions } from './tab-manager';
import type { BrowserBookmarkInput } from '../../shared/types/browser-library';
import { selectNextActive } from './tab-state';
import { resolveViewVisibility } from './view-visibility';
import { TabGroups } from './tab-groups';
import { HtmlFullscreen } from './html-fullscreen';
import type { UserDocumentBinding, UserDocumentIdentity } from '../translation/document-leases';
import type { RegionCaptureTarget } from './translation-region-capture';

const ELEMENT_ID_PATTERN = /^el-\d{1,10}$/;
const ALLOWED_KINDS: ReadonlySet<string> = new Set(['nav', 'expand', 'toggle', 'submit']);
const MAX_SNAPSHOT_ATTEMPTS = 2;

export interface BrowserController {
  createTab(url?: string): Promise<TabInfo>;
  closeTab(tabId: string): Promise<boolean>;
  activateTab(tabId: string): Promise<boolean>;
  navigate(tabId: string, url: string): Promise<boolean>;
  goBack(tabId: string): Promise<boolean>;
  goForward(tabId: string): Promise<boolean>;
  reload(tabId: string): Promise<boolean>;
  getTabs(): Promise<TabInfo[]>;
  getActiveTab(): Promise<TabInfo | null>;
  getPageSnapshot(tabId: string, signal?: AbortSignal): Promise<PageSnapshot | null>;
  // —— A3 交互能力（AI Tool 层专用；UI 不接线）——
  // expectedDocumentId 为执行器内部参数：来自权限决策派生绑定的快照世代（meta.documentId），
  // 模型/网页不可见不可写。执行前主进程侧校验「当前世代 === expectedDocumentId」——
  // 导航/刷新后旧引用 → stale-element，不注入脚本、不产生任何 DOM 动作（elementId
  // 生命周期根因修复：旧 id 不得因新文档重新分配相同 el-N 而命中新元素）。
  clickElement(
    tabId: string,
    elementId: string,
    allowedKind: ClickAllowedKind,
    expectedDocumentId: number,
  ): Promise<ElementActionResult>;
  fillElement(
    tabId: string,
    elementId: string,
    text: string,
    expectedDocumentId: number,
  ): Promise<ElementActionResult>;
  scrollTab(tabId: string, dy: number): Promise<ScrollActionResult>;
  // 参数/状态问题安全返回（ok:false + 中文原因 + 结构化错误码），不抛异常（既有失败语义）
  dispose(): void; // 窗口关闭前全量清理（销毁全部 view 与监听器，不触发「最后 Tab 自动新建」）
}

export interface BrowserControllerOptions {
  qualifiedScriptPreload?: string;
  onUserTabCreated?: TabManagerOptions['onUserTabCreated'];
  onNavigationCommitted?: TabManagerOptions['onNavigationCommitted'];
  onVisitTitleChanged?: TabManagerOptions['onVisitTitleChanged'];
  ownerWindow: BaseWindow; // contentView 挂载点 + 兜底 bounds 来源
  sessionManager: SessionManager; // 持久 Session（§7，多 Profile 预留）
  getFallbackBounds: () => Rectangle; // chrome 高度上报前按窗口内容区兜底（§6）
  onTabsStateChanged?: (state: TabsState) => void; // tabs:updated 全量推送出口
}

// 接口与实现分名：契约接口名保留为 BrowserController（§2.1 定稿），
// 避免类/接口同名声明合并（@typescript-eslint/no-unsafe-declaration-merging）
export class BrowserControllerImpl implements BrowserController {
  private readonly tabManager: TabManager;
  private readonly tabGroups = new TabGroups(() => this.userTabIds());
  private readonly pageReader: PageReader;
  private readonly htmlFullscreen: HtmlFullscreen;
  private activeTabId: string | null = null;
  private lastContentBounds: Rectangle | null = null;
  private disposed = false;
  private readonly documentObservers = new Map<string, Set<AbortController>>();
  private readonly blockedDocuments = new WeakSet<TabEntry>();
  private readonly pendingDocumentHistory = new WeakMap<TabEntry, UserDocumentIdentity>();
  private snapshotShutdown = false;
  private snapshotStopOperation: Promise<void> | null = null;
  private readonly snapshotOperations = new Map<AbortController, Promise<PageSnapshot | null>>();
  // C8 决议 #158：contentVisible——仅供受信 UI 使用（ui:browser-content-visible
  // 通道；不进 AI BrowserController/Tool 能力接口——本接口文件零新增方法）。
  // false = 结果画布模式：全部 Tab view 不可见（不关闭/不导航/不改 Tab 集合）；
  // 隐藏期间 create/activate/焦点恢复不得重新显示或 focus；true 时仅显示
  // active Tab 并应用最后一次合法 bounds。
  private contentVisible = true;

  constructor(private readonly options: BrowserControllerOptions) {
    this.htmlFullscreen = new HtmlFullscreen(
      options.ownerWindow,
      (entry) =>
        !this.disposed &&
        !this.snapshotShutdown &&
        this.contentVisible &&
        this.activeTabId === entry.info.id,
      () => {
        if (!this.disposed) this.applyActiveVisual();
      },
    );
    this.tabManager = new TabManager({
      onTabRegistered: (entry) => {
        const fullscreen = this.htmlFullscreen.register(entry);
        const documents = this.registerUserDocumentLifecycle(entry);
        return () => {
          documents();
          fullscreen();
        };
      },
      onTabClosing: (entry) => {
        this.invalidateUserDocument(entry);
        this.htmlFullscreen.revoke(entry.info.id);
      },
      qualifiedScriptPreload: options.qualifiedScriptPreload,
      ownerWindow: options.ownerWindow,
      session: options.sessionManager.getSession(),
      onUserTabCreated: options.onUserTabCreated,
      onChanged: () => this.pushState(),
      onNavigationCommitted: options.onNavigationCommitted,
      onVisitTitleChanged: options.onVisitTitleChanged,
      isUserTabInteractive: (tabId) =>
        !this.disposed &&
        !this.snapshotShutdown &&
        this.contentVisible &&
        this.activeTabId === tabId,
      onPopupTabCreated: (tabId, background) => {
        if (!background) {
          this.activeTabId = tabId;
          this.applyActiveVisual();
        }
        this.pushState();
      },
      onTabCloseRequested: (tabId) => {
        const replaceLastTab = this.tabManager.get(tabId)?.taskOwned !== true;
        void this.closeTabInternal(tabId, replaceLastTab);
      },
    });
    this.pageReader = new PageReader();
  }

  async createTab(url?: string): Promise<TabInfo> {
    return this.createTabInternal(url);
  }

  /** Main-only task creation; task pages never receive user popup routing. */
  async createTaskTab(url: string): Promise<TabInfo> {
    return this.createTabInternal(url, { taskOwned: true });
  }

  private async createTabInternal(
    url?: string,
    options: { taskOwned?: boolean; background?: boolean } = {},
  ): Promise<TabInfo> {
    this.assertAlive();
    const deferInitialBlankLoad = url === undefined || url === '';
    let target = url ?? 'about:blank';
    if (url === '') {
      // §2.1：URL 无效不失败，创建空白 Tab + warn（规范化通常已在 IPC handler 完成）
      logWarn('browser', 'createTab 收到空 URL，创建空白标签页');
      target = 'about:blank';
    }
    this.tabManager.clearPopupGestures();
    const entry = this.tabManager.createTab(target, {
      deferInitialBlankLoad,
      allowUserPopupRouting: options.taskOwned !== true,
      taskOwned: options.taskOwned === true,
    });
    if (options.background !== true) {
      this.activeTabId = entry.info.id;
      this.applyActiveVisual();
    }
    // Materialize an implicit blank view on its first DOM operation. Explicit
    // URLs, including about:blank, keep their existing real-load behavior.
    if (!deferInitialBlankLoad) void this.startLoad(entry, target, 'navigation');
    logInfo(
      'browser',
      `已创建标签页（tabId=${redactTabIdForLog(entry.info.id)}，url=${redactUrlForLog(target)}）`,
    );
    this.pushState();
    return this.toTabInfo(entry, this.activeTabId === entry.info.id);
  }

  /** Main-only ownership observation; not part of the BrowserController tool interface. */
  getActiveUserPage(): BrowserBookmarkInput | null {
    if (this.disposed || this.activeTabId === null) return null;
    const entry = this.tabManager.get(this.activeTabId);
    return entry === undefined ||
      entry.taskOwned ||
      entry.committedUrl === null ||
      entry.info.state === 'error' ||
      entry.webContents.isDestroyed()
      ? null
      : { url: entry.committedUrl, title: entry.info.title };
  }

  /** Main-only ownership observation; not part of the BrowserController tool interface. */
  getActiveUserWebContentsId(): number | null {
    if (this.disposed || this.activeTabId === null) return null;
    const entry = this.tabManager.get(this.activeTabId);
    return !entry || entry.taskOwned || entry.webContents.isDestroyed()
      ? null
      : entry.webContents.id;
  }

  /** Main-only ownership observation; not part of the BrowserController tool interface. */
  getOwnedWebContentsId(tabId: string): number | null {
    const entry = this.tabManager.get(tabId);
    return entry === undefined || entry.webContents.isDestroyed() ? null : entry.webContents.id;
  }

  /** Main-only fixed document identity; deliberately absent from the AI interface. */
  getUserDocumentIdentity(tabId: string): UserDocumentIdentity | null {
    const entry = this.tabManager.get(tabId);
    if (
      this.disposed ||
      this.snapshotShutdown ||
      !entry ||
      entry.taskOwned ||
      this.blockedDocuments.has(entry) ||
      entry.webContents.isDestroyed() ||
      entry.webContents.isCrashed() ||
      entry.webContents.isLoadingMainFrame() ||
      entry.info.state === 'error' ||
      entry.committedUrl === null ||
      !/^https?:\/\//i.test(entry.committedUrl) ||
      entry.generation <= 0 ||
      entry.navigationSerial !== entry.committedNavigationSerial
    )
      return null;
    return Object.freeze({
      tabId,
      webContentsId: entry.webContents.id,
      generation: entry.generation,
      navigationSerial: entry.navigationSerial,
      loadSerial: entry.loadSerial,
    });
  }

  /** Register original-text protection before any translated DOM can be inserted. */
  registerTranslationProjection(
    tabId: string,
    options: { readonly nonce: string; isCurrent(): boolean },
  ): (() => void) | null {
    if (!/^[a-f0-9]{32}$/.test(options.nonce)) return null;
    const binding = this.observeUserDocument(tabId);
    if (!binding) return null;
    const protect = this.pageReader.registerTranslationProjection(binding.webContents, {
      documentId: binding.identity.generation,
      nonce: options.nonce,
      isCurrent: () => binding.isCurrent() && options.isCurrent(),
    });
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      binding.signal.removeEventListener('abort', release);
      protect();
      binding.release();
    };
    binding.signal.addEventListener('abort', release, { once: true });
    if (binding.signal.aborted) release();
    return release;
  }

  /** Exact active user tab only; this narrow port is absent from the AI interface. */
  observeActiveUserDocument(tabId: string): UserDocumentBinding | null {
    return this.activeTabId === tabId ? this.observeUserDocument(tabId) : null;
  }

  getRegionCaptureTarget(tabId: string): RegionCaptureTarget | null {
    const entry = this.tabManager.get(tabId);
    if (!entry) return null;
    const window = this.options.ownerWindow;
    const isVisible = () =>
      !window.isDestroyed() &&
      window.isVisible() &&
      !window.isMinimized() &&
      this.contentVisible &&
      this.activeTabId === tabId &&
      this.tabManager.get(tabId) === entry &&
      entry.view.getVisible();
    if (!isVisible()) return null;
    const document = this.observeActiveUserDocument(tabId);
    return document ? { document, size: entry.view.getBounds(), isVisible } : null;
  }

  /** Native references remain in main; consumers must recheck before every async effect. */
  observeUserDocument(tabId: string): UserDocumentBinding | null {
    const identity = this.getUserDocumentIdentity(tabId);
    const entry = this.tabManager.get(tabId);
    if (!identity || !entry) return null;
    const webContents = entry.webContents;
    const mainFrame = webContents.mainFrame;
    if (!mainFrame || mainFrame.detached) return null;
    const controller = new AbortController();
    const observers = this.documentObservers.get(tabId) ?? new Set<AbortController>();
    observers.add(controller);
    this.documentObservers.set(tabId, observers);
    const release = (): void => {
      observers.delete(controller);
      if (observers.size === 0 && this.documentObservers.get(tabId) === observers) {
        this.documentObservers.delete(tabId);
      }
      controller.abort();
    };
    return {
      identity,
      webContents,
      mainFrame,
      signal: controller.signal,
      release,
      isCurrent: () => {
        const current = this.getUserDocumentIdentity(tabId);
        const valid =
          !controller.signal.aborted &&
          current !== null &&
          this.tabManager.get(tabId) === entry &&
          webContents.mainFrame === mainFrame &&
          !mainFrame.detached &&
          current.generation === identity.generation &&
          current.navigationSerial === identity.navigationSerial &&
          current.loadSerial === identity.loadSerial &&
          current.webContentsId === identity.webContentsId;
        if (!valid) release();
        return valid;
      },
    };
  }

  private invalidateUserDocument(entry: TabEntry): void {
    this.pendingDocumentHistory.delete(entry);
    this.blockedDocuments.add(entry);
    const observers = this.documentObservers.get(entry.info.id);
    this.documentObservers.delete(entry.info.id);
    for (const observer of observers ?? []) observer.abort();
  }

  private registerUserDocumentLifecycle(entry: TabEntry): () => void {
    const wc = entry.webContents;
    const invalidate = (): void => this.invalidateUserDocument(entry);
    const start = (
      details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ): void => {
      if (details.isMainFrame && !details.isSameDocument) invalidate();
    };
    const commit = (): void => {
      invalidate();
      if (entry.info.failure !== 'renderer-gone') this.blockedDocuments.delete(entry);
    };
    const inPage = (_event: Electron.Event, _url: string, isMainFrame: boolean): void => {
      if (!isMainFrame) return;
      const pending = this.pendingDocumentHistory.get(entry);
      this.pendingDocumentHistory.delete(entry);
      if (
        pending &&
        entry.generation === pending.generation &&
        entry.navigationSerial === pending.navigationSerial &&
        entry.loadSerial === pending.loadSerial &&
        entry.committedNavigationSerial === entry.navigationSerial &&
        entry.info.state !== 'error'
      ) {
        this.blockedDocuments.delete(entry);
      }
    };
    wc.on('did-start-navigation', start);
    wc.on('did-navigate', commit);
    wc.on('did-navigate-in-page', inPage);
    wc.on('render-process-gone', invalidate);
    wc.on('destroyed', invalidate);
    return () => {
      invalidate();
      wc.removeListener('did-start-navigation', start);
      wc.removeListener('did-navigate', commit);
      wc.removeListener('did-navigate-in-page', inPage);
      wc.removeListener('render-process-gone', invalidate);
      wc.removeListener('destroyed', invalidate);
    };
  }

  async closeTab(tabId: string): Promise<boolean> {
    return this.closeTabInternal(tabId, true);
  }

  private async closeTabInternal(tabId: string, replaceLastTab: boolean): Promise<boolean> {
    if (this.disposed) return false;
    const entry = this.tabManager.get(tabId);
    if (entry === undefined) {
      logWarn('browser', `closeTab 未知 tabId=${redactTabIdForLog(tabId)}`);
      return false;
    }
    // §5：selectNextActive 基于关闭前的完整列表计算右邻/左邻（含被关闭的 Tab 本身）
    const tabsBeforeClose = this.tabManager.list().map((e) => e.info);
    const closedActive = this.activeTabId === tabId;
    this.tabManager.closeTab(tabId); // 移除条目 + removeChildView + close + 逐一移除监听器（§6）
    logInfo('browser', `已关闭标签页（tabId=${redactTabIdForLog(tabId)}）`);
    if (closedActive) {
      const nextId =
        entry.openedByTabId !== undefined && this.tabManager.get(entry.openedByTabId)
          ? entry.openedByTabId
          : selectNextActive(
              tabsBeforeClose.filter((tab) => tab.id === tabId || this.tabManager.get(tab.id)),
              this.activeTabId,
              tabId,
            );
      if (nextId !== null) {
        this.activeTabId = nextId;
        this.applyActiveVisual();
      } else {
        // 最后 Tab 策略（§5）：窗口常驻不退出，自动新建空白 Tab（dispose 路径不走本方法）
        this.activeTabId = null;
        if (replaceLastTab && !this.snapshotShutdown) {
          logInfo('browser', '已关闭最后一个标签页，自动新建空白标签页');
          void this.createTab();
          return true;
        }
      }
    }
    this.pushState();
    return true;
  }

  async activateTab(tabId: string): Promise<boolean> {
    if (this.disposed) return false;
    if (this.tabManager.get(tabId) === undefined) {
      logWarn('browser', `activateTab 未知 tabId=${redactTabIdForLog(tabId)}`);
      return false;
    }
    if (this.activeTabId === tabId) return true; // 幂等
    this.tabManager.clearPopupGestures();
    this.activeTabId = tabId;
    this.applyActiveVisual();
    this.pushState();
    return true;
  }

  async navigate(tabId: string, url: string): Promise<boolean> {
    if (this.disposed) return false;
    if (url === '') {
      logWarn('browser', `navigate 收到空 URL（tabId=${redactTabIdForLog(tabId)}）`);
      return false;
    }
    const entry = this.tabManager.get(tabId);
    if (entry === undefined) {
      logWarn('browser', `navigate 未知 tabId=${redactTabIdForLog(tabId)}`);
      return false;
    }
    // User navigation supersedes pending blank materialization. Stop it first;
    // the serial prevents late blank completion from overwriting the new load.
    return this.startLoad(entry, url, 'navigation');
  }

  async goBack(tabId: string): Promise<boolean> {
    const entry = this.guardNavigation('goBack', tabId);
    if (entry === null) return false;
    const history = entry.webContents.navigationHistory;
    if (!history.canGoBack()) {
      logWarn('browser', `goBack 无后退历史（tabId=${redactTabIdForLog(tabId)}）`);
      return false;
    }
    const document = this.getUserDocumentIdentity(tabId);
    this.invalidateUserDocument(entry);
    if (document) this.pendingDocumentHistory.set(entry, document);
    history.goBack();
    return true;
  }

  async goForward(tabId: string): Promise<boolean> {
    const entry = this.guardNavigation('goForward', tabId);
    if (entry === null) return false;
    const history = entry.webContents.navigationHistory;
    if (!history.canGoForward()) {
      logWarn('browser', `goForward 无前进历史（tabId=${redactTabIdForLog(tabId)}）`);
      return false;
    }
    const document = this.getUserDocumentIdentity(tabId);
    this.invalidateUserDocument(entry);
    if (document) this.pendingDocumentHistory.set(entry, document);
    history.goForward();
    return true;
  }

  async reload(tabId: string): Promise<boolean> {
    const entry = this.guardNavigation('reload', tabId);
    if (entry === null) return false;
    if (
      entry.deferredBlank ||
      (entry.latestLoad?.purpose === 'materialize' && entry.latestLoad.status === 'pending')
    ) {
      return this.materializeDeferredBlank(entry);
    }
    this.invalidateUserDocument(entry);
    entry.webContents.reload();
    return true;
  }

  async getTabs(): Promise<TabInfo[]> {
    return this.tabManager.list().map((e) => this.toTabInfo(e, e.info.id === this.activeTabId));
  }

  /** Trusted UI metadata only; excluded from the AI BrowserController interface. */
  getTabsState(): TabsState {
    return {
      tabs: this.tabManager
        .list()
        .map((entry) => this.toTabInfo(entry, entry.info.id === this.activeTabId)),
      activeTabId: this.activeTabId,
      groups: this.tabGroups.snapshot(),
      userTabIds: this.userTabIds(),
    };
  }

  createTabGroup(payload: CreateTabGroupPayload): boolean {
    if (this.disposed || !this.tabGroups.create(payload)) return false;
    this.pushState();
    return true;
  }

  updateTabGroup(payload: UpdateTabGroupPayload): boolean {
    if (this.disposed || !this.tabGroups.update(payload)) return false;
    this.pushState();
    return true;
  }

  setTabGroup(payload: SetTabGroupPayload): boolean {
    if (this.disposed || !this.tabGroups.set(payload)) return false;
    this.pushState();
    return true;
  }

  ungroupTabs(groupId: string): boolean {
    if (this.disposed || !this.tabGroups.ungroup(groupId)) return false;
    this.pushState();
    return true;
  }

  async getActiveTab(): Promise<TabInfo | null> {
    if (this.activeTabId === null) return null;
    const entry = this.tabManager.get(this.activeTabId);
    return entry === undefined ? null : this.toTabInfo(entry, true);
  }

  /** Main-only lifecycle controls; never exposed through the browser tool interface. */
  beginSnapshotShutdown(): void {
    this.snapshotShutdown = true;
    for (const entry of this.tabManager.list()) this.invalidateUserDocument(entry);
    this.htmlFullscreen.reconcile();
    this.pageReader.beginSnapshotShutdown();
  }

  getPendingSnapshotCount(): number {
    return this.snapshotOperations.size;
  }

  stopSnapshotsForShutdown(): Promise<void> {
    if (!this.snapshotShutdown) return Promise.reject(new Error('尚未进入退出阶段'));
    this.snapshotStopOperation ??= Promise.resolve().then(async () => {
      for (const controller of this.snapshotOperations.keys()) controller.abort();
      await this.pageReader.stopSnapshotsForShutdown();
      await Promise.allSettled([...this.snapshotOperations.values()]);
    });
    return this.snapshotStopOperation;
  }

  getPageSnapshot(tabId: string, signal?: AbortSignal): Promise<PageSnapshot | null> {
    if (this.snapshotShutdown || this.disposed || signal?.aborted) return Promise.resolve(null);
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const operation = this.collectPageSnapshot(tabId, combined).finally(() =>
      this.snapshotOperations.delete(controller),
    );
    this.snapshotOperations.set(controller, operation);
    return operation;
  }

  private async collectPageSnapshot(
    tabId: string,
    signal: AbortSignal,
  ): Promise<PageSnapshot | null> {
    if (signal?.aborted) return null;
    const entry = this.tabManager.get(tabId);
    if (entry === undefined) return null; // L3：tab 不存在
    if (!(await this.materializeDeferredBlank(entry, signal))) return null;
    if (this.snapshotShutdown || this.disposed || this.tabManager.get(tabId) !== entry) return null;
    const wc = entry.webContents;
    if (wc.isDestroyed()) return null; // L3：webContents 已销毁
    // Electron may defer executeJavaScript until a pending navigation has loaded.
    // Never re-stamp a cross-document result: discard it and collect afresh once.
    for (let attempt = 0; attempt < MAX_SNAPSHOT_ATTEMPTS; attempt += 1) {
      const generation = entry.generation;
      const navigationSerial = entry.navigationSerial;
      const loadSerial = entry.loadSerial;
      if (signal.aborted || this.snapshotShutdown) return null;
      const collected = await this.pageReader.snapshot(wc, generation, signal);
      if (collected.status === 'cancelled' || signal.aborted || this.snapshotShutdown) return null;
      if (this.disposed || this.tabManager.get(tabId) !== entry || wc.isDestroyed()) return null;
      if (
        entry.generation === generation &&
        entry.navigationSerial === navigationSerial &&
        entry.loadSerial === loadSerial
      ) {
        this.pageReader.acceptSnapshot(wc, collected);
        return collected.snapshot;
      }
    }
    logWarn('browser', `采集期间页面连续导航，已丢弃快照（tabId=${redactTabIdForLog(tabId)}）`);
    return null;
  }

  // A3：交互前置守卫（tab 存在/未销毁/参数形状）——安全返回 ok:false，不抛异常
  private guardInteraction(tabId: string, elementId: string): ElementActionResult | null {
    if (this.disposed) {
      return { ok: false, errorCode: 'execution-failed', reason: '浏览器已销毁，无法执行交互' };
    }
    if (!ELEMENT_ID_PATTERN.test(elementId)) {
      return { ok: false, errorCode: 'execution-failed', reason: 'elementId 参数不合法' };
    }
    const entry = this.tabManager.get(tabId);
    if (entry === undefined) {
      logWarn('browser', `交互请求未知 tabId=${redactTabIdForLog(tabId)}`);
      return { ok: false, errorCode: 'execution-failed', reason: '标签页不存在' };
    }
    const wc = entry.webContents;
    if (wc.isDestroyed()) {
      return { ok: false, errorCode: 'execution-failed', reason: '标签页已销毁' };
    }
    if (entry.generation === 0) {
      return {
        ok: false,
        errorCode: 'execution-failed',
        reason: '空白标签页尚未实际加载，请先读取页面',
      };
    }
    return null;
  }

  async clickElement(
    tabId: string,
    elementId: string,
    allowedKind: ClickAllowedKind,
    expectedDocumentId: number,
  ): Promise<ElementActionResult> {
    const guard = this.guardInteraction(tabId, elementId);
    if (guard !== null) return guard;
    if (!ALLOWED_KINDS.has(allowedKind) || !Number.isInteger(expectedDocumentId)) {
      // allowedKind/documentId 为执行器内部参数：非法值 = 内部装配错误，安全拒绝
      return { ok: false, errorCode: 'execution-failed', reason: '交互执行参数不合法' };
    }
    const entry = this.tabManager.get(tabId);
    if (entry === undefined) {
      return { ok: false, errorCode: 'execution-failed', reason: '标签页不存在' };
    }
    // elementId 生命周期核心防线（主进程侧可信状态校验）：语义绑定世代 ≠ 当前世代
    // → 旧引用（导航/刷新前快照的 id）绝不注入脚本——即使新文档已重新分配相同 el-N
    if (entry.generation !== expectedDocumentId) {
      logWarn(
        'browser',
        `click 拒绝陈旧 elementId（tabId=${redactTabIdForLog(tabId)}，elementId=${elementId}，` +
          `expectedDocumentId=${expectedDocumentId}，当前世代=${entry.generation}）`,
      );
      return {
        ok: false,
        errorCode: 'stale-element',
        reason: '元素所属的快照已过期（页面已导航或刷新），请重新读取页面',
      };
    }
    this.htmlFullscreen.revoke(tabId);
    const restorePopups = this.tabManager.suppressUserPopups(tabId);
    try {
      const norm = await this.pageReader.click(
        entry.webContents,
        elementId,
        allowedKind,
        expectedDocumentId,
      );
      return norm.ok
        ? { ok: true, tag: norm.tag, text: norm.text }
        : { ok: false, errorCode: norm.errorCode, reason: norm.reason };
    } finally {
      restorePopups();
    }
  }

  async fillElement(
    tabId: string,
    elementId: string,
    text: string,
    expectedDocumentId: number,
  ): Promise<ElementActionResult> {
    const guard = this.guardInteraction(tabId, elementId);
    if (guard !== null) return guard;
    if (typeof text !== 'string' || !Number.isInteger(expectedDocumentId)) {
      return { ok: false, errorCode: 'execution-failed', reason: '交互执行参数不合法' };
    }
    const entry = this.tabManager.get(tabId);
    if (entry === undefined) {
      return { ok: false, errorCode: 'execution-failed', reason: '标签页不存在' };
    }
    if (entry.generation !== expectedDocumentId) {
      logWarn(
        'browser',
        `fill 拒绝陈旧 elementId（tabId=${redactTabIdForLog(tabId)}，elementId=${elementId}，` +
          `expectedDocumentId=${expectedDocumentId}，当前世代=${entry.generation}）`,
      );
      return {
        ok: false,
        errorCode: 'stale-element',
        reason: '元素所属的快照已过期（页面已导航或刷新），请重新读取页面',
      };
    }
    this.htmlFullscreen.revoke(tabId);
    const restorePopups = this.tabManager.suppressUserPopups(tabId);
    try {
      const norm = await this.pageReader.fill(
        entry.webContents,
        elementId,
        text,
        expectedDocumentId,
      );
      return norm.ok
        ? { ok: true, tag: norm.tag, type: norm.type }
        : { ok: false, errorCode: norm.errorCode, reason: norm.reason };
    } finally {
      restorePopups();
    }
  }

  async scrollTab(tabId: string, dy: number): Promise<ScrollActionResult> {
    if (this.disposed) {
      return { ok: false, reason: '浏览器已销毁，无法执行交互' };
    }
    if (!Number.isInteger(dy) || dy < -50000 || dy > 50000) {
      return { ok: false, reason: '滚动参数不合法（整数且 |dy| ≤ 50000）' };
    }
    const entry = this.tabManager.get(tabId);
    if (entry === undefined) {
      logWarn('browser', `scrollTab 未知 tabId=${redactTabIdForLog(tabId)}`);
      return { ok: false, reason: '标签页不存在' };
    }
    if (!(await this.materializeDeferredBlank(entry))) {
      return { ok: false, reason: '空白标签页加载失败，无法滚动' };
    }
    if (this.disposed || this.tabManager.get(tabId) !== entry) {
      return { ok: false, reason: '标签页不存在' };
    }
    const wc = entry.webContents;
    if (wc.isDestroyed()) {
      return { ok: false, reason: '标签页已销毁' };
    }
    // scroll 无 elementId 绑定：作用于当前文档本身，不存在陈旧元素引用问题
    this.htmlFullscreen.revoke(tabId);
    const restorePopups = this.tabManager.suppressUserPopups(tabId);
    try {
      const norm = await this.pageReader.scroll(wc, dy);
      return norm.ok && norm.viewport !== undefined
        ? { ok: true, viewport: norm.viewport }
        : { ok: false, reason: norm.reason ?? '页面滚动失败' };
    } finally {
      restorePopups();
    }
  }

  dispose(): void {
    if (this.disposed) return; // 幂等（§2.1）：before-quit 与窗口 closed 可能重复调用
    this.disposed = true;
    for (const entry of this.tabManager.list()) this.invalidateUserDocument(entry);
    this.htmlFullscreen.dispose();
    const tabCount = this.tabManager.list().length;
    this.tabManager.dispose(); // 全量清理，不走最后 Tab 策略
    this.tabGroups.clear();
    this.activeTabId = null;
    this.lastContentBounds = null;
    logInfo('browser', `dispose 完成（已清理 ${tabCount} 个标签页）`);
  }

  // UI 上报内容区 bounds（§6 ui:content-bounds 通道；T3 渲染层 ResizeObserver 接入）
  setContentBounds(bounds: ContentBounds): void {
    if (
      !Number.isFinite(bounds.x) ||
      !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.x < 0 ||
      bounds.y < 0 ||
      bounds.width <= 0 ||
      bounds.height <= 0
    ) {
      logWarn('browser', `忽略非法内容区 bounds：${JSON.stringify(bounds)}`);
      return;
    }
    this.lastContentBounds = bounds;
    // C8 决议 #158(2)：隐藏期间（contentVisible=false）不应用 bounds 到任何
    // view（结果画布模式；恢复可见时 applyActiveVisual 应用最后一次合法 bounds）
    if (this.contentVisible && this.activeTabId !== null) {
      this.tabManager
        .get(this.activeTabId)
        ?.view.setBounds(this.htmlFullscreen.bounds(this.activeTabId) ?? bounds);
    }
  }

  // 活动 Tab 可见 + 应用最新 bounds + 聚焦；其余全部不可见（§6：不用 removeChildView）
  // C8 决议 #158(2)：可见性经 resolveViewVisibility 纯函数决策——contentVisible
  // =false 时全部 view 不可见（结果画布模式；不泄漏任何可见 view）；
  // =true 时仅显示 active Tab 并应用最后一次合法 bounds + focus（隐藏期间
  // create/activate/焦点恢复均走本方法 → 不重新显示、不 focus）
  private applyActiveVisual(): void {
    this.htmlFullscreen.reconcile();
    const visibility = resolveViewVisibility(
      this.tabManager.list().map((e) => e.info.id),
      this.activeTabId,
      this.contentVisible,
    );
    const bounds = this.lastContentBounds ?? this.options.getFallbackBounds();
    for (const entry of this.tabManager.list()) {
      const visible = visibility.get(entry.info.id) ?? false;
      entry.view.setVisible(visible);
      if (visible && entry.info.id === this.activeTabId) {
        entry.view.setBounds(this.htmlFullscreen.bounds(entry.info.id) ?? bounds);
        entry.webContents.focus();
      }
    }
  }

  // C8 决议 #158(2)：仅供受信 UI 使用（不进 BrowserController 接口——Tool 层
  // 无通道）；false 时全部 Tab view setVisible(false)（不关闭、不导航、不改
  // Tab 集合）；true 时仅重新显示当前 active Tab 并应用最后一次合法 bounds；
  // 用户 Tab URL/title/active 状态保持不变
  setContentVisible(visible: boolean): void {
    const next = visible === true;
    if (next === this.contentVisible) return;
    this.tabManager.clearPopupGestures();
    this.contentVisible = next;
    logInfo('browser', `内容可见性切换（contentVisible=${String(next)}）`);
    this.applyActiveVisual();
  }

  private guardNavigation(method: string, tabId: string): TabEntry | null {
    if (this.disposed) return null;
    const entry = this.tabManager.get(tabId);
    if (entry === undefined) logWarn('browser', `${method} 未知 tabId=${redactTabIdForLog(tabId)}`);
    return entry ?? null;
  }

  private startLoad(
    entry: TabEntry,
    target: string,
    purpose: 'materialize' | 'navigation',
  ): Promise<boolean> {
    const wc = entry.webContents;
    if (this.disposed || this.tabManager.get(entry.info.id) !== entry || wc.isDestroyed()) {
      return Promise.resolve(false);
    }

    const previous = entry.latestLoad;
    this.invalidateUserDocument(entry);
    const requiresFirstCommit = entry.generation === 0;
    const stopMaterialization =
      purpose === 'navigation' &&
      previous?.purpose === 'materialize' &&
      previous.status === 'pending';
    const serial = ++entry.loadSerial;
    entry.deferredBlank = false;
    previous?.cancel();
    if (stopMaterialization) wc.stop();

    let settleResult: ((ok: boolean) => void) | null = null;
    const promise = new Promise<boolean>((resolve) => {
      settleResult = resolve;
    });
    let latest: TabEntry['latestLoad'] = null;
    const settle = (ok: boolean, err?: unknown): void => {
      if (latest === null || latest.status !== 'pending') return;
      const isCurrent =
        !this.disposed &&
        this.tabManager.get(entry.info.id) === entry &&
        !wc.isDestroyed() &&
        entry.loadSerial === serial;
      const acceptedSuccess = ok && isCurrent && (!requiresFirstCommit || entry.generation > 0);
      // Electron rejects an old loadURL with -3 when reload/history/page navigation
      // supersedes it. Cancellation must not overwrite the successor's state.
      const aborted =
        typeof err === 'object' &&
        err !== null &&
        (('errno' in err && err.errno === -3) || ('code' in err && err.code === 'ERR_ABORTED'));
      latest.status = acceptedSuccess
        ? 'succeeded'
        : isCurrent && !aborted
          ? 'failed'
          : 'cancelled';
      if (latest.status === 'failed') {
        entry.info.state = 'error';
        if (entry.generation === 0) entry.deferredBlank = true;
        logWarn(
          'browser',
          `加载失败（tabId=${redactTabIdForLog(entry.info.id)}，url=${redactUrlForLog(target)}）`,
          err,
        );
        this.pushState();
      }
      settleResult?.(latest.status === 'succeeded');
      settleResult = null;
    };
    latest = {
      serial,
      purpose,
      status: 'pending',
      promise,
      cancel: () => settle(false),
    };
    entry.latestLoad = latest;

    try {
      void wc.loadURL(target).then(
        () => settle(true),
        (err: unknown) => settle(false, err),
      );
    } catch (err) {
      settle(false, err);
    }
    return promise;
  }

  private async materializeDeferredBlank(entry: TabEntry, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    let latest = entry.latestLoad;
    if (entry.deferredBlank) {
      const promise = this.startLoad(entry, 'about:blank', 'materialize');
      latest = entry.latestLoad;
      if (latest === null) return promise;
    } else if (latest?.purpose !== 'materialize' || latest.status !== 'pending') {
      return entry.generation > 0;
    }

    while (latest !== null) {
      // The Tab owns this shared load independently of a snapshot consumer.
      // Cancellation releases only this reader, never declares the load finished.
      const ok = signal
        ? await new Promise<boolean>((resolve) => {
            const cancel = (): void => {
              signal.removeEventListener('abort', cancel);
              resolve(false);
            };
            signal.addEventListener('abort', cancel, { once: true });
            if (signal.aborted) cancel();
            void latest!.promise.then(
              (value) => {
                signal.removeEventListener('abort', cancel);
                resolve(value);
              },
              () => {
                signal.removeEventListener('abort', cancel);
                resolve(false);
              },
            );
          })
        : await latest.promise;
      if (signal?.aborted) return false;
      if (this.disposed || this.tabManager.get(entry.info.id) !== entry) return false;
      if (entry.loadSerial === latest.serial) return ok;
      latest = entry.latestLoad;
    }
    return false;
  }

  private toTabInfo(entry: TabEntry, active: boolean): TabInfo {
    return { ...entry.info, active };
  }

  private pushState(): void {
    if (this.disposed) return;
    this.options.onTabsStateChanged?.(this.getTabsState());
  }

  private userTabIds(): string[] {
    return this.tabManager
      .list()
      .filter((entry) => !entry.taskOwned)
      .map((entry) => entry.info.id);
  }

  private assertAlive(): void {
    if (this.disposed) {
      // dispose 后创建标签页属未预期内部调用（IPC 层已通过 sender 校验拦截），契约豁免 reject
      throw new Error('BrowserController 已销毁，无法创建标签页');
    }
  }
}

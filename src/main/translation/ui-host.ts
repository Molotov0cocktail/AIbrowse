import {
  BrowserWindow,
  WebContentsView,
  protocol,
  session,
  dialog,
  type Session,
  type IpcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import type { TranslationClientSettingsStore } from './client-settings';
import type { UserDocumentBinding, UserDocumentIdentity } from './document-leases';
import { TRANSLATION_UI_ORIGIN, translationUiResourceName } from './ui-assets';
import { UiGlossarySession, type UiGlossaryStore } from './ui-glossary';
import { parseUiGlossaryFileRequest } from './ui-glossary-policy';
import { GlossaryFileService } from './glossary-files';
import { TranslationPanelDock } from './panel-dock';
import type { TranslationPanelState } from '../../shared/types/translation-panel';
import type { UiTextSession } from './ui-text-session';
import { logWarn } from '../logger';
import { isByokRoute, type UiByokHost } from './ui-byok';
import { LocalBackupService } from './local-backup-service';
import { isLocalBackupRoute } from './ui-local-backup';
import type { TranslationAtomicStateStore } from './atomic-state-store';
import type { TranslationClientSettings } from './client-settings';
export const TRANSLATION_UI_CHANNEL = 'translation-ui:request';
export type TranslationUiCommand =
  'getPageStatus' | 'translatePage' | 'restorePage' | 'switchTranslationMode';
export interface TranslationUiOpenOptions {
  show?: boolean;
  kind: 'popup' | 'options';
  binding: UserDocumentBinding;
  onCommand(
    identity: UserDocumentIdentity,
    method: TranslationUiCommand,
    data: Readonly<{ mode?: 'dual' | 'translation' }>,
  ): Promise<unknown>;
  onOpenOptions?(identity: UserDocumentIdentity): Promise<void>;
  onOpenSidePanel?(identity: UserDocumentIdentity): Promise<void>;
  onIsSidePanelOpen?(identity: UserDocumentIdentity): boolean;
}
export interface TranslationUiPanelOptions {
  owner: BrowserWindow;
  onState(state: TranslationPanelState): void;
  createTextSession(binding: UserDocumentBinding, isCurrent: () => boolean): UiTextSession;
  onSettingsChanged?(): void;
}
const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Reflect.ownKeys(value).length === keys.length &&
  keys.every((k) => Object.hasOwn(value, k));
/** Call before app.ready. The scheme serves only verified, immutable program assets. */
export function registerTranslationUiScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'aibrowse-translation-ui',
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ]);
}
export interface UiWindowRecord {
  webContents: BrowserWindow['webContents'];
  binding: UserDocumentBinding;
  kind: 'popup' | 'options' | 'side-panel';
  command: TranslationUiOpenOptions['onCommand'];
  openOptions?: TranslationUiOpenOptions['onOpenOptions'];
  openSidePanel?: TranslationUiOpenOptions['onOpenSidePanel'];
  isSidePanelOpen?: TranslationUiOpenOptions['onIsSidePanelOpen'];
  gestureUntil: number;
  text?: UiTextSession;
  textRevision?: number;
}
/** Exact native sender checks are separate from facade compatibility. */
export class TranslationUiAuthority {
  private readonly records = new Map<number, UiWindowRecord>();
  private readonly glossaries = new WeakMap<UiWindowRecord, UiGlossarySession>();
  private readonly epochs = new WeakMap<UiWindowRecord, number>();
  private readonly backupKeys = new WeakMap<UiWindowRecord, object>();
  constructor(
    private readonly store: Pick<TranslationClientSettingsStore, 'read' | 'save'>,
    private readonly now = () => performance.now(),
    private readonly glossaryStore?: UiGlossaryStore,
    private readonly glossaryFiles?: Pick<GlossaryFileService, 'run'>,
    private readonly onSettingsChanged?: () => void,
    private readonly localBackup?: Pick<
      LocalBackupService,
      'handle' | 'disposeContext' | 'dispose'
    >,
    private readonly byok?: UiByokHost & {
      openRecord(record: UiWindowRecord, current: () => boolean): boolean;
    },
  ) {}
  add(record: UiWindowRecord): void {
    if (this.records.has(record.webContents.id)) this.remove(record.webContents.id);
    this.records.set(record.webContents.id, record);
    this.epochs.set(record, 0);
    this.backupKeys.set(record, {});
    if (this.glossaryStore) this.glossaries.set(record, new UiGlossarySession(this.glossaryStore));
  }
  remove(id: number): void {
    const record = this.records.get(id);
    if (record) {
      const key = this.backupKeys.get(record);
      if (key) this.localBackup?.disposeContext(key);
      this.backupKeys.delete(record);
    }
    this.records.get(id)?.text?.dispose();
    this.records.delete(id);
  }
  isRegistered(record: UiWindowRecord): boolean {
    return this.records.get(record.webContents.id) === record;
  }
  backupOwner(key: object): WebContents | null {
    for (const record of this.records.values())
      if (this.backupKeys.get(record) === key) return record.webContents;
    return null;
  }
  settingsChanged(): void {
    for (const record of this.records.values()) record.text?.clear();
    try {
      this.onSettingsChanged?.();
    } catch {
      logWarn('translation', '翻译设置已保存，页面刷新任务未启动。');
    }
  }
  invalidate(id: number, preserveGesture = false): void {
    const record = this.records.get(id);
    if (!record) return;
    const key = this.backupKeys.get(record);
    if (key) this.localBackup?.disposeContext(key);
    this.backupKeys.set(record, {});
    this.epochs.set(record, (this.epochs.get(record) ?? 0) + 1);
    record.text?.clear();
    if (!preserveGesture) record.gestureUntil = -1;
  }
  clear(): void {
    this.localBackup?.dispose();
    for (const record of this.records.values()) record.text?.dispose();
    this.records.clear();
  }
  async handle(
    event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
    input: unknown,
  ): Promise<unknown> {
    const deny = () => {
      throw new Error('翻译界面操作未授权或不受支持');
    };
    const r = this.records.get(event.sender.id);
    if (
      !r ||
      r.webContents !== event.sender ||
      event.senderFrame !== r.webContents.mainFrame ||
      r.binding.signal.aborted ||
      !r.binding.isCurrent()
    )
      return deny();
    if (
      translationUiResourceName(event.senderFrame.url) !== `${r.kind}.html` ||
      !exact(input, ['method', 'data'])
    )
      return deny();
    if (input.method === 'byokState' || input.method === 'byokOpen') {
      if (
        r.kind !== 'options' ||
        !isByokRoute(event.senderFrame.url) ||
        !exact(input.data, []) ||
        !this.byok
      )
        return deny();
      const frame = event.senderFrame,
        epoch = this.epochs.get(r);
      const current = () =>
        this.isRegistered(r) &&
        r.webContents.mainFrame === frame &&
        isByokRoute(frame.url) &&
        this.epochs.get(r) === epoch &&
        !r.binding.signal.aborted &&
        r.binding.isCurrent();
      if (input.method === 'byokOpen') {
        if (!this.byok.openRecord(r, current)) return deny();
        return true;
      }
      const hasKey = await this.byok.hasKey();
      if (!current() || typeof hasKey !== 'boolean') return deny();
      return { hasKey };
    }
    if (input.method === 'gesture') {
      if (!exact(input.data, [])) return deny();
      r.gestureUntil = this.now() + 1500;
      return true;
    }
    if (input.method === 'read') {
      if (!exact(input.data, [])) return deny();
      return {
        settings: this.store.read(),
        target: {
          id: r.binding.webContents.id,
          url: r.binding.webContents.getURL(),
          title: r.binding.webContents.getTitle(),
        },
      };
    }
    const data = input.data;
    if (input.method === 'localBackup') {
      const url = event.senderFrame.url;
      if (
        r.kind !== 'options' ||
        !isLocalBackupRoute(url) ||
        !this.localBackup ||
        !data ||
        typeof data !== 'object' ||
        !Object.hasOwn(data, 'action')
      )
        return deny();
      const action = Object.getOwnPropertyDescriptor(data, 'action');
      if (!action || !('value' in action) || typeof action.value !== 'string') return deny();
      if (
        ![
          'current',
          'listHistory',
          'previewHistory',
          'operationStatus',
          'recentOperations',
          'cancel',
        ].includes(action.value) &&
        this.now() > r.gestureUntil
      )
        return deny();
      const frame = event.senderFrame,
        epoch = this.epochs.get(r);
      const key = this.backupKeys.get(r);
      if (!key) return deny();
      const isCurrent = () =>
        this.records.get(event.sender.id) === r &&
        r.webContents.mainFrame === frame &&
        frame.url === url &&
        this.epochs.get(r) === epoch &&
        !r.binding.signal.aborted &&
        r.binding.isCurrent();
      const result = await this.localBackup.handle(data, {
        key,
        isCurrent,
        onCommitted: () => this.settingsChanged(),
      });
      if (!isCurrent()) return deny();
      return result;
    }
    if (input.method === 'sideLifecycle') {
      if (r.kind !== 'side-panel' || !r.text || !exact(data, [])) return deny();
      return true;
    }
    if (input.method === 'sideTextBegin') {
      if (r.kind !== 'side-panel' || !r.text || this.now() > r.gestureUntil) return deny();
      r.textRevision = this.store.read().revision;
      return r.text.begin(data);
    }
    if (input.method === 'sideTextTranslate' || input.method === 'sideTextCancel') {
      if (r.kind !== 'side-panel' || !r.text) return deny();
      return input.method === 'sideTextTranslate' ? r.text.translate(data) : r.text.cancel(data);
    }
    if (input.method === 'glossaryFile') {
      const glossary = this.glossaries.get(r);
      const request = parseUiGlossaryFileRequest(data);
      const url = event.senderFrame.url;
      if (
        !glossary ||
        !this.glossaryFiles ||
        !request ||
        this.now() > r.gestureUntil ||
        r.kind !== 'options' ||
        url !==
          `${TRANSLATION_UI_ORIGIN}/options.html#terms${request.kind === 'create' ? '' : '/' + request.id}`
      )
        return deny();
      const frame = event.senderFrame;
      const epoch = this.epochs.get(r);
      const isCurrent = () =>
        this.records.get(event.sender.id) === r &&
        r.webContents.mainFrame === frame &&
        frame.url === url &&
        this.epochs.get(r) === epoch &&
        !r.binding.signal.aborted &&
        r.binding.isCurrent();
      const result = await this.glossaryFiles.run(request, {
        key: r.webContents,
        isCurrent,
        observedHash: (id) => glossary.observedHash(id),
        onSaved: (term, hash) => {
          if (!isCurrent()) return deny();
          glossary.acceptFileSave(term, hash);
        },
      });
      if (!isCurrent()) return deny();
      return result;
    }
    if (input.method === 'glossary') {
      const glossary = this.glossaries.get(r);
      if (!glossary || !exact(data, ['name', 'data'])) return deny();
      return glossary.handle(
        event.senderFrame.url,
        this.now() <= r.gestureUntil,
        data.name,
        data.data,
      );
    }
    if (input.method === 'save') {
      if (
        this.now() > r.gestureUntil ||
        !exact(data, ['revision', 'values']) ||
        !Number.isSafeInteger(data.revision)
      )
        return deny();
      const saved = this.store.save(data.revision as number, data.values);
      this.settingsChanged();
      return saved;
    }
    if (input.method !== 'command' || !exact(data, ['name', 'data'])) return deny();
    if (data.name === 'openOptions') {
      if (this.now() > r.gestureUntil || !exact(data.data, []) || !r.openOptions) return deny();
      await r.openOptions(r.binding.identity);
      return true;
    }
    if (data.name === 'openSidePanel') {
      if (this.now() > r.gestureUntil || !exact(data.data, []) || !r.openSidePanel) return deny();
      await r.openSidePanel(r.binding.identity);
      return true;
    }
    if (data.name === 'isSidePanelOpen') {
      if (!exact(data.data, [])) return deny();
      return r.isSidePanelOpen?.(r.binding.identity) ?? false;
    }
    if (
      !['getPageStatus', 'translatePage', 'restorePage', 'switchTranslationMode'].includes(
        String(data.name),
      )
    )
      return deny();
    if (data.name !== 'getPageStatus' && this.now() > r.gestureUntil) return deny();
    let safe: { mode?: 'dual' | 'translation' } = {};
    if (data.name === 'switchTranslationMode') {
      if (!exact(data.data, ['mode']) || !['dual', 'translation'].includes(String(data.data.mode)))
        return deny();
      safe = { mode: data.data.mode as 'dual' | 'translation' };
    } else if (!exact(data.data, [])) return deny();
    const result = await r.command(
      r.binding.identity,
      data.name as TranslationUiCommand,
      Object.freeze(safe),
    );
    if (
      r.binding.signal.aborted ||
      !r.binding.isCurrent() ||
      this.records.get(event.sender.id) !== r
    )
      return deny();
    return result;
  }
}
let nextUiSession = 0;
export class TranslationUiHost {
  private readonly windows = new Set<BrowserWindow>();
  private readonly authority: TranslationUiAuthority;
  private disposed = false;
  private uiSession: Session | null = null;
  private byokReturn: (() => boolean) | null = null;
  private byokCurrent: (() => boolean) | null = null;
  returnFromByok(): boolean {
    const restore = this.byokReturn;
    this.byokReturn = null;
    this.byokCurrent = null;
    return restore?.() ?? false;
  }
  private readonly panelDock: TranslationPanelDock | null;
  private readonly pendingText = new Set<Promise<void>>();
  private panelRecord: UiWindowRecord | null = null;
  private panelReady: { record: UiWindowRecord; promise: Promise<void>; ready: boolean } | null =
    null;
  constructor(
    private readonly ipc: Pick<IpcMain, 'handle' | 'removeHandler'>,
    private readonly assets: ReadonlyMap<string, Buffer>,
    private readonly preload: string,
    private readonly settingsStore: Pick<TranslationClientSettingsStore, 'read' | 'save'>,
    glossaryStore?: UiGlossaryStore,
    private readonly panel?: TranslationUiPanelOptions,
    localState?: {
      atomic: TranslationAtomicStateStore;
      initialSettings: TranslationClientSettings;
    },
    byok?: UiByokHost,
  ) {
    this.panelDock = panel
      ? new TranslationPanelDock({ owner: panel.owner, onState: panel.onState })
      : null;
    const parent = (key: object): BrowserWindow => {
      const window = BrowserWindow.fromWebContents(
        this.authority.backupOwner(key) ?? (key as WebContents),
      );
      if (!window || !this.windows.has(window) || window.isDestroyed())
        throw new Error('术语窗口已关闭');
      return window;
    };
    const files = glossaryStore
      ? new GlossaryFileService({
          store: glossaryStore,
          dialogs: {
            openCsv: async (key) => {
              const result = await dialog.showOpenDialog(parent(key), {
                title: '导入术语 CSV',
                properties: ['openFile'],
                filters: [{ name: '术语文件', extensions: ['csv', 'txt'] }],
              });
              return result.canceled || result.filePaths.length !== 1 ? null : result.filePaths[0]!;
            },
            saveCsv: async (key, suggestedName) => {
              const result = await dialog.showSaveDialog(parent(key), {
                title: '导出术语 CSV',
                defaultPath: suggestedName,
                filters: [{ name: 'CSV 文件', extensions: ['csv'] }],
              });
              return result.canceled ? null : (result.filePath ?? null);
            },
            chooseFormulaImport: async (key) => {
              const result = await dialog.showMessageBox(parent(key), {
                type: 'question',
                title: '导入带安全转义的术语',
                message: '文件中的部分单元格以单引号开头。',
                detail:
                  '默认保留原文。如果此文件由 AIbrowse 安全导出，可以还原防公式转义；还原后的内容只作为术语文字保存。',
                buttons: ['保留原文', '还原安全导出', '取消'],
                defaultId: 0,
                cancelId: 2,
                noLink: true,
              });
              return result.response === 0
                ? 'preserve'
                : result.response === 1
                  ? 'restoreSafeExport'
                  : 'cancel';
            },
          },
        })
      : undefined;
    const localBackup = localState
      ? new LocalBackupService({
          ...localState,
          chooseImport: async (key) => {
            const result = await dialog.showOpenDialog(parent(key), {
              title: '导入本机翻译备份',
              properties: ['openFile'],
              filters: [{ name: 'JSON 备份', extensions: ['json'] }],
            });
            return result.canceled || result.filePaths.length !== 1 ? null : result.filePaths[0]!;
          },
          chooseExport: async (key) => {
            const result = await dialog.showSaveDialog(parent(key), {
              title: '导出本机翻译备份',
              defaultPath: 'AIbrowse-translation-backup.json',
              filters: [{ name: 'JSON 备份', extensions: ['json'] }],
            });
            return result.canceled ? null : (result.filePath ?? null);
          },
          onMaintenanceFailure: () => logWarn('translation', '翻译备份已提交，存储清理未完成。'),
        })
      : undefined;
    this.authority = new TranslationUiAuthority(
      settingsStore,
      undefined,
      glossaryStore,
      files,
      panel?.onSettingsChanged,
      localBackup,
      byok
        ? {
            ...byok,
            openRecord: (record, current) => {
              if (!current() || (this.byokReturn && this.byokCurrent?.())) return false;
              const window = BrowserWindow.fromWebContents(record.webContents);
              if (!window || !this.windows.has(window) || window.isDestroyed()) return false;
              this.byokCurrent = current;
              this.byokReturn = () => {
                if (
                  this.disposed ||
                  window.isDestroyed() ||
                  !this.windows.has(window) ||
                  !current()
                )
                  return false;
                window.show();
                window.focus();
                return true;
              };
              window.hide();
              try {
                byok.open();
              } catch {
                this.returnFromByok();
                throw Error('配置界面暂不可用');
              }
              return true;
            },
          }
        : undefined,
    );
    ipc.handle(TRANSLATION_UI_CHANNEL, async (event, input: unknown) => {
      try {
        return { ok: true, data: await this.authority.handle(event, input) };
      } catch {
        return { ok: false, error: '此控件尚未接入，或目标页面已变化；操作未执行。' };
      }
    });
  }
  private getSession(): Session {
    if (this.uiSession) return this.uiSession;
    const isolated = session.fromPartition(`translation-ui-${++nextUiSession}`);
    isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.webRequest.onBeforeRequest((details, callback) =>
      callback({ cancel: translationUiResourceName(details.url) === null }),
    );
    isolated.on('will-download', (event) => event.preventDefault());
    isolated.protocol.handle('aibrowse-translation-ui', (request) => {
      const name = translationUiResourceName(request.url);
      const bytes = name ? this.assets.get(name) : undefined;
      if (!bytes) return new Response(null, { status: 404 });
      const ext = name!.split('.').pop();
      const mime =
        ext === 'html'
          ? 'text/html'
          : ext === 'js'
            ? 'text/javascript'
            : ext === 'css'
              ? 'text/css'
              : ext === 'json'
                ? 'application/json'
                : ext === 'svg'
                  ? 'image/svg+xml'
                  : ext === 'png'
                    ? 'image/png'
                    : ext === 'woff2'
                      ? 'font/woff2'
                      : 'application/octet-stream';
      return new Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': mime,
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
        },
      });
    });
    this.uiSession = isolated;
    return isolated;
  }
  async open(options: TranslationUiOpenOptions): Promise<BrowserWindow> {
    if (this.disposed || options.binding.signal.aborted || !options.binding.isCurrent())
      throw new Error('翻译界面目标已失效');
    const isolated = this.getSession();
    const window = new BrowserWindow({
      width: options.kind === 'popup' ? 440 : 1100,
      height: options.kind === 'popup' ? 720 : 850,
      show: false,
      webPreferences: {
        session: isolated,
        preload: this.preload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    this.windows.add(window);
    const record: UiWindowRecord = {
      webContents: window.webContents,
      binding: options.binding,
      kind: options.kind,
      command: options.onCommand,
      openOptions: options.onOpenOptions,
      openSidePanel: options.onOpenSidePanel,
      isSidePanelOpen: options.onIsSidePanelOpen,
      gestureUntil: -1,
    };
    this.authority.add(record);
    window.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame)
        this.authority.invalidate(
          record.webContents.id,
          details.isSameDocument === true &&
            translationUiResourceName(details.url) === `${record.kind}.html`,
        );
    });
    const abort = () => window.destroy();
    options.binding.signal.addEventListener('abort', abort, { once: true });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.on('will-redirect', (event) => event.preventDefault());
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());
    window.on('closed', () => {
      this.authority.remove(record.webContents.id);
      this.windows.delete(window);
      options.binding.signal.removeEventListener('abort', abort);
      options.binding.release();
    });
    try {
      await window.loadURL(`${TRANSLATION_UI_ORIGIN}/${options.kind}.html`);
      if (!window.isDestroyed() && options.show !== false) window.show();
      return window;
    } catch {
      if (!window.isDestroyed()) window.destroy();
      throw new Error('翻译界面加载失败');
    }
  }
  panelState(): TranslationPanelState {
    return this.panelDock?.state() ?? { sequence: 0, token: null };
  }
  settingsChanged(): void {
    this.authority.settingsChanged();
  }
  setPanelBounds(input: unknown): boolean {
    return this.panelDock?.setBounds(input) ?? false;
  }
  closePanel(input: { token: string }): boolean {
    return this.panelDock?.close(input) ?? false;
  }
  closePanelFor(identity: UserDocumentIdentity): boolean {
    const r = this.panelRecord;
    if (!r) return true;
    if (
      r.webContents.isDestroyed() ||
      r.binding.signal.aborted ||
      !r.binding.isCurrent() ||
      !(Object.keys(r.binding.identity) as (keyof UserDocumentIdentity)[]).every(
        (key) => r.binding.identity[key] === identity[key],
      )
    )
      return false;
    const token = this.panelDock?.state().token;
    return !!token && this.panelDock!.close({ token });
  }
  isPanelOpen(identity: UserDocumentIdentity): boolean {
    const r = this.panelRecord;
    return (
      !!r &&
      this.panelReady?.record === r &&
      this.panelReady.ready &&
      !r.webContents.isDestroyed() &&
      r.binding.isCurrent() &&
      (Object.keys(r.binding.identity) as (keyof UserDocumentIdentity)[]).every(
        (key) => r.binding.identity[key] === identity[key],
      )
    );
  }
  async openPanel(options: Omit<TranslationUiOpenOptions, 'kind' | 'show'>): Promise<void> {
    if (
      this.disposed ||
      !this.panel ||
      !this.panelDock ||
      options.binding.signal.aborted ||
      !options.binding.isCurrent()
    )
      throw new Error('翻译侧栏目标已失效');
    const previous = this.panelRecord;
    if (
      previous &&
      this.panelDock.state().token &&
      !previous.webContents.isDestroyed() &&
      previous.binding.isCurrent() &&
      (Object.keys(previous.binding.identity) as (keyof UserDocumentIdentity)[]).every(
        (key) => previous.binding.identity[key] === options.binding.identity[key],
      )
    ) {
      options.binding.release();
      const pending = this.panelReady;
      if (!pending || pending.record !== previous) throw new Error('翻译侧栏尚未就绪');
      await pending.promise;
      if (
        this.panelRecord !== previous ||
        previous.webContents.isDestroyed() ||
        !previous.binding.isCurrent()
      )
        throw new Error('翻译侧栏已关闭');
      previous.webContents.focus();
      return;
    }
    const view = new WebContentsView({
      webPreferences: {
        session: this.getSession(),
        preload: this.preload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    const contents = view.webContents;
    const contentsId = contents.id;
    const record: UiWindowRecord = {
      webContents: contents,
      binding: options.binding,
      kind: 'side-panel',
      command: options.onCommand,
      openOptions: options.onOpenOptions,
      openSidePanel: options.onOpenSidePanel,
      isSidePanelOpen: options.onIsSidePanelOpen,
      gestureUntil: -1,
    };
    this.authority.add(record);
    let token: string | null = null;
    const current = () =>
      !this.disposed &&
      this.authority.isRegistered(record) &&
      !contents.isDestroyed() &&
      translationUiResourceName(contents.getURL()) === 'side-panel.html' &&
      !record.binding.signal.aborted &&
      record.binding.isCurrent();
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (this.panelRecord === record) this.panelRecord = null;
      if (this.panelReady?.record === record) this.panelReady = null;
      this.authority.remove(contentsId);
      options.binding.signal.removeEventListener('abort', abort);
      try {
        options.binding.release();
      } finally {
        const drain = record.text?.drain() ?? Promise.resolve();
        this.pendingText.add(drain);
        void drain.then(
          () => this.pendingText.delete(drain),
          () => this.pendingText.delete(drain),
        );
      }
    };
    const abort = () => {
      if (token) this.panelDock?.close({ token });
    };
    try {
      record.text = this.panel.createTextSession(
        record.binding,
        () => current() && record.textRevision === this.readSettingsRevision(),
      );
      options.binding.signal.addEventListener('abort', abort, { once: true });
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-navigate', (event) => event.preventDefault());
      contents.on('will-redirect', (event) => event.preventDefault());
      contents.on('will-attach-webview', (event) => event.preventDefault());
      contents.on('render-process-gone', abort);
      contents.on('did-start-navigation', (details) => {
        if (details.isMainFrame) this.authority.invalidate(contentsId);
      });
      token = this.panelDock.open(view, cleanup);
      this.panelRecord = record;
      const promise = contents.loadURL(`${TRANSLATION_UI_ORIGIN}/side-panel.html`).then(() => {
        if (!current() || this.panelDock!.state().token !== token)
          throw new Error('翻译侧栏已关闭');
        if (this.panelReady?.record === record) this.panelReady.ready = true;
      });
      this.panelReady = { record, promise, ready: false };
      await promise;
    } catch {
      if (token) this.panelDock.close({ token });
      else {
        if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
        cleanup();
      }
      throw new Error('翻译侧栏加载失败');
    }
  }
  private readSettingsRevision(): number {
    return this.settingsStore.read().revision;
  }
  async drain(): Promise<void> {
    await Promise.allSettled([...this.pendingText]);
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.byokReturn = null;
    this.byokCurrent = null;
    this.panelDock?.dispose();
    this.authority.clear();
    this.ipc.removeHandler(TRANSLATION_UI_CHANNEL);
    for (const window of this.windows) if (!window.isDestroyed()) window.destroy();
    this.windows.clear();
    this.uiSession?.protocol.unhandle('aibrowse-translation-ui');
    this.uiSession = null;
  }
}

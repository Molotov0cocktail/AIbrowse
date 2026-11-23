import { dialog, ipcMain, type BrowserWindow } from 'electron';
import path from 'node:path';
import type { BrowserControllerImpl } from '../browser/browser-controller';
import type { TextTranslationAdapter } from './text-runtime';
import type { UserDocumentBinding, UserDocumentIdentity } from './document-leases';
import { DocumentLeases } from './document-leases';
import { DocumentBootstrap } from './document-bootstrap';
import { TranslationTextRuntime } from './text-runtime';
import { TranslationContentBridge } from './content-bridge';
import { readClientAssets } from './client-assets';
import { createInitialClientSettings } from './client-settings';
import { TranslationAtomicStateStore } from './atomic-state-store';
import { createAtomicClientStores } from './atomic-client-stores';
import { readTranslationUiAssets } from './ui-assets';
import { TRANSLATION_UI_IMAGE_CACHE_DIRECTORY } from './ui-local-image-catalog';
import { readTranslationUiLocalImages } from './ui-local-image';
import { patchTranslationUiLocalImages } from './ui-local-image-patch';
import { patchGlossaryFileUi } from './ui-glossary-file-patch';
import { patchByokUi } from './ui-byok-patch';
import type { UiByokHost } from './ui-byok';
import { patchLocalBackupUi } from './ui-local-backup-patch';
import { patchBackgroundUi } from './client-background-patch';
import { TranslationUiHost, type TranslationUiOpenOptions } from './ui-host';
import type { TranslationPanelState } from '../../shared/types/translation-panel';
import { RequestCapacity } from './request-capacity';
import { UiTextSession, type UiTextService } from './ui-text-session';
import { createFixedClientProtocol } from './client-protocol';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';
import { patchSideClient } from './side-client-patch';
import { TranslationClientCoordinator } from './client-coordinator';
import { CLIENT_INPUT_LANGUAGES } from './client-input-policy';
import { logWarn } from '../logger';
import { TranslationGuideStateStore } from './guide-state-store';
import { extractGoogleClientKey, FreeServiceTranslationAdapter } from './free-service-adapter';

interface Options {
  byok?: UiByokHost;
  owner: BrowserWindow;
  controller: BrowserControllerImpl;
  dataRoot: string;
  uiPreload: string;
  isOpen(): boolean;
  resolveAdapter(): Promise<TextTranslationAdapter | null>;
  onPanelState?(state: TranslationPanelState): void;
}
interface Runtime {
  ui: TranslationUiHost;
  client: TranslationClientCoordinator;
  bridge: TranslationContentBridge;
  bootstrap: DocumentBootstrap;
  text: TranslationTextRuntime;
  leases: DocumentLeases;
}
interface Preparation {
  readonly binding: UserDocumentBinding;
  readonly onAbort: () => void;
  running?: Promise<void>;
  requested: boolean;
  released: boolean;
}
const sameDocument = (a: UserDocumentIdentity, b: UserDocumentIdentity): boolean =>
  a.tabId === b.tabId &&
  a.webContentsId === b.webContentsId &&
  a.generation === b.generation &&
  a.navigationSerial === b.navigationSerial &&
  a.loadSerial === b.loadSerial;
/** Local installed program reuse; no extension profile, accounts or keys are imported. */
export class LocalTranslationFeature {
  returnFromByok(): boolean {
    return this.runtime?.ui.returnFromByok() ?? false;
  }
  private runtime: Runtime | null = null;
  private stopping = false;
  private shutdown: Promise<void> | null = null;
  private readonly preparations = new Map<string, Preparation>();
  constructor(private readonly options: Options) {}

  async open(
    kind: 'popup' | 'options' | 'side-panel' = 'popup',
    expected?: UserDocumentIdentity,
  ): Promise<boolean> {
    if (!this.available()) return false;
    let binding;
    try {
      const tabId = expected?.tabId ?? (await this.options.controller.getActiveTab())?.id;
      if (!tabId || !this.available()) return false;
      binding = this.options.controller.observeUserDocument(tabId);
      if (!binding || !binding.isCurrent()) throw new Error('目标页面不可用');
      if (
        expected &&
        (Object.keys(expected) as (keyof UserDocumentIdentity)[]).some(
          (key) => expected[key] !== binding!.identity[key],
        )
      )
        throw new Error('目标页面已变化');
      const runtime = this.initialize();
      if (!this.available() || !binding.isCurrent()) throw new Error('目标页面已变化');
      // This explicit native UI opening is the only additional content activation intent.
      this.prepareDocument(runtime, binding.identity);
      const opening: Omit<TranslationUiOpenOptions, 'kind' | 'show'> = {
        binding,
        onCommand: (identity, command, data) => runtime.client.command(identity, command, data),
        onOpenOptions: async (identity) => {
          if (!(await this.open('options', identity))) throw new Error('翻译设置不可用');
        },
        onOpenSidePanel: async (identity) => {
          if (!(await this.open('side-panel', identity))) throw new Error('翻译侧栏不可用');
        },
        onIsSidePanelOpen: (identity) => runtime.ui.isPanelOpen(identity),
      };
      if (kind === 'side-panel') await runtime.ui.openPanel(opening);
      else await runtime.ui.open({ ...opening, kind });
      binding = undefined; // The UI host now owns this native observation.
      return true;
    } catch {
      if (!this.options.owner.isDestroyed() && this.available())
        await dialog.showMessageBox(this.options.owner, {
          type: 'info',
          title: '沉浸式翻译',
          message: '暂时无法打开沉浸式翻译',
          detail:
            '请在已加载的普通网页上重试。当前适配使用本机 Chrome 已安装的 1.34.4 客户端；其程序文件或翻译设置不可用时不会自动替换。',
          buttons: ['知道了'],
        });
      return false;
    } finally {
      binding?.release();
    }
  }
  getPanelState(): TranslationPanelState {
    return this.runtime?.ui.panelState() ?? { sequence: 0, token: null };
  }
  setPanelBounds(input: unknown): boolean {
    return this.runtime?.ui.setPanelBounds(input) ?? false;
  }
  closePanel(input: { token: string }): boolean {
    return this.runtime?.ui.closePanel(input) ?? false;
  }
  beginShutdown(): void {
    if (this.stopping) return;
    this.stopping = true;
    for (const preparation of this.preparations.values()) this.releasePreparation(preparation);
    const runtime = this.runtime;
    if (runtime) {
      runtime.bridge.disable();
      runtime.ui.dispose();
    }
  }
  drainBeforeClose(): Promise<void> {
    this.beginShutdown();
    this.shutdown ??= (async () => {
      const runtime = this.runtime;
      if (!runtime) return;
      try {
        await Promise.all([runtime.client.dispose(), runtime.ui.drain()]);
      } finally {
        runtime.bridge.dispose();
        runtime.bootstrap.dispose();
        runtime.text.dispose();
        runtime.leases.dispose();
        this.runtime = null;
      }
    })();
    return this.shutdown;
  }
  private available(): boolean {
    return !this.stopping && this.options.isOpen() && !this.options.owner.isDestroyed();
  }
  private prepareDocument(runtime: Runtime, identity: UserDocumentIdentity): void {
    let preparation = this.preparations.get(identity.tabId);
    if (preparation && !sameDocument(preparation.binding.identity, identity)) {
      this.releasePreparation(preparation);
      preparation = undefined;
    }
    if (!preparation) {
      if (!this.available() || this.preparations.size >= 64) {
        logWarn('translation', '翻译原客户端准备未完成；当前页面未获得新增内容授权。');
        return;
      }
      const binding = this.options.controller.observeUserDocument(identity.tabId);
      if (!binding || !binding.isCurrent() || !sameDocument(binding.identity, identity)) {
        binding?.release();
        return;
      }
      const record: Preparation = {
        binding,
        requested: true,
        released: false,
        onAbort: () => this.releasePreparation(record),
      };
      preparation = record;
      this.preparations.set(identity.tabId, record);
      binding.signal.addEventListener('abort', record.onAbort, { once: true });
    }
    preparation.requested = true;
    this.runPreparation(runtime, preparation);
  }
  private runPreparation(runtime: Pick<Runtime, 'client'>, preparation: Preparation): void {
    if (preparation.running) return;
    const current = () =>
      this.available() &&
      preparation.binding.isCurrent() &&
      this.preparations.get(preparation.binding.identity.tabId) === preparation;
    preparation.running = (async () => {
      while (preparation.requested && current()) {
        preparation.requested = false;
        try {
          await runtime.client.prepare(preparation.binding.identity);
          // Keep the explicit document intent so a later save can recover an absent client.
          return;
        } catch {
          if (current())
            logWarn(
              'translation',
              '翻译原客户端准备未完成；设置仍可保存，后续保存将重试原目标文档。',
            );
        }
      }
    })().finally(() => {
      preparation.running = undefined;
      if (!current()) this.releasePreparation(preparation);
      else if (preparation.requested) this.runPreparation(runtime, preparation);
    });
    void preparation.running.catch(() =>
      logWarn('translation', '翻译原客户端准备异常；原目标内容未确认启用。'),
    );
  }
  private releasePreparation(preparation: Preparation): void {
    if (preparation.released) return;
    preparation.released = true;
    const id = preparation.binding.identity.tabId;
    if (this.preparations.get(id) === preparation) this.preparations.delete(id);
    preparation.binding.signal.removeEventListener('abort', preparation.onAbort);
    preparation.binding.release();
  }
  private settingsChanged(runtime: Pick<Runtime, 'client'>): void {
    void runtime.client
      .refreshSettings()
      .catch(() =>
        logWarn('translation', '翻译设置已保存，部分页面刷新未完成；旧输入操作已撤销。'),
      );
    for (const preparation of this.preparations.values()) {
      preparation.requested = true;
      this.runPreparation(runtime, preparation);
    }
  }
  private initialize(): Runtime {
    if (this.runtime) return this.runtime;
    if (
      !this.available() ||
      !process.env.LOCALAPPDATA ||
      !path.isAbsolute(process.env.LOCALAPPDATA)
    )
      throw new Error('翻译宿主不可用');
    const directory = path.join(
      process.env.LOCALAPPDATA,
      'Google',
      'Chrome',
      'User Data',
      'Default',
      'Extensions',
      'bpoadfkcbjbfhfodiogcnhhhpibjhbnh',
      '1.34.4_0',
    );
    const assets = readClientAssets(directory);
    const uiAssets = new Map(readTranslationUiAssets(directory));
    const tutorialImages = readTranslationUiLocalImages(
      path.join(this.options.dataRoot, TRANSLATION_UI_IMAGE_CACHE_DIRECTORY),
    );
    for (const [name, bytes] of tutorialImages) uiAssets.set(name, bytes);
    const optionsBytes = uiAssets.get('options.js');
    if (!optionsBytes) throw new Error('原术语界面资产缺失');
    const originalOptions = optionsBytes.toString('utf8');
    uiAssets.set(
      'options.js',
      Buffer.from(
        patchTranslationUiLocalImages(
          patchBackgroundUi(
            patchByokUi(
              patchLocalBackupUi(patchGlossaryFileUi(originalOptions), originalOptions),
              originalOptions,
            ),
            originalOptions,
            'options.js',
          ).script,
          originalOptions,
          tutorialImages,
        ),
      ),
    );
    const sideBytes = uiAssets.get('side-panel.js');
    if (!sideBytes) throw new Error('原侧栏资产缺失');
    const originalSide = sideBytes.toString('utf8');
    uiAssets.set(
      'side-panel.js',
      Buffer.from(
        patchBackgroundUi(patchSideClient(originalSide), originalSide, 'side-panel.js').script,
      ),
    );
    const popupBytes = uiAssets.get('popup.js');
    if (!popupBytes) throw Error('原弹窗资产缺失');
    const originalPopup = popupBytes.toString('utf8');
    uiAssets.set(
      'popup.js',
      Buffer.from(patchBackgroundUi(originalPopup, originalPopup, 'popup.js').script),
    );
    const localeBytes = uiAssets.get('locales.json');
    if (!localeBytes) throw new Error('原界面语言资产缺失');
    const initialSettings = createInitialClientSettings(
      JSON.parse(assets['default_config.content.json']),
      {
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
      },
    );
    const atomicState = new TranslationAtomicStateStore(
      path.join(this.options.dataRoot, 'translation'),
      initialSettings,
    );
    const { settings, glossary } = createAtomicClientStores(atomicState, () =>
      logWarn('translation', '翻译存储清理未完成；已保留未回收文件。'),
    );
    settings.read(); // Corruption is surfaced before any handlers or windows are created.
    glossary.list();
    const guide = new TranslationGuideStateStore(
      path.join(this.options.dataRoot, 'translation', 'ui-state.json'),
    );
    const guideState = (write: boolean): boolean => {
      if (!this.available()) return false;
      try {
        return write ? guide.dismiss() : guide.read();
      } catch {
        logWarn('translation', '翻译引导关闭状态未能持久化或读取');
        return false;
      }
    };
    const leases = new DocumentLeases(this.options.controller);
    const bootstrap = new DocumentBootstrap(this.options.controller, leases);
    const capacity = new RequestCapacity();
    const text = new TranslationTextRuntime(leases, capacity);
    const fixedProtocol = createFixedClientProtocol(parseTranslationTermReferences);
    const resolveAdapter = async (
      service: UiTextService,
    ): Promise<TextTranslationAdapter | null> => {
      if (!this.available()) return null;
      if (service === 'aibrowse-model') return this.options.resolveAdapter();
      return new FreeServiceTranslationAdapter(
        service,
        service === 'google' ? extractGoogleClientKey(assets['content_main.js']) : undefined,
      );
    };
    let bridge: TranslationContentBridge | null = null;
    try {
      bridge = new TranslationContentBridge(
        ipcMain,
        this.options.controller,
        bootstrap,
        leases,
        text,
        (identity) => this.open('options', identity),
        {
          query: (identity) =>
            this.available() && (this.runtime?.ui.isPanelOpen(identity) ?? false),
          set: (identity, open) =>
            !this.available()
              ? Promise.resolve(false)
              : open
                ? this.open('side-panel', identity)
                : Promise.resolve(this.runtime?.ui.closePanelFor(identity) ?? false),
          saveEntry: (_identity, revision, entry) => {
            // The content bridge owns and validates the native observation for this synchronous commit.
            void _identity;
            if (!this.available()) throw new Error('翻译设置不可用');
            const current = settings.read();
            const saved = settings.save(revision, {
              ...current.values,
              pcFloatBall: { ...current.values.pcFloatBall, sidePanelEntry: entry },
            });
            this.runtime?.ui.settingsChanged();
            return { revision: saved.revision, entry };
          },
        },
        { read: () => guideState(false), dismiss: () => guideState(true) },
      );
      const client = new TranslationClientCoordinator({
        controller: this.options.controller,
        bridge,
        assets,
        localeBytes,
        inputLanguages: CLIENT_INPUT_LANGUAGES,
        readSettings: () => settings.read(),
        saveInputTarget: (revision, targetLanguage) => {
          const current = settings.read();
          if (current.revision !== revision) throw new Error('输入目标偏好版本已变化');
          return settings.save(revision, {
            ...current.values,
            inputTargetLanguage: targetLanguage,
          });
        },
        saveSelectionService: (revision, service) => {
          const current = settings.read();
          if (current.revision !== revision) throw new Error('划词服务偏好版本已变化');
          return settings.save(revision, {
            ...current.values,
            generalRule: {
              ...current.values.generalRule,
              'selectionTranslation.add': {
                ...current.values.generalRule?.['selectionTranslation.add'],
                service,
              },
            },
          });
        },
        readGlossary: () => glossary.snapshot(),
        resolveAdapter,
        isOpen: () => this.available(),
      });
      const ui = new TranslationUiHost(
        ipcMain,
        uiAssets,
        this.options.uiPreload,
        settings,
        glossary,
        {
          owner: this.options.owner,
          onSettingsChanged: () => this.settingsChanged({ client }),
          onState: (state) => this.options.onPanelState?.(state),
          createTextSession: (binding, isCurrent) =>
            new UiTextSession({
              capacity,
              signal: binding.signal,
              isCurrent: () => this.available() && isCurrent(),
              resolveAdapter: async (service) => {
                const adapter = await resolveAdapter(service);
                if (!adapter) return null;
                return {
                  translate: (batch, signal) =>
                    adapter.translate(
                      {
                        ...batch,
                        sourceLanguage: fixedProtocol.mapLanguage(service, batch.sourceLanguage),
                        targetLanguage: fixedProtocol.mapLanguage(service, batch.targetLanguage),
                      },
                      signal,
                    ),
                };
              },
            }),
        },
        { atomic: atomicState, initialSettings },
        this.options.byok,
      );
      this.runtime = { ui, client, bridge, bootstrap, text, leases };
      return this.runtime;
    } catch {
      bridge?.dispose();
      bootstrap.dispose();
      text.dispose();
      leases.dispose();
      throw new Error('翻译宿主初始化失败');
    }
  }
}

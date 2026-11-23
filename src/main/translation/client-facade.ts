import { createFixedClientProtocol } from './client-protocol';
import type { ClientSettingsSnapshot } from './client-settings';
import type { TranslationReply } from './text-runtime';
import type { GlossarySnapshot } from './glossary-context';
import {
  createTranslationInputProtocol,
  type TranslationInputBegin,
  type TranslationInputCancel,
  type TranslationInputOperation,
  type TranslationInputTargetCommit,
  type TranslationInputTargetResult,
} from '../../shared/types/translation-input';
import { createClientInputTransport } from './client-input-transport';
import { createClientHoverTransport } from './client-hover-transport';
import { createClientSelectionTransport } from './client-selection-transport';
import {
  createTranslationSelectionProtocol,
  type TranslationSelectionBegin,
  type TranslationSelectionCancel,
  type TranslationSelectionOperation,
  type TranslationSelectionServiceCommit,
  type TranslationSelectionServiceResult,
} from '../../shared/types/translation-selection';
import {
  createTranslationHoverProtocol,
  type TranslationHoverBegin,
  type TranslationHoverCancel,
  type TranslationHoverOperation,
} from '../../shared/types/translation-hover';
import { CLIENT_INPUT_LANGUAGES } from './client-input-policy';
import {
  parseTranslationTermReferences,
  type TranslationTermReference,
} from '../../shared/translation-glossary';
interface Host {
  translate(input: {
    requestId: string;
    sourceLanguage: string;
    targetLanguage: string;
    paragraphs: { id: string; text: string }[];
    termRefs?: readonly TranslationTermReference[];
    inputOperation?: TranslationInputOperation;
    hoverOperation?: TranslationHoverOperation;
    selectionOperation?: TranslationSelectionOperation;
  }): Promise<TranslationReply>;
  cancel(input: { requestId: string }): Promise<boolean>;
  beginInput?(input: TranslationInputBegin): Promise<unknown>;
  cancelInput?(input: TranslationInputCancel): Promise<boolean>;
  commitInputTarget?(input: TranslationInputTargetCommit): Promise<unknown>;
  beginHover?(input: TranslationHoverBegin): Promise<unknown>;
  cancelHover?(input: TranslationHoverCancel): Promise<boolean>;
  beginSelection?(input: TranslationSelectionBegin): Promise<unknown>;
  cancelSelection?(input: TranslationSelectionCancel): Promise<boolean>;
  commitSelectionService?(input: TranslationSelectionServiceCommit): Promise<unknown>;
}
export interface ClientFacadeOptions {
  settings: ClientSettingsSnapshot;
  manifest: Readonly<Record<string, unknown>>;
  documentUrl: string;
  host: Host;
  getControlledConfig(url: string, approvedSettings: Record<string, unknown>): Promise<unknown>;
  builtInLocales?: Readonly<Record<string, unknown>>;
  glossary?: GlossarySnapshot;
  onInputTargetChanged?(): void;
  savePanelEntry?(
    expectedRevision: number,
    entry: 'hidden' | 'hover' | 'pin',
  ): Promise<{
    revision: number;
    entry: 'hidden' | 'hover' | 'pin';
  } | null>;
}
/** Fixed client compatibility surface; serializable without runtime module dependencies. */
export function createTranslationClientFacade(
  options: ClientFacadeOptions,
  parseRefs = parseTranslationTermReferences,
  createProtocol = createFixedClientProtocol,
  createInputProtocol = createTranslationInputProtocol,
  createInputTransport = createClientInputTransport,
  clientLanguages = CLIENT_INPUT_LANGUAGES,
  createHoverProtocol = createTranslationHoverProtocol,
  createHoverTransport = createClientHoverTransport,
  createSelectionProtocol = createTranslationSelectionProtocol,
  createSelectionTransport = createClientSelectionTransport,
) {
  const INTERNAL_SERVICE = 'https://aibrowse-translation.invalid/text';
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const exact = (
    value: unknown,
    required: readonly string[],
    optional: readonly string[] = [],
  ): value is Record<string, unknown> =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Reflect.ownKeys(value).every(
      (key) => typeof key === 'string' && (required.includes(key) || optional.includes(key)),
    ) &&
    required.every((key) => Object.hasOwn(value, key));
  const failure = (): never => {
    throw new Error('原客户端请求不受支持或不符合受控协议');
  };
  const rejectedMethod = (name: unknown): never => {
    const known = [
      'getAdvanceConditionInfo',
      'warmupManagedHostAcceleration',
      'setBadge',
      'updateToggleTranslateContextMenu',
      'track',
      'saveTermsIfCurrent',
      'updateVideoSubtitleStatus',
      'getIsSupportIsOnToolbar',
      'getIsOnToolbar',
      'updateImageMenu',
      'updateUninstallUrl',
    ];
    const code = typeof name === 'string' && known.includes(name) ? name : 'unknown';
    throw new Error('原客户端请求被拒绝：[method:' + code + ']');
  };
  const rejectedStorage = (input: unknown): never => {
    const known = [
      'fullLocalUserConfig',
      'localConfig',
      'usage_limit_stats',
      'lastRunTime',
      'RATE_LIMITER_TICKS',
      'feature_usage_stats',
      'power-user-stats',
      'lastTranslate',
      'immersiveTranslateStoreKey_language_service_available',
      'immersiveTranslateSyncStoreKey_floatBallGuideShowCount',
      'immersiveTranslateSyncStoreKey_floatBallGuideDismissedAt',
      'immersiveTranslateSyncStoreKey_fakeUserId',
      'immersiveTranslateSyncStoreKey_installedAt',
      'immersiveTranslateSyncStoreKey_userTag',
      'immersiveTranslateStoreKey_report_init_page_daily',
    ];
    const keys =
      typeof input === 'object' && input !== null && !Array.isArray(input)
        ? Reflect.ownKeys(input)
        : [];
    const field =
      keys.length === 1 && typeof keys[0] === 'string' && known.includes(keys[0])
        ? keys[0]
        : 'unknown';
    throw new Error('原客户端存储写入被拒绝：[storage.set:' + field + ']');
  };
  const identifier = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
  const language = (value: unknown): value is string =>
    typeof value === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);
  const approved = clone(options.settings.values);
  const glossary = clone(options.glossary ?? { revision: 0, terms: [] });
  if (
    ![1, 2].includes(options.settings.version) ||
    !Number.isSafeInteger(options.settings.revision) ||
    options.settings.revision < 0 ||
    !language(approved.sourceLanguage) ||
    !language(approved.targetLanguage) ||
    approved.targetLanguage === 'auto'
  )
    failure();
  const service = approved.service ?? 'aibrowse-model';
  if (options.settings.version === 2 && approved.service === undefined) failure();
  if (!['google', 'bing', 'aibrowse-model'].includes(service)) failure();
  const serviceKey = service === 'aibrowse-model' ? 'custom1' : service;
  const protocol = createProtocol(parseRefs);
  const { pcFloatBall, confirmSupportMouse, ...settingOverrides } = approved;
  const interactionServiceOverrides: Record<string, unknown> = {};
  for (const field of [
    'inputTranslationService',
    'mouseHoverTranslationService',
    'subtitleTranslateService',
  ] as const) {
    const value = approved[field];
    if (value !== undefined)
      interactionServiceOverrides[field] = value === 'aibrowse-model' ? 'custom1' : value;
  }
  const userConfig: Record<string, unknown> = {
    ...settingOverrides,
    ...interactionServiceOverrides,
    'pcFloatBall.add': pcFloatBall,
    translationService: serviceKey,
    translationServices: {
      google: {
        concurrencyLimit: 4,
        retry: 0,
        requestTimeout: 30000,
        maxTextGroupLengthPerRequest: 32,
        enableBrowserApi: true,
        publicKey: 'aibrowse-public-client',
        isDeleted: false,
      },
      bing: {
        concurrencyLimit: 4,
        retry: 0,
        requestTimeout: 30000,
        maxTextGroupLengthPerRequest: 32,
        isDeleted: false,
      },
      custom1: {
        withTerms: true,
        type: 'custom',
        group: 'custom',
        name: 'AIbrowse',
        url: INTERNAL_SERVICE,
        langs: ['auto', ...clientLanguages].join(','),
        maxTextGroupLengthPerRequest: 32,
        concurrencyLimit: 4,
        enableRichTranslate: true,
        dualEnableRichTranslate: true,
        translationEnableRichTranslate: true,
      },
    },
    cache: false,
    disableRuleUpdate: true,
    enableDefaultAlwaysTranslatedUrls: false,
    isChangedAlwaysTranslatedUrls: true,
  };
  const initialSelectionService = approved.generalRule?.['selectionTranslation.add']?.service;
  if (initialSelectionService !== undefined)
    userConfig.generalRule = {
      ...approved.generalRule,
      'selectionTranslation.add': {
        ...approved.generalRule?.['selectionTranslation.add'],
        service: initialSelectionService === 'aibrowse-model' ? 'custom1' : initialSelectionService,
      },
    };
  const storageData: Record<string, unknown> = {
    fullLocalUserConfig: userConfig,
    localConfig: typeof confirmSupportMouse === 'boolean' ? { confirmSupportMouse } : {},
  };
  let disposed = false;
  let revision = options.settings.revision;
  let panelEntry = pcFloatBall.sidePanelEntry;
  const savePanelEntry = async (entry: 'hidden' | 'hover' | 'pin'): Promise<boolean> => {
    if (disposed || !options.savePanelEntry || !['hidden', 'hover', 'pin'].includes(entry))
      return false;
    const expected = revision;
    try {
      const result = await options.savePanelEntry(expected, entry);
      if (
        disposed ||
        revision !== expected ||
        !exact(result, ['revision', 'entry']) ||
        result.revision !== expected + 1 ||
        !Number.isSafeInteger(result.revision) ||
        result.entry !== entry
      )
        return false;
      revision = result.revision;
      panelEntry = entry;
      userConfig['pcFloatBall.add'] = { ...pcFloatBall, sidePanelEntry: entry };
      return true;
    } catch {
      return false;
    }
  };
  let nextRequest = 0;
  let totalCalls = 0;
  let pageStatus = 'Original';
  let cancelEpoch = 0;
  const activeRequests = new Set<string>();
  let inputRequests = 0;
  const inputBaseRevision = options.settings.revision;
  let lastPreferenceCommit:
    | {
        purpose: 'input' | 'selection';
        result: TranslationInputTargetResult | TranslationSelectionServiceResult;
      }
    | undefined;
  let selectionService = initialSelectionService ?? service;
  const adoptPreferences = (
    purpose: 'input' | 'selection',
    result: TranslationInputTargetResult | TranslationSelectionServiceResult,
  ) => {
    if (disposed || result.baseRevision !== inputBaseRevision || result.revision < revision)
      return false;
    const preferences = result.preferences;
    if (result.revision === revision && result.previousRevision < revision)
      return (
        lastPreferenceCommit?.purpose === purpose &&
        lastPreferenceCommit.result.operationId === result.operationId &&
        lastPreferenceCommit.result.generation === result.generation &&
        lastPreferenceCommit.result.previousRevision === result.previousRevision &&
        lastPreferenceCommit.result.revision === result.revision &&
        (userConfig.inputTargetLanguage ?? 'en') === preferences.inputTargetLanguage &&
        selectionService === preferences.selectionService
      );
    if (result.previousRevision < revision) return false;
    // Both fields are main-approved facts from the same narrow revision chain.
    // A gap may include the other purpose's committed but undelivered reply.
    if (
      result.revision === revision &&
      ((userConfig.inputTargetLanguage ?? 'en') !== preferences.inputTargetLanguage ||
        selectionService !== preferences.selectionService)
    )
      return false;
    revision = result.revision;
    const targetChanged =
      (userConfig.inputTargetLanguage ?? 'en') !== preferences.inputTargetLanguage;
    if (targetChanged || purpose === 'input') {
      approved.inputTargetLanguage = preferences.inputTargetLanguage;
      userConfig.inputTargetLanguage = preferences.inputTargetLanguage;
    }
    if (selectionService !== preferences.selectionService || purpose === 'selection') {
      selectionService = preferences.selectionService;
      approved.generalRule = {
        ...approved.generalRule,
        'selectionTranslation.add': {
          ...approved.generalRule?.['selectionTranslation.add'],
          service: selectionService,
        },
      };
      userConfig.generalRule = {
        ...approved.generalRule,
        'selectionTranslation.add': {
          ...approved.generalRule['selectionTranslation.add'],
          service: selectionService === 'aibrowse-model' ? 'custom1' : selectionService,
        },
      };
    }
    lastPreferenceCommit = { purpose, result };
    if (targetChanged) options.onInputTargetChanged?.();
    return true;
  };
  const acquireInteraction = () => {
    if (disposed || activeRequests.size + inputRequests >= 4 || nextRequest >= 512)
      return failure();
    inputRequests++;
    let released = false;
    return {
      requestId: 'client_' + ++nextRequest,
      release: () => {
        if (!released) {
          released = true;
          inputRequests--;
        }
      },
    };
  };
  const hoverTransport = createHoverTransport({
    host: options.host,
    protocol,
    hoverProtocol: createHoverProtocol(),
    isActive: () => !disposed,
    acquire: acquireInteraction,
  });
  const inputTransport = createInputTransport({
    host: options.host,
    protocol,
    inputProtocol: createInputProtocol(),
    isActive: () => !disposed,
    onTargetCommitted: (result) => adoptPreferences('input', result),
    acquire: acquireInteraction,
  });
  const selectionTransport = createSelectionTransport({
    host: options.host,
    protocol,
    selectionProtocol: createSelectionProtocol(),
    isActive: () => !disposed,
    onServiceCommitted: (result) => adoptPreferences('selection', result),
    acquire: acquireInteraction,
  });
  type Listener = (message: unknown, sender: unknown, reply: (result: unknown) => void) => unknown;
  const listeners = new Set<Listener>();
  const changes = new Set<Listener>();
  const event = (set: Set<Listener>) =>
    Object.freeze({
      addListener: (listener: Listener) => {
        if (typeof listener !== 'function' || set.size >= 32) failure();
        set.add(listener);
      },
      removeListener: (listener: Listener) => {
        set.delete(listener);
      },
      hasListener: (listener: Listener) => set.has(listener),
    });
  const readonlyArea = Object.freeze({
    get: async (keys: unknown) => {
      if (disposed) failure();
      if (keys === null) return clone(storageData);
      const names =
        typeof keys === 'string'
          ? [keys]
          : Array.isArray(keys)
            ? keys
            : keys && typeof keys === 'object'
              ? Object.keys(keys)
              : failure();
      if (names.length > 32 || names.some((key) => typeof key !== 'string' || key.length > 128))
        failure();
      const out: Record<string, unknown> = {};
      for (const key of names as string[]) {
        if (Object.hasOwn(storageData, key)) out[key] = clone(storageData[key]);
        else if (
          keys &&
          !Array.isArray(keys) &&
          typeof keys === 'object' &&
          Object.hasOwn(keys, key)
        ) {
          const value = (keys as Record<string, unknown>)[key];
          if (JSON.stringify(value)?.length > 16384) failure();
          out[key] = clone(value);
        }
      }
      return out;
    },
    set: async (input?: unknown) => rejectedStorage(input),
    remove: async () => failure(),
    clear: async () => failure(),
  });
  interface Waiter {
    id: string;
    resolve: (value: null) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
  const activePermits = new Set<string>();
  const waiters: Waiter[] = [];
  const usedPermits = new Set<string>();
  const cancelQueue = () => {
    cancelEpoch++;
    for (const item of waiters.splice(0)) {
      clearTimeout(item.timer);
      item.reject(new Error('翻译队列已取消'));
    }
    activePermits.clear();
    for (const requestId of activeRequests)
      void options.host.cancel({ requestId }).catch(() => undefined);
  };
  const drain = () => {
    while (!disposed && activePermits.size < 4 && waiters.length) {
      const item = waiters.shift()!;
      clearTimeout(item.timer);
      activePermits.add(item.id);
      item.resolve(null);
    }
  };
  const permitId = (data: unknown): string => {
    if (
      !exact(data, ['key', 'limit', 'meta']) ||
      data.key !== serviceKey ||
      !Number.isInteger(data.limit) ||
      data.limit !== 4 ||
      !exact(data.meta, ['requestId', 'reason']) ||
      !identifier(data.meta.requestId) ||
      !['process-sentence-group', 'babelfast-stream-sentence-group'].includes(
        String(data.meta.reason),
      )
    )
      return failure();
    return data.meta.requestId;
  };
  const ticks: number[] = [];
  async function translateRequest(data: unknown): Promise<unknown> {
    const batch = protocol.parse(service, approved, data);
    const { paragraphs } = batch;
    if (activeRequests.size + inputRequests >= 4 || nextRequest >= 512) return failure();
    const requestId = 'client_' + ++nextRequest;
    const epoch = cancelEpoch;
    activeRequests.add(requestId);
    try {
      const result = await options.host.translate({
        requestId,
        ...batch,
      });
      if (
        disposed ||
        cancelEpoch !== epoch ||
        !result.ok ||
        result.translations.length !== paragraphs.length
      )
        return failure();
      return protocol.encode(service, result.translations, paragraphs);
    } catch {
      return failure();
    } finally {
      activeRequests.delete(requestId);
    }
  }
  async function method(name: unknown, data: unknown): Promise<unknown> {
    if (disposed || ++totalCalls > 4096) failure();
    switch (name) {
      case 'getConfig':
        return options.getControlledConfig(options.documentUrl, clone(userConfig));
      case 'getUserConfig':
        return clone(userConfig);
      case 'fetch':
        return translateRequest(data);
      case 'detectLanguage':
        return approved.sourceLanguage;
      case 'getBuiltInI18nLocales':
        if (!options.builtInLocales) return failure();
        return clone(options.builtInLocales);
      case 'queryAllTermsMeta':
        return glossary.terms.map((term) => {
          const meta = { ...term };
          delete meta.glossaries;
          return clone(meta);
        });
      case 'queryTerms':
        if (typeof data !== 'string' || !/^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(data))
          return failure();
        return clone(glossary.terms.find((term) => term.id === data) ?? null);
      case 'queryParagraphCache':
        return null;
      case 'getPageStatus':
        return pageStatus;
      case 'setPageStatus':
        if (!['Original', 'Translated', 'Translating'].includes(String(data))) return failure();
        pageStatus = String(data);
        return null;
      case 'getDelay': {
        if (
          !exact(data, ['key', 'options']) ||
          data.key !== serviceKey ||
          !exact(data.options, ['limit', 'interval']) ||
          !Number.isInteger(data.options.limit) ||
          Number(data.options.limit) < 1 ||
          Number(data.options.limit) > 100 ||
          !Number.isInteger(data.options.interval) ||
          Number(data.options.interval) < 0 ||
          Number(data.options.interval) > 60000
        )
          return failure();
        const limit = Number(data.options.limit);
        while (ticks.length > limit) ticks.shift();
        const now = Date.now();
        const time =
          ticks.length < limit
            ? now
            : Math.max(now, ticks.shift()! + Number(data.options.interval));
        ticks.push(time);
        return time - now;
      }
      case 'acquirePermit': {
        const id = permitId(data);
        if (usedPermits.has(id) || usedPermits.size >= 512 || waiters.length >= 32)
          return failure();
        usedPermits.add(id);
        if (activePermits.size < 4) {
          activePermits.add(id);
          return null;
        }
        return new Promise<null>((resolve, reject) => {
          const waiter: Waiter = {
            id,
            resolve,
            reject,
            timer: setTimeout(() => {
              const index = waiters.indexOf(waiter);
              if (index >= 0) waiters.splice(index, 1);
              reject(new Error('翻译队列等待超时'));
            }, 30000),
          };
          waiters.push(waiter);
        });
      }
      case 'releasePermit': {
        const id = permitId(data);
        if (!activePermits.delete(id)) return failure();
        drain();
        return null;
      }
      case 'clearTranslateQueue':
        // Uc in the pinned client clears its current engine with no service key.
        // This facade owns exactly one frozen service; never interpret omission as global access.
        if (
          !(exact(data, ['key'], ['meta']) && data.key === serviceKey) &&
          !(
            exact(data, ['meta'], ['key']) &&
            data.key === undefined &&
            exact(data.meta, ['reason']) &&
            data.meta.reason === 'clean-engine-ctx'
          )
        )
          return failure();
        cancelQueue();
        return null;
      case 'content_ready':
        return null;
      default:
        return rejectedMethod(name);
    }
  }
  const browser = Object.freeze({
    runtime: Object.freeze({
      id: 'aibrowse-fixed-client-1-34-4',
      getManifest: () => clone(options.manifest),
      getURL: () => failure(),
      onMessage: event(listeners),
      sendMessage: async (input: unknown) => {
        if (
          !exact(input, ['from', 'to', 'payload']) ||
          typeof input.from !== 'string' ||
          !input.from.startsWith('content:') ||
          input.to !== 'background:main' ||
          !exact(input.payload, ['method'], ['data', '__imtMeta'])
        )
          return failure();
        return { ok: true, data: await method(input.payload.method, input.payload.data) };
      },
    }),
    storage: Object.freeze({
      local: readonlyArea,
      sync: readonlyArea,
      session: readonlyArea,
      onChanged: event(changes),
    }),
    i18n: Object.freeze({
      getUILanguage: () => approved.interfaceLanguage,
      getAcceptLanguages: async () => [approved.interfaceLanguage],
      getMessage: () => failure(),
    }),
  });
  const pendingDispatches = new Set<() => void>();
  const dispatch = (name: string, data: unknown = {}) => {
    if (
      !['getPageStatus', 'translatePage', 'restorePage', 'switchTranslationMode'].includes(name) ||
      disposed ||
      pendingDispatches.size >= 32
    )
      return Promise.reject(new Error('内容命令未授权'));
    return new Promise<unknown>((resolve, reject) => {
      let claimed = false;
      let settled = false;
      const finish = (error?: string, value?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingDispatches.delete(abort);
        if (error) reject(new Error(error));
        else resolve(value);
      };
      const abort = () => finish('内容命令已撤销');
      const timer = setTimeout(() => finish('内容命令未响应'), 10000);
      pendingDispatches.add(abort);
      const reply = (value: unknown) => {
        if (disposed) abort();
        else finish(undefined, value);
      };
      try {
        for (const listener of listeners) {
          if (
            listener(
              { from: 'popup:main_sync', to: 'content:main', payload: { method: name, data } },
              { frameId: 0 },
              reply,
            ) === true
          )
            claimed = true;
        }
        if (!claimed) {
          finish('原内容模块尚未就绪');
        }
      } catch {
        finish('内容命令失败');
      }
    });
  };
  return Object.freeze({
    browser,
    dispatch,
    savePanelEntry,
    inputTransport,
    hoverTransport,
    selectionTransport,
    acquireSubtitleRequest: acquireInteraction,
    readSelectionService: () => (disposed ? undefined : selectionService),
    readInputTarget: () =>
      disposed ? undefined : ((userConfig.inputTargetLanguage as string | undefined) ?? 'en'),
    readPanelEntry: () => (disposed ? undefined : panelEntry),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      inputTransport.dispose();
      hoverTransport.dispose();
      selectionTransport.dispose();
      for (const abort of pendingDispatches) abort();
      cancelQueue();
      listeners.clear();
      changes.clear();
    },
  });
}

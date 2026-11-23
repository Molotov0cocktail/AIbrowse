import type { ClientSettingsSnapshot, TranslationClientSettings } from './client-settings';
import { createClientBackgroundPolicy } from './client-background-policy';
import { uiRejectionLabel, uiStorageRejectionLabel } from './ui-rejection-label';
import {
  UI_GLOSSARY_METHODS,
  parseUiGlossaryFileRequest,
  type UiGlossaryMethod,
  type UiGlossaryFileRequest,
} from './ui-glossary-policy';
import type { GlossaryFileResult } from './glossary-files';
import type { LocalBackupResult } from './local-backup-service';
import {
  createUiSideFacade,
  parseSideLastTranslate,
  SIDE_MODEL_LANGUAGES,
  type UiSidePort,
} from './ui-side-facade';
import { exactTranslationRecord as exact } from './text-protocol';
import { copyUiSettingsPatch } from './ui-settings-copy';
import {
  parseUiDeviceSettings,
  projectUiDeviceSettings,
  type UiDeviceSettingClaim,
} from './ui-device-settings';
import {
  CLIENT_INTERACTION_SETTING_KEYS,
  mergeClientInteractionSettings,
} from './client-interaction-settings';
import {
  parseUiServiceSelections,
  pickClientInteractionSettings,
  projectUiInteractionServices,
} from './ui-interaction-settings';
export interface TranslationUiSnapshot {
  settings: ClientSettingsSnapshot;
  target: { id: number; url: string; title: string };
}
export interface TranslationUiPort extends UiSidePort {
  read(): Promise<TranslationUiSnapshot>;
  save(revision: number, values: TranslationClientSettings): Promise<ClientSettingsSnapshot>;
  command(method: string, data: unknown): Promise<unknown>;
  glossary?(method: UiGlossaryMethod, data: unknown): Promise<unknown>;
  glossaryFile?(request: UiGlossaryFileRequest): Promise<GlossaryFileResult>;
  byokState?(): Promise<{ hasKey: boolean }>;
  localBackup?(request: unknown): Promise<LocalBackupResult>;
  sideLifecycle?(): Promise<boolean>;
  hasGesture(): boolean;
  consumeDeviceSetting?(value: boolean): UiDeviceSettingClaim | null;
  report(message: string): void;
}
/** Original UI compatibility only; host methods are fixed and never expose arbitrary IPC. */
export function createTranslationUiFacade(port: TranslationUiPort) {
  const side = createUiSideFacade(port);
  let lastTranslate: Record<string, unknown> | null = null;
  let openingSide: Promise<unknown> | null = null;
  let lifecycleStarted = false;
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const fail = (code = 'unsupported'): never => {
    port.report('此原版控件尚未接入安全宿主，操作未保存。');
    throw new Error('原版控件暂不支持此操作：' + code);
  };
  const allowed = [
    'sourceLanguage',
    'targetLanguage',
    'interfaceLanguage',
    'translationMode',
    'translationPosition',
    'translationTheme',
    'pcFloatBall',
  ];
  let snapshot: TranslationUiSnapshot | null = null;
  let snapshotEpoch = 0;
  const cachedSnapshot = (): TranslationUiSnapshot | null => snapshot;
  const load = async (): Promise<TranslationUiSnapshot> => {
    if (snapshot) return snapshot;
    const epoch = snapshotEpoch;
    const value = await port.read();
    if (epoch !== snapshotEpoch) return load();
    const cached = cachedSnapshot();
    if (cached && cached.settings.revision > value.settings.revision) return cached;
    snapshot = value;
    return value;
  };
  const adopt = async (
    value: TranslationUiSnapshot,
    epoch: number,
  ): Promise<TranslationUiSnapshot> => {
    if (epoch !== snapshotEpoch) return load();
    if (snapshot && snapshot.settings.revision > value.settings.revision) return snapshot;
    snapshot = value;
    return value;
  };
  type Service = 'google' | 'bing' | 'aibrowse-model';
  const serviceOf = (value: unknown): Service | null =>
    value === 'custom1'
      ? 'aibrowse-model'
      : value === 'google' || value === 'google-free'
        ? 'google'
        : value === 'bing' || value === 'bing-free'
          ? 'bing'
          : null;
  const serviceId = (service: Service) =>
    service === 'aibrowse-model' ? 'custom1' : service + '-free';
  interface ServiceFence {
    service: Service;
    started: boolean;
    failed: boolean;
    revision: number;
    promise: Promise<void>;
    finish(revision: number): void;
    reject(): void;
  }
  let serviceFence: ServiceFence | null = null;
  let serviceBlocked = false;
  const beginService = (service: Service) => {
    serviceFence?.reject();
    let resolve!: () => void, reject!: (error: Error) => void;
    const promise = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    // Original UI consumes the update and save promises separately.
    void promise.catch(() => undefined);
    const fence: ServiceFence = {
      service,
      started: false,
      failed: false,
      revision: -1,
      promise,
      finish(revision) {
        clearTimeout(timer);
        if (fence.failed) return;
        fence.revision = revision;
        resolve();
      },
      reject() {
        clearTimeout(timer);
        fence.failed = true;
        if (serviceFence === fence) serviceBlocked = true;
        reject(new Error('翻译服务设置未完成'));
      },
    };
    serviceFence = fence;
    serviceBlocked = false;
    const timer = setTimeout(() => fence.reject(), 1500);
    return fence;
  };
  const ensureService = async () => {
    const epoch = snapshotEpoch;
    if (serviceBlocked) return fail('service-uncommitted');
    const fence = serviceFence;
    if (!fence) return;
    await fence.promise;
    const current = await adopt(await port.read(), epoch);
    if (
      serviceBlocked ||
      serviceFence !== fence ||
      fence.failed ||
      (current.settings.values.service ?? 'aibrowse-model') !== fence.service ||
      current.settings.revision < fence.revision
    )
      return fail('service-changed');
  };
  type Listener = (message: unknown, sender: unknown, reply: (result: unknown) => void) => unknown;
  const listeners = new Set<Listener>();
  const changes = new Set<(value: unknown, area: string) => void>();
  const event = <T>(set: Set<T>) => ({
    addListener: (fn: T) => {
      if (set.size >= 64) fail();
      set.add(fn);
    },
    removeListener: (fn: T) => set.delete(fn),
    hasListener: (fn: T) => set.has(fn),
  });
  const config = async () => {
    const s = await load();
    const interactionServices = projectUiInteractionServices(s.settings.values);
    const userSettings = clone(s.settings.values);
    delete userSettings.confirmSupportMouse;
    return {
      ...userSettings,
      disableRuleUpdate: true,
      ...interactionServices.types,
      // Original custom registry is beta-gated; this UI preference grants no host capability.
      beta: true,
      translationService:
        (s.settings.values.service ?? 'aibrowse-model') === 'aibrowse-model'
          ? 'custom'
          : s.settings.values.service,
      userTranslationServices: {
        translationService: serviceId(s.settings.values.service ?? 'aibrowse-model'),
        ...interactionServices.ids,
      },
      translationServices: {
        ...(port.kind === 'side-panel'
          ? {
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
            }
          : {}),
        // Canonical IDs prevent the original settings writer from migrating legacy entries.
        'google-free': {
          type: 'google',
          group: 'free',
          isDeleted: false,
          visible: true,
          concurrencyLimit: 4,
          retry: 0,
          requestTimeout: 30000,
          maxTextGroupLengthPerRequest: 32,
          enableBrowserApi: true,
          publicKey: 'aibrowse-public-client',
        },
        'bing-free': {
          type: 'bing',
          group: 'free',
          isDeleted: false,
          visible: true,
          concurrencyLimit: 4,
          retry: 0,
          requestTimeout: 30000,
          maxTextGroupLengthPerRequest: 32,
        },
        custom1: {
          visible: true,
          enableRichTranslate: true,
          dualEnableRichTranslate: true,
          translationEnableRichTranslate: true,
          type: 'custom',
          group: 'custom',
          name: 'AIbrowse 模型服务',
          url: 'https://aibrowse-translation.invalid/text',
          langs:
            port.kind === 'side-panel'
              ? SIDE_MODEL_LANGUAGES
              : s.settings.values.sourceLanguage + ',' + s.settings.values.targetLanguage,
          concurrencyLimit: 4,
          maxTextGroupLengthPerRequest: 32,
          retry: 0,
          requestTimeout: 30000,
        },
      },
      cache: false,
      enableDefaultAlwaysTranslatedUrls: false,
      isChangedAlwaysTranslatedUrls: true,
    };
  };
  const floatingPatch = (patch: object): TranslationClientSettings['pcFloatBall'] => {
    if (![Object.prototype, null].includes(Object.getPrototypeOf(patch))) return fail('save-float');
    const property = Object.getOwnPropertyDescriptor(patch, 'pcFloatBall');
    if (!property?.enumerable || !('value' in property)) return fail('save-float');
    const field: unknown = property.value;
    const hasEntry = !!field && typeof field === 'object' && Object.hasOwn(field, 'sidePanelEntry');
    if (
      !exact(field, ['enable', ...(hasEntry ? ['sidePanelEntry'] : [])]) ||
      typeof field.enable !== 'boolean' ||
      (hasEntry && !['hidden', 'hover', 'pin'].includes(field.sidePanelEntry as string))
    )
      return fail('save-float');
    return {
      enable: field.enable,
      ...(hasEntry ? { sidePanelEntry: field.sidePanelEntry as 'hidden' | 'hover' | 'pin' } : {}),
    };
  };
  const saveOnce = async (input: unknown) => {
    if (!port.hasGesture()) return fail('save-gesture');
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('save-shape');
    const s = await load();
    const original = await config();
    const patch = input as Record<string, unknown>;
    const selections = parseUiServiceSelections(patch);
    if (Object.hasOwn(patch, 'updatedAt') || Object.hasOwn(patch, 'localUpdatedAt')) {
      if (
        typeof patch.updatedAt !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(patch.updatedAt) ||
        patch.localUpdatedAt !== patch.updatedAt
      )
        return fail('save-timestamps');
    }
    const values = {
      ...clone(s.settings.values),
      ...mergeClientInteractionSettings(
        pickClientInteractionSettings(s.settings.values),
        pickClientInteractionSettings({ ...patch, ...selections.interaction }),
      ),
    };
    for (const key of Reflect.ownKeys(patch)) {
      if (typeof key !== 'string') return fail();
      // Original remote-sync timestamps do not replace the host CAS revision.
      if (key === 'updatedAt' || key === 'localUpdatedAt') continue;
      if (key === 'userTranslationServices' || key === 'translationServiceChangedbyUserAt')
        continue;
      if (key === 'translationService') {
        if (!selections.page) return fail('save-service');
        values.service = selections.page;
        continue;
      }
      if (CLIENT_INTERACTION_SETTING_KEYS.some((field) => field === key)) continue;
      if (key === 'pcFloatBall') {
        values.pcFloatBall = { ...values.pcFloatBall, ...floatingPatch(patch) };
        continue;
      }
      if (!allowed.includes(key)) {
        if (
          !Object.hasOwn(original, key) ||
          JSON.stringify(patch[key]) !==
            JSON.stringify((original as unknown as Record<string, unknown>)[key])
        )
          return fail('save-field');
        continue;
      }
      (values as unknown as Record<string, unknown>)[key] = clone(patch[key]);
    }
    const epoch = snapshotEpoch;
    const saved = await port.save(s.settings.revision, values);
    await adopt({ ...s, settings: saved }, epoch);
    for (const fn of changes)
      fn({ fullLocalUserConfig: { oldValue: original, newValue: await config() } }, 'local');
    return await config();
  };
  const pendingSaves = new Map<string, Promise<Awaited<ReturnType<typeof saveOnce>>>>();
  const save = (input: unknown) => {
    if (!port.hasGesture())
      return Promise.reject(new Error('原版控件暂不支持此操作：save-gesture'));
    let patch: Record<string, unknown>;
    let key: string;
    try {
      patch = copyUiSettingsPatch(input);
      if (Object.hasOwn(patch, 'pcFloatBall')) floatingPatch(patch);
      key = JSON.stringify(patch);
    } catch (error) {
      serviceBlocked = true;
      return Promise.reject(error);
    }
    if (!key || key.length > 16384 || pendingSaves.size >= 8)
      return Promise.reject(new Error('设置操作超出预算'));
    const existing = pendingSaves.get(key);
    if (existing) return existing;
    let selected: Service | null;
    try {
      selected = parseUiServiceSelections(patch).page;
    } catch (error) {
      serviceBlocked = true;
      return Promise.reject(error);
    }
    const fence = selected
      ? serviceFence?.service === selected && !serviceFence.started && !serviceFence.failed
        ? serviceFence
        : beginService(selected)
      : null;
    if (fence) fence.started = true;
    const pending = saveOnce(patch)
      .then(
        (result) => {
          fence?.finish(snapshot!.settings.revision);
          return result;
        },
        (error: unknown) => {
          fence?.reject();
          throw error;
        },
      )
      .finally(() => pendingSaves.delete(key));
    pendingSaves.set(key, pending);
    return pending;
  };
  const area = {
    get: async (keys: unknown) => {
      if (
        keys === 'termsLastSyncTimestamp' ||
        (Array.isArray(keys) && keys.length === 1 && keys[0] === 'termsLastSyncTimestamp')
      ) {
        if (!port.glossary) return fail('terms-unavailable');
        return { termsLastSyncTimestamp: await port.glossary('readTermsTimestamp', {}) };
      }
      const data: Record<string, unknown> = {
        fullLocalUserConfig: await config(),
        localConfig: projectUiDeviceSettings((await load()).settings.values),
        ...(port.kind === 'side-panel' && lastTranslate
          ? { lastTranslate: clone(lastTranslate) }
          : {}),
      };
      if (keys === null) return data;
      const names =
        typeof keys === 'string'
          ? [keys]
          : Array.isArray(keys)
            ? keys
            : keys && typeof keys === 'object'
              ? Object.keys(keys)
              : [];
      const out: Record<string, unknown> = {};
      for (const key of names) {
        if (typeof key !== 'string') return fail();
        if (Object.hasOwn(data, key)) out[key] = data[key];
        else if (keys && typeof keys === 'object' && !Array.isArray(keys))
          out[key] = (keys as Record<string, unknown>)[key];
      }
      return out;
    },
    set: async (input: unknown) => {
      if (exact(input, ['localConfig'])) {
        const selection = parseUiDeviceSettings(input.localConfig);
        if (!selection || port.kind !== 'options' || !port.hasGesture())
          return fail('device-settings');
        // Consume synchronously: the fixed Kd/Ca/Oo chain reaches storage in the native change stack.
        const claim = port.consumeDeviceSetting?.(selection.confirmSupportMouse);
        if (!claim) return fail('device-event');
        try {
          const s = await load();
          const previous = projectUiDeviceSettings(s.settings.values);
          if (!claim() || !port.hasGesture()) return fail('device-retired');
          const epoch = snapshotEpoch;
          const saved = await port.save(s.settings.revision, {
            ...clone(s.settings.values),
            ...selection,
          });
          const accepted = await adopt({ ...s, settings: saved }, epoch);
          for (const fn of changes) {
            try {
              fn(
                {
                  localConfig: {
                    oldValue: previous,
                    newValue: projectUiDeviceSettings(accepted.settings.values),
                  },
                },
                'local',
              );
            } catch {
              /* A listener cannot undo a committed CAS save. */
            }
          }
          return;
        } finally {
          claim.dispose();
        }
      }
      if (exact(input, ['lastTranslate'])) {
        const selection = parseSideLastTranslate(input.lastTranslate);
        if (port.kind !== 'side-panel' || !selection) return fail('side-selection');
        lastTranslate = selection;
        return;
      }
      if (
        input &&
        typeof input === 'object' &&
        !Array.isArray(input) &&
        Reflect.ownKeys(input).length === 1 &&
        'termsLastSyncTimestamp' in input
      ) {
        if (!port.glossary || !port.hasGesture()) return fail('terms-unavailable');
        const value = await port.glossary('notifyTermsChanged', input.termsLastSyncTimestamp);
        for (const fn of changes) fn({ termsLastSyncTimestamp: { newValue: value } }, 'local');
        return;
      }
      if (
        !input ||
        typeof input !== 'object' ||
        Reflect.ownKeys(input).length !== 1 ||
        !('fullLocalUserConfig' in input)
      )
        return fail(uiStorageRejectionLabel('set', input));
      await save(input.fullLocalUserConfig);
    },
    remove: async (input?: unknown) => fail(uiStorageRejectionLabel('remove', input)),
    clear: async () => fail(uiStorageRejectionLabel('clear', undefined)),
  };
  const content = async (method: unknown, data: unknown) => {
    if (method === 'getSidePanelViewportSnapshot') {
      if ((port.kind ?? 'popup') !== 'popup' || !exact(data ?? {}, [])) return fail('side-state');
      // The original caller treats this as an opaque value. Report owned-view state, not fake viewport geometry.
      return {
        kind: 'aibrowse-owned-side',
        open: (await port.command('isSidePanelOpen', {})) === true,
      };
    }
    if (method === 'isNativeSidePanelVisible') {
      if (
        (port.kind ?? 'popup') !== 'popup' ||
        !exact(data, ['before']) ||
        !exact(data.before, ['kind', 'open']) ||
        data.before.kind !== 'aibrowse-owned-side' ||
        typeof data.before.open !== 'boolean'
      )
        return fail('side-state');
      return (await port.command('isSidePanelOpen', {})) === true;
    }
    // Host readiness means commands are available; module activation remains click-driven.
    if (method === 'content_ready') {
      await port.command('getPageStatus', {});
      return (await load()).target.url;
    }
    if (method === 'getPageStatus') return port.command('getPageStatus', {});
    if (method === 'getCurrentPageLanguage') return (await load()).settings.values.sourceLanguage;
    if (method === 'getAIContextInfo') return { used: false };
    if (method === 'getFreeModelDominantSponsor') return null;
    if (method === 'getSubtitleCapabilitySnapshot') return { supported: false };
    if (method === 'updateTranslationService') {
      const selected =
        data &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        Reflect.ownKeys(data).every((key) => key === 'translationService' || key === 'trigger') &&
        (!('trigger' in data) || data.trigger === 'popup') &&
        Object.hasOwn(data, 'translationService') &&
        'translationService' in data
          ? serviceOf(data.translationService)
          : null;
      if (!port.hasGesture() || !selected) {
        serviceBlocked = true;
        return fail('service-update');
      }
      const fence =
        serviceFence?.service === selected && !serviceFence.failed
          ? serviceFence
          : beginService(selected);
      const current = await load();
      if (
        !fence.started &&
        pendingSaves.size === 0 &&
        (current.settings.values.service ?? 'aibrowse-model') === selected
      )
        fence.finish(current.settings.revision);
      await ensureService();
      return true;
    }
    if (
      ['translatePage', 'restorePage', 'switchTranslationMode', 'toggleTranslatePage'].includes(
        String(method),
      )
    ) {
      if (!port.hasGesture()) return fail();
      const raw = data ?? {};
      if (
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        Reflect.ownKeys(raw).some(
          (k) => typeof k !== 'string' || !['trigger', 'startedAt', 'mode'].includes(k),
        )
      )
        return fail();
      const record = raw as Record<string, unknown>;
      if (method === 'switchTranslationMode') {
        if (!['dual', 'translation'].includes(String(record.mode))) return fail();
        await ensureService();
        return port.command(method, { mode: record.mode });
      }
      if (Object.hasOwn(record, 'mode')) return fail();
      if (method === 'toggleTranslatePage') {
        const status = await port.command('getPageStatus', {});
        if (!port.hasGesture() || !['Original', 'Translated', 'Error'].includes(String(status)))
          return fail();
        if (status === 'Original') await ensureService();
        return port.command(status === 'Original' ? 'translatePage' : 'restorePage', {});
      }
      if (method === 'translatePage') await ensureService();
      return port.command(String(method), {});
    }
    return fail(uiRejectionLabel('content', method));
  };
  const send = async (input: unknown) => {
    if (!input || typeof input !== 'object') return fail();
    const message = input as {
      to?: unknown;
      payload?: { method?: unknown; data?: unknown };
      __messagerBacklogControl?: unknown;
    };
    if (message.__messagerBacklogControl === true) return { ok: true };
    const method = message.payload?.method;
    let result: unknown;
    if (method === 'byokState') {
      if (port.kind !== 'options' || !port.byokState || !exact(message.payload?.data, []))
        return fail('byok-state');
      result = await port.byokState();
    } else if (method === 'sideTextBegin') result = await side.begin(message.payload?.data);
    else if (method === 'sideTextFetch') result = await side.fetch(message.payload?.data);
    else if (method === 'sideTextCancel') result = await side.cancel(message.payload?.data);
    else if (['getDelay', 'acquirePermit', 'releasePermit'].includes(String(method)))
      result = await side.scheduler(String(method), message.payload?.data);
    else if (method === 'toggleSidePanel' || method === 'openSidePanelTab') {
      const data = message.payload?.data;
      const optionalWindow = !!data && typeof data === 'object' && Object.hasOwn(data, 'windowId');
      const sourceDescriptor =
        data && typeof data === 'object'
          ? Object.getOwnPropertyDescriptor(data, 'source')
          : undefined;
      const defaultTextEntry =
        !!data &&
        typeof data === 'object' &&
        !!sourceDescriptor &&
        'value' in sourceDescriptor &&
        sourceDescriptor.value === 'popup_more_settings' &&
        !Object.hasOwn(data, 'targetTab');
      if (
        (port.kind ?? 'popup') !== 'popup' ||
        !port.hasGesture() ||
        (method === 'toggleSidePanel'
          ? !exact(data, [
              'open',
              'source',
              ...(defaultTextEntry ? [] : ['targetTab']),
              ...(optionalWindow ? ['windowId'] : []),
            ]) ||
            data.open !== true ||
            (!defaultTextEntry && data.targetTab !== 'text') ||
            typeof data.source !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,80}$/.test(data.source) ||
            (data.windowId !== undefined &&
              (!Number.isSafeInteger(data.windowId) || Number(data.windowId) < 0))
          : !exact(data, ['trigger', 'openOnly', 'targetTab']) ||
            data.trigger !== 'popup' ||
            data.openOnly !== true ||
            data.targetTab !== 'text')
      )
        return fail('side-open');
      {
        const pending =
          openingSide ??
          (openingSide = port
            .command('openSidePanel', {})
            .then((value) => {
              if (value !== true) return fail('side-open');
              return true;
            })
            .finally(() => {
              openingSide = null;
            }));
        result = await pending;
      }
    } else if (method === 'getUserConfig') result = await config();
    else if (method === 'openOptionsPage') {
      const data = message.payload?.data;
      if (
        !port.hasGesture() ||
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        Reflect.ownKeys(data).length !== 2 ||
        !('newTab' in data) ||
        typeof data.newTab !== 'boolean' ||
        !('pageRoute' in data) ||
        data.pageRoute !== ''
      )
        return fail();
      result = await port.command('openOptions', {});
    } else if (method === 'setUserConfig') result = await save(message.payload?.data);
    else if (method === 'localBackup') {
      if (port.kind !== 'options' || !port.localBackup) return fail('local-backup');
      const saved = await port.localBackup(message.payload?.data);
      result = saved;
      if (
        saved.status === 'committed' ||
        (saved.status === 'operation' && saved.outcome === 'committed')
      ) {
        snapshotEpoch++;
        snapshot = null;
        try {
          const current = await config();
          for (const fn of changes) {
            try {
              fn({ fullLocalUserConfig: { newValue: current } }, 'local');
            } catch {
              // State refresh cannot reverse an already committed local operation.
            }
          }
        } catch {
          snapshot = null;
          // A later read can refresh the UI; the canonical receipt remains successful.
        }
      }
    } else if (method === 'glossaryFile') {
      const request = parseUiGlossaryFileRequest(message.payload?.data);
      if (!request || !port.glossaryFile || !port.hasGesture()) return fail('terms-file');
      const saved = await port.glossaryFile(request);
      if (saved.status === 'saved')
        for (const fn of changes) {
          try {
            fn({ termsLastSyncTimestamp: { newValue: saved.term.lastUserOpTime } }, 'local');
          } catch {
            // A listener cannot turn an already committed file save into a failure.
          }
        }
      result = saved;
    } else if (
      typeof method === 'string' &&
      UI_GLOSSARY_METHODS.slice(0, 5).some((name) => name === method)
    ) {
      if (!port.glossary) return fail('terms-unavailable');
      result = await port.glossary(method as UiGlossaryMethod, message.payload?.data ?? {});
    } else if (method === 'getAdvanceConditionInfo') {
      const data = message.payload?.data;
      if (data !== undefined && !exact(data, [])) return fail('condition-shape');
      result = createClientBackgroundPolicy().conditions(await config());
    } else if (method === 'isOpenSidePanel')
      result = (await port.command('isSidePanelOpen', {})) === true;
    else if (method === 'detectLanguage' && port.kind === 'side-panel') {
      const data = message.payload?.data;
      if (typeof data !== 'string' || data.length > 65536) return fail('side-detect');
      result = 'auto';
    } else if (method === 'getSubtitleCapabilitySnapshot') result = { supported: false };
    else return fail(uiRejectionLabel('send', method));
    return { ok: true, data: result };
  };
  const tabs = {
    query: async () => {
      const target = (await load()).target;
      return [{ ...target, active: true, status: 'complete' }];
    },
    get: async (id: number) => {
      const target = (await load()).target;
      if (id !== target.id) return fail();
      return { ...target, active: true, status: 'complete' };
    },
    sendMessage: async (id: number, input: unknown) => {
      const target = (await load()).target;
      if (id !== target.id || !input || typeof input !== 'object') return fail();
      if ('__messagerBacklogControl' in input) return { ok: true };
      const p = 'payload' in input ? input.payload : null;
      if (!p || typeof p !== 'object' || !('method' in p)) return fail();
      return { ok: true, data: await content(p.method, 'data' in p ? p.data : undefined) };
    },
    onActivated: event(new Set<Listener>()),
    onUpdated: event(new Set<Listener>()),
  };
  const nonLocalArea = {
    ...area,
    set: async (input: unknown) => {
      if (input && typeof input === 'object' && Object.hasOwn(input, 'localConfig'))
        return fail('device-area');
      return area.set(input);
    },
  };
  const browser = {
    runtime: {
      id: 'aibrowse-fixed-client-1-34-4',
      getManifest: () => ({ manifest_version: 3, version: '1.34.4', name: '沉浸式翻译' }),
      getURL: (name: string) => {
        if (
          typeof name !== 'string' ||
          name.includes('..') ||
          name.includes(':') ||
          name.startsWith('/') ||
          name.includes('\\')
        )
          return fail();
        return 'aibrowse-translation-ui://client/' + name;
      },
      sendMessage: send,
      connect: (input: unknown) => {
        if (
          port.kind !== 'side-panel' ||
          !port.sideLifecycle ||
          !exact(input, ['name']) ||
          input.name !== 'side_panel_life_cycle'
        )
          return fail('side-lifecycle');
        if (!lifecycleStarted) {
          lifecycleStarted = true;
          void port.sideLifecycle().catch(() => port.report('侧栏生命周期已失效。'));
        }
        return Object.freeze({});
      },
      onMessage: event(listeners),
      openOptionsPage: () => {
        if (!port.hasGesture()) return fail();
        return port.command('openOptions', {});
      },
    },
    storage: { local: area, sync: nonLocalArea, session: nonLocalArea, onChanged: event(changes) },
    tabs,
    i18n: {
      getUILanguage: () => 'zh-CN',
      getAcceptLanguages: async () => ['zh-CN'],
      getMessage: (name: string) => name,
    },
  };
  return { browser };
}

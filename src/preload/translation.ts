/// <reference lib="dom" />
import { contextBridge, ipcRenderer, webFrame } from 'electron';
import {
  DOCUMENT_GUARD_READ_SCRIPT,
  TRANSLATION_WORLD_ID,
} from '../main/translation/document-bootstrap';
import type { TranslationReply } from '../main/translation/text-runtime';
import { exactTranslationRecord } from '../main/translation/text-protocol';
import {
  isFloatingSideEntry,
  parseFloatingSideEntryResult,
  type FloatingSideEntryResult,
} from '../shared/types/translation-settings';
import {
  parseTranslationTermReferences,
  type TranslationTermReference,
} from '../shared/translation-glossary';
import {
  parseTranslationInputBegin,
  parseTranslationInputCancel,
  parseTranslationInputGrant,
  parseTranslationInputOperation,
  parseTranslationInputTargetCommit,
  parseTranslationInputTargetResult,
  type TranslationInputOperation,
} from '../shared/types/translation-input';
import {
  parseTranslationHoverBegin,
  parseTranslationHoverCancel,
  parseTranslationHoverGrant,
  parseTranslationHoverOperation,
  type TranslationHoverOperation,
} from '../shared/types/translation-hover';

import {
  parseTranslationSelectionBegin,
  parseTranslationSelectionCancel,
  parseTranslationSelectionGrant,
  parseTranslationSelectionOperation,
  parseTranslationSelectionServiceCommit,
  parseTranslationSelectionServiceResult,
  type TranslationSelectionOperation,
} from '../shared/types/translation-selection';
import {
  parseTranslationSubtitleBegin,
  parseTranslationSubtitleCancel,
  parseTranslationSubtitleGrant,
  parseTranslationSubtitleOperation,
  type TranslationSubtitleOperation,
} from '../shared/types/translation-subtitle';
const CHANNELS = Object.freeze({
  authorize: 'translation-content:authorize',
  ready: 'translation-content:ready',
  translate: 'translation-content:translate',
  cancel: 'translation-content:cancel',
  openOptions: 'translation-content:open-options',
  queryPanel: 'translation-content:query-panel',
  setPanel: 'translation-content:set-panel',
  setPanelEntry: 'translation-content:set-panel-entry',
  readGuide: 'translation-content:read-guide',
  dismissGuide: 'translation-content:dismiss-guide',
  beginInput: 'translation-content:begin-input',
  cancelInput: 'translation-content:cancel-input',
  beginHover: 'translation-content:begin-hover',
  cancelHover: 'translation-content:cancel-hover',
  beginSelection: 'translation-content:begin-selection',
  cancelSelection: 'translation-content:cancel-selection',
  beginSubtitle: 'translation-content:begin-subtitle',
  cancelSubtitle: 'translation-content:cancel-subtitle',
  commitSelectionService: 'translation-content:commit-selection-service',
  commitInputTarget: 'translation-content:commit-input-target',
});
export const TRANSLATION_HOST_NAME = '__aibrowseTranslationHost';
interface PreloadPort {
  getDocument(): object;
  readNonce(): Promise<unknown>;
  invoke(channel: string, payload: unknown): Promise<unknown>;
  readonly mainFrame: boolean;
}
interface TextInput {
  requestId: string;
  sourceLanguage: string;
  targetLanguage: string;
  paragraphs: { id: string; text: string }[];
  termRefs?: readonly TranslationTermReference[];
  inputOperation?: TranslationInputOperation;
  hoverOperation?: TranslationHoverOperation;
  selectionOperation?: TranslationSelectionOperation;
  subtitleOperation?: TranslationSubtitleOperation;
}
interface Authorization {
  leaseId: string;
  nonce: string;
}
const ownKeys = Reflect.ownKeys.bind(Reflect);
const hasOwn = Object.hasOwn.bind(Object);
const isArray = Array.isArray.bind(Array);
const freeze = Object.freeze.bind(Object);
const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !isArray(value) &&
  ownKeys(value).length === keys.length &&
  keys.every((key) => hasOwn(value, key));
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const language = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);
const denied = (): TranslationReply => ({ ok: false, code: 'denied' });
function parseInput(input: unknown): TextInput | null {
  if (
    !exactTranslationRecord(input, [
      'requestId',
      'sourceLanguage',
      'targetLanguage',
      'paragraphs',
      ...(input && typeof input === 'object' && hasOwn(input, 'termRefs') ? ['termRefs'] : []),
      ...(input && typeof input === 'object' && hasOwn(input, 'inputOperation')
        ? ['inputOperation']
        : []),
      ...(input && typeof input === 'object' && hasOwn(input, 'hoverOperation')
        ? ['hoverOperation']
        : []),
      ...(input && typeof input === 'object' && hasOwn(input, 'selectionOperation')
        ? ['selectionOperation']
        : []),
      ...(input && typeof input === 'object' && hasOwn(input, 'subtitleOperation')
        ? ['subtitleOperation']
        : []),
    ]) ||
    !id(input.requestId) ||
    !language(input.sourceLanguage) ||
    !language(input.targetLanguage) ||
    input.targetLanguage === 'auto' ||
    !isArray(input.paragraphs) ||
    Object.getPrototypeOf(input.paragraphs) !== Array.prototype ||
    input.paragraphs.length < 1 ||
    input.paragraphs.length > 32 ||
    ownKeys(input.paragraphs).length !== input.paragraphs.length + 1
  )
    return null;
  const paragraphs: { id: string; text: string }[] = [];
  const termRefs = hasOwn(input, 'termRefs')
    ? parseTranslationTermReferences(input.termRefs)
    : undefined;
  if (termRefs === null) return null;
  const inputOperation = hasOwn(input, 'inputOperation')
    ? parseTranslationInputOperation(input.inputOperation)
    : undefined;
  const hoverOperation = hasOwn(input, 'hoverOperation')
    ? parseTranslationHoverOperation(input.hoverOperation)
    : undefined;
  const selectionOperation = hasOwn(input, 'selectionOperation')
    ? parseTranslationSelectionOperation(input.selectionOperation)
    : undefined;
  const subtitleOperation = hasOwn(input, 'subtitleOperation')
    ? parseTranslationSubtitleOperation(input.subtitleOperation)
    : undefined;
  if (
    inputOperation === null ||
    hoverOperation === null ||
    selectionOperation === null ||
    subtitleOperation === null ||
    [inputOperation, hoverOperation, selectionOperation, subtitleOperation].filter(Boolean).length >
      1 ||
    (subtitleOperation !== undefined && hasOwn(input, 'termRefs'))
  )
    return null;
  const seen = new Set<string>();
  let size = 0;
  for (let index = 0; index < input.paragraphs.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(input.paragraphs, String(index));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return null;
    const item: unknown = descriptor.value;
    if (
      !exactTranslationRecord(item, ['id', 'text']) ||
      !id(item.id) ||
      seen.has(item.id) ||
      typeof item.text !== 'string' ||
      !item.text.length ||
      item.text.length > 8192
    )
      return null;
    size += item.text.length;
    if (size > 65536) return null;
    seen.add(item.id);
    paragraphs.push({ id: item.id, text: item.text });
  }
  return {
    requestId: input.requestId,
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    paragraphs,
    ...(termRefs === undefined ? {} : { termRefs }),
    ...(inputOperation === undefined ? {} : { inputOperation }),
    ...(hoverOperation === undefined ? {} : { hoverOperation }),
    ...(selectionOperation === undefined ? {} : { selectionOperation }),
    ...(subtitleOperation === undefined ? {} : { subtitleOperation }),
  };
}
function parseReply(value: unknown, input: TextInput): TranslationReply {
  if (
    exact(value, ['ok', 'code']) &&
    value.ok === false &&
    typeof value.code === 'string' &&
    ['denied', 'budget', 'cancelled', 'timeout', 'service-error'].includes(value.code)
  )
    return {
      ok: false,
      code: value.code as 'denied' | 'budget' | 'cancelled' | 'timeout' | 'service-error',
    };
  if (
    !exact(value, ['ok', 'translations']) ||
    value.ok !== true ||
    !isArray(value.translations) ||
    value.translations.length !== input.paragraphs.length
  )
    return denied();
  const translations: { id: string; text: string }[] = [];
  let size = 0;
  for (let i = 0; i < value.translations.length; i++) {
    const item: unknown = value.translations[i];
    if (
      !exact(item, ['id', 'text']) ||
      item.id !== input.paragraphs[i]!.id ||
      typeof item.text !== 'string' ||
      !item.text.length ||
      item.text.length > 32768
    )
      return denied();
    size += item.text.length;
    if (size > 262144) return denied();
    translations.push({ id: input.paragraphs[i]!.id, text: item.text });
  }
  return { ok: true, translations };
}
/** Private preload state; only `api` is bridged, exclusively into world 2417. */
export function createTranslationPreloadController(port: PreloadPort) {
  const doc = port.getDocument();
  let alive = port.mainFrame;
  let epoch = 0;
  let current: Authorization | null = null;
  let pendingId: string | null = null;
  const lifetimes = new Set<{ revoke: () => unknown; released: boolean }>();
  const invalidate = () => {
    epoch++;
    current = null;
    pendingId = null;
    for (const lifetime of lifetimes) {
      lifetimes.delete(lifetime);
      lifetime.released = true;
      try {
        void Promise.resolve(lifetime.revoke()).catch(() => undefined);
      } catch {
        /* A retired client cannot block other lifetime notifications. */
      }
    }
  };
  const sameDocument = () => alive && port.getDocument() === doc;
  const verify = async (auth: Authorization, version: number) =>
    sameDocument() &&
    current === auth &&
    epoch === version &&
    (await port.readNonce()) === auth.nonce &&
    sameDocument() &&
    current === auth &&
    epoch === version;
  const onAuthorization = async (input: unknown): Promise<void> => {
    let handlingEpoch = epoch;
    try {
      if (!sameDocument()) return;
      if (
        exact(input, ['type', 'leaseId']) &&
        input.type === 'revoke' &&
        typeof input.leaseId === 'string'
      ) {
        if (current?.leaseId === input.leaseId || pendingId === input.leaseId) invalidate();
        return;
      }
      if (
        !exact(input, ['type', 'leaseId', 'nonce']) ||
        input.type !== 'grant' ||
        typeof input.leaseId !== 'string' ||
        input.leaseId.length < 1 ||
        input.leaseId.length > 160 ||
        typeof input.nonce !== 'string' ||
        !/^[a-f0-9]{32}$/.test(input.nonce)
      )
        return;
      invalidate();
      const version = epoch;
      handlingEpoch = version;
      pendingId = input.leaseId;
      const auth = freeze({ leaseId: input.leaseId, nonce: input.nonce });
      if ((await port.readNonce()) !== auth.nonce || !sameDocument() || epoch !== version) return;
      current = auth;
      const acknowledged = await port.invoke(CHANNELS.ready, auth);
      if (
        acknowledged !== true ||
        !sameDocument() ||
        epoch !== version ||
        (await port.readNonce()) !== auth.nonce ||
        !sameDocument() ||
        epoch !== version
      ) {
        if (epoch === version) invalidate();
        return;
      }
      pendingId = null;
      current = auth;
    } catch {
      if (epoch === handlingEpoch) invalidate();
    }
  };
  const panel = async (expected: unknown, write: boolean, open?: unknown): Promise<boolean> => {
    try {
      if (
        !exactTranslationRecord(expected, ['leaseId', 'nonce']) ||
        (write && typeof open !== 'boolean')
      )
        return false;
      const auth = current;
      const version = epoch;
      if (
        !auth ||
        expected.leaseId !== auth.leaseId ||
        expected.nonce !== auth.nonce ||
        !(await verify(auth, version))
      )
        return false;
      const result = await port.invoke(write ? CHANNELS.setPanel : CHANNELS.queryPanel, {
        leaseId: auth.leaseId,
        nonce: auth.nonce,
        ...(write ? { open } : {}),
      });
      return result === true && (await verify(auth, version));
    } catch {
      return false;
    }
  };
  const guide = async (expected: unknown, write: boolean): Promise<boolean> => {
    try {
      if (!exactTranslationRecord(expected, ['leaseId', 'nonce'])) return false;
      const auth = current;
      const version = epoch;
      if (
        !auth ||
        expected.leaseId !== auth.leaseId ||
        expected.nonce !== auth.nonce ||
        !(await verify(auth, version))
      )
        return false;
      const result = await port.invoke(write ? CHANNELS.dismissGuide : CHANNELS.readGuide, {
        leaseId: auth.leaseId,
        nonce: auth.nonce,
      });
      return result === true && (await verify(auth, version));
    } catch {
      return false;
    }
  };
  const api = freeze({
    commitInputTarget: async (value: unknown) => {
      try {
        const input = parseTranslationInputTargetCommit(value);
        const auth = current,
          version = epoch;
        if (!input || !auth || !(await verify(auth, version))) return null;
        const result = parseTranslationInputTargetResult(
          await port.invoke(CHANNELS.commitInputTarget, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
            ...input,
          }),
        );
        return result &&
          result.operationId === input.operationId &&
          result.generation === input.generation &&
          result.targetLanguage === input.targetLanguage &&
          (await verify(auth, version))
          ? result
          : null;
      } catch {
        return null;
      }
    },
    commitSelectionService: async (value: unknown) => {
      try {
        const input = parseTranslationSelectionServiceCommit(value);
        const auth = current,
          version = epoch;
        if (!input || !auth || !(await verify(auth, version))) return null;
        const result = parseTranslationSelectionServiceResult(
          await port.invoke(CHANNELS.commitSelectionService, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
            ...input,
          }),
        );
        return result &&
          result.operationId === input.operationId &&
          result.generation === input.generation &&
          result.service === input.service &&
          (await verify(auth, version))
          ? result
          : null;
      } catch {
        return null;
      }
    },
    readGuide: (expected: unknown) => guide(expected, false),
    dismissGuide: (expected: unknown) => guide(expected, true),
    setPanelEntry: async (
      expected: unknown,
      revision: unknown,
      entry: unknown,
    ): Promise<FloatingSideEntryResult | null> => {
      try {
        if (
          !exactTranslationRecord(expected, ['leaseId', 'nonce']) ||
          typeof revision !== 'number' ||
          !Number.isSafeInteger(revision) ||
          revision < 0 ||
          revision >= Number.MAX_SAFE_INTEGER ||
          !isFloatingSideEntry(entry)
        )
          return null;
        const auth = current;
        const version = epoch;
        if (
          !auth ||
          expected.leaseId !== auth.leaseId ||
          expected.nonce !== auth.nonce ||
          !(await verify(auth, version))
        )
          return null;
        const saved = parseFloatingSideEntryResult(
          await port.invoke(CHANNELS.setPanelEntry, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
            revision,
            entry,
          }),
        );
        return saved &&
          saved.revision === revision + 1 &&
          saved.entry === entry &&
          (await verify(auth, version))
          ? saved
          : null;
      } catch {
        return null;
      }
    },
    queryPanel: (expected: unknown) => panel(expected, false),
    setPanel: (expected: unknown, open: unknown) => panel(expected, true, open),
    openOptions: async (expected: unknown): Promise<boolean> => {
      try {
        if (!exact(expected, ['leaseId', 'nonce'])) return false;
        const auth = current;
        const version = epoch;
        if (
          !auth ||
          expected.leaseId !== auth.leaseId ||
          expected.nonce !== auth.nonce ||
          !(await verify(auth, version))
        )
          return false;
        return (
          (await port.invoke(CHANNELS.openOptions, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
          })) === true && (await verify(auth, version))
        );
      } catch {
        return false;
      }
    },
    bindLifetime: async (expected: unknown, onRevoke: unknown) => {
      try {
        if (!exact(expected, ['leaseId', 'nonce']) || typeof onRevoke !== 'function') return null;
        const auth = current;
        const version = epoch;
        if (
          !auth ||
          expected.leaseId !== auth.leaseId ||
          expected.nonce !== auth.nonce ||
          lifetimes.size >= 16 ||
          !(await verify(auth, version)) ||
          lifetimes.size >= 16
        )
          return null;
        const lifetime = { revoke: onRevoke as () => unknown, released: false };
        lifetimes.add(lifetime);
        return freeze({
          isCurrent: () =>
            !lifetime.released && sameDocument() && current === auth && epoch === version,
          release: () => {
            if (lifetime.released) return;
            lifetime.released = true;
            lifetimes.delete(lifetime);
          },
        });
      } catch {
        return null;
      }
    },
    beginInput: async (input: unknown) => {
      try {
        const parsed = parseTranslationInputBegin(input);
        const auth = current;
        const version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return null;
        const reply = await port.invoke(CHANNELS.beginInput, {
          leaseId: auth.leaseId,
          nonce: auth.nonce,
          ...parsed,
        });
        const grant = parseTranslationInputGrant(reply);
        if (!(await verify(auth, version)) || grant?.operationId !== parsed.operationId)
          return null;
        return grant;
      } catch {
        return null;
      }
    },
    cancelInput: async (input: unknown): Promise<boolean> => {
      try {
        const parsed = parseTranslationInputCancel(input);
        const auth = current;
        const version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return false;
        return (
          (await port.invoke(CHANNELS.cancelInput, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
            ...parsed,
          })) === true && (await verify(auth, version))
        );
      } catch {
        return false;
      }
    },
    beginHover: async (input: unknown) => {
      try {
        const parsed = parseTranslationHoverBegin(input);
        const auth = current;
        const version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return null;
        const reply = await port.invoke(CHANNELS.beginHover, {
          leaseId: auth.leaseId,
          nonce: auth.nonce,
          ...parsed,
        });
        const grant = parseTranslationHoverGrant(reply);
        if (
          !(await verify(auth, version)) ||
          grant?.operationId !== parsed.operationId ||
          grant.targetLanguages[0] !== parsed.requestedTargetLanguage
        )
          return null;
        return grant;
      } catch {
        return null;
      }
    },
    cancelHover: async (input: unknown): Promise<boolean> => {
      try {
        const parsed = parseTranslationHoverCancel(input);
        const auth = current;
        const version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return false;
        return (
          (await port.invoke(CHANNELS.cancelHover, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
            ...parsed,
          })) === true && (await verify(auth, version))
        );
      } catch {
        return false;
      }
    },
    beginSelection: async (input: unknown) => {
      try {
        const parsed = parseTranslationSelectionBegin(input);
        const auth = current;
        const version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return null;
        const reply = await port.invoke(CHANNELS.beginSelection, {
          leaseId: auth.leaseId,
          nonce: auth.nonce,
          ...parsed,
        });
        const grant = parseTranslationSelectionGrant(reply);
        if (
          !(await verify(auth, version)) ||
          grant?.operationId !== parsed.operationId ||
          grant.targetLanguages[0] !== parsed.requestedTargetLanguage
        )
          return null;
        return grant;
      } catch {
        return null;
      }
    },
    cancelSelection: async (input: unknown): Promise<boolean> => {
      try {
        const parsed = parseTranslationSelectionCancel(input);
        const auth = current;
        const version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return false;
        return (
          (await port.invoke(CHANNELS.cancelSelection, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
            ...parsed,
          })) === true && (await verify(auth, version))
        );
      } catch {
        return false;
      }
    },
    beginSubtitle: async (input: unknown) => {
      try {
        const parsed = parseTranslationSubtitleBegin(input),
          auth = current,
          version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return null;
        const reply = await port.invoke(CHANNELS.beginSubtitle, {
          leaseId: auth.leaseId,
          nonce: auth.nonce,
          ...parsed,
        });
        const grant = parseTranslationSubtitleGrant(reply);
        return (await verify(auth, version)) &&
          grant?.operationId === parsed.operationId &&
          grant.targetLanguage === parsed.targetLanguage
          ? grant
          : null;
      } catch {
        return null;
      }
    },
    cancelSubtitle: async (input: unknown): Promise<boolean> => {
      try {
        const parsed = parseTranslationSubtitleCancel(input),
          auth = current,
          version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return false;
        return (
          (await port.invoke(CHANNELS.cancelSubtitle, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
            ...parsed,
          })) === true && (await verify(auth, version))
        );
      } catch {
        return false;
      }
    },
    translate: async (input: unknown): Promise<TranslationReply> => {
      try {
        const parsed = parseInput(input);
        const auth = current;
        const version = epoch;
        if (!parsed || !auth || !(await verify(auth, version))) return denied();
        const reply = await port.invoke(CHANNELS.translate, {
          leaseId: auth.leaseId,
          nonce: auth.nonce,
          ...parsed,
        });
        return (await verify(auth, version)) ? parseReply(reply, parsed) : denied();
      } catch {
        return denied();
      }
    },
    cancel: async (input: unknown): Promise<boolean> => {
      try {
        if (!exact(input, ['requestId']) || !id(input.requestId)) return false;
        const auth = current;
        const version = epoch;
        if (!auth || !(await verify(auth, version))) return false;
        return (
          (await port.invoke(CHANNELS.cancel, {
            leaseId: auth.leaseId,
            nonce: auth.nonce,
            requestId: input.requestId,
          })) === true && (await verify(auth, version))
        );
      } catch {
        return false;
      }
    },
  });
  return {
    api,
    onAuthorization,
    dispose: () => {
      alive = false;
      invalidate();
    },
  };
}

if (typeof window !== 'undefined' && process.isMainFrame) {
  const invoke = ipcRenderer.invoke.bind(ipcRenderer);
  const execute = webFrame.executeJavaScriptInIsolatedWorld.bind(webFrame);
  const controller = createTranslationPreloadController({
    mainFrame: true,
    getDocument: () => document,
    readNonce: () => execute(TRANSLATION_WORLD_ID, [{ code: DOCUMENT_GUARD_READ_SCRIPT }], false),
    invoke,
  });
  contextBridge.exposeInIsolatedWorld(TRANSLATION_WORLD_ID, TRANSLATION_HOST_NAME, controller.api);
  const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
    void controller.onAuthorization(value);
  };
  ipcRenderer.on(CHANNELS.authorize, listener);
  window.addEventListener(
    'pagehide',
    () => {
      controller.dispose();
      ipcRenderer.removeListener(CHANNELS.authorize, listener);
    },
    { once: true },
  );
}

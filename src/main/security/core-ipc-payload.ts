import { IPC } from '../../shared/types/ipc';
import { isPanelBoundsPayload, isPanelClosePayload } from '../../shared/types/translation-panel';
import {
  isPdfWorkspaceRequest,
  isPdfWorkspaceRecognizeRequest,
  isPdfWorkspaceExportRequest,
  isWorkspaceTabRequest,
  isTranslationWorkspaceRequest,
  isWorkspaceJobReference,
  isWorkspaceId,
} from '../../shared/types/translation-workspace';
import {
  isRegionCropRequest,
  isRegionSelectionReference,
  isRegionTranslateRequest,
  isRegionTextTranslateRequest,
} from '../../shared/types/translation-region';
import { isThemeColor } from '../../shared/theme-colors';
import {
  isCreateTabGroupPayload,
  isUpdateTabGroupPayload,
  isSetTabGroupPayload,
  isTabGroupId,
} from '../../shared/tab-groups';
import { validateProviderConfig } from '../ai/config-store';
import { parseDiagnosticExportPayload } from '../../shared/types/diagnostics';
import {
  isBrowserBookmarkUpdate,
  isBrowserBookmarkListRequest,
  isBrowserLibraryId,
  isBrowserLibraryListRequest,
} from '../../shared/browser-library';

function closed(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  const own = Reflect.ownKeys(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    own.length === keys.length &&
    own.every((key) => typeof key === 'string' && keys.includes(key))
  );
}

function validateBrowserUiPayload(channel: string, payload: unknown): boolean {
  try {
    if (channel === IPC.UiAppearance)
      return (
        (closed(payload, ['appearance']) ||
          (closed(payload, ['appearance', 'themeColor']) && isThemeColor(payload.themeColor))) &&
        typeof payload.appearance === 'string' &&
        ['system', 'light', 'dark'].includes(payload.appearance)
      );
    if (channel === IPC.BrowserBookmarksList) return isBrowserBookmarkListRequest(payload);
    if (channel === IPC.BrowserHistoryList)
      return (
        closed(payload, ['query', 'cursor', 'limit']) &&
        (payload.cursor === null || closed(payload.cursor, ['at', 'id'])) &&
        isBrowserLibraryListRequest(payload)
      );
    if (channel === IPC.BrowserBookmarkGroupSave)
      return closed(payload, ['groupId']) && isBrowserLibraryId(payload.groupId);
    if (channel === IPC.BrowserBookmarkUpdate)
      return (
        (closed(payload, ['id', 'url', 'title']) ||
          closed(payload, ['id', 'url', 'title', 'groupId'])) &&
        isBrowserBookmarkUpdate(payload)
      );
    if (channel === IPC.BrowserHistoryDelete || channel === IPC.BrowserBookmarkRemove)
      return closed(payload, ['id']) && isBrowserLibraryId(payload.id);
    return payload === undefined || closed(payload, []);
  } catch {
    return false;
  }
}

const transferChannels = new Set<string>([
  IPC.DataTransferStatus,
  IPC.DataTransferStart,
  IPC.DataTransferCancel,
  IPC.DataTransferRecoverOriginal,
  IPC.ConversationStorageStatus,
]);

const schemas: Readonly<Record<string, readonly string[]>> = {
  [IPC.AppGetInfo]: [],
  [IPC.AppPreferencesGet]: [],
  [IPC.AppPreferencesSet]: ['runInTray'],
  [IPC.DataTransferStatus]: [],
  [IPC.DataTransferStart]: ['action'],
  [IPC.DataTransferCancel]: ['operationId'],
  [IPC.DataTransferRecoverOriginal]: ['operationId'],
  [IPC.ConversationStorageStatus]: [],
  [IPC.TabsList]: [],
  [IPC.TabsCreate]: ['url'],
  [IPC.TabsClose]: ['tabId'],
  [IPC.TabsActivate]: ['tabId'],
  [IPC.NavNavigate]: ['tabId', 'input'],
  [IPC.NavBack]: ['tabId'],
  [IPC.NavForward]: ['tabId'],
  [IPC.NavReload]: ['tabId'],
  [IPC.PageSnapshot]: ['tabId'],
  [IPC.ConversationList]: [],
  [IPC.ConversationCreate]: ['ephemeral'],
  [IPC.ConversationHistory]: ['sessionId'],
  [IPC.ConversationDelete]: ['sessionId'],
  [IPC.ConversationSetEphemeral]: ['sessionId', 'ephemeral'],
  [IPC.ConversationAsk]: ['sessionId', 'question'],
  [IPC.ConversationAbort]: ['requestId'],
  [IPC.ConversationPreview]: [],
  [IPC.AgentAsk]: ['sessionId', 'goal'],
  [IPC.AgentConfirm]: ['toolCallId', 'approve'],
  [IPC.ConfigProvidersList]: [],
  [IPC.ConfigProvidersSet]: ['providerId', 'baseUrl', 'model'],
  [IPC.ConfigProvidersSetKey]: ['providerId', 'apiKey'],
  [IPC.ConfigProvidersHasKey]: ['providerId'],
  [IPC.UiContentBounds]: ['x', 'y', 'width', 'height'],
  [IPC.AppRendererReady]: [],
};

/** Domain adapters retain their stricter value and budget validation. */
export function validateCoreIpcPayload(channel: string, payload: unknown): boolean {
  if (channel === IPC.PageTranslation)
    return (
      (closed(payload, ['tabId', 'action']) || closed(payload, ['tabId', 'action', 'mode'])) &&
      isWorkspaceId(payload.tabId) &&
      typeof payload.action === 'string' &&
      ['toggle', 'page', 'selection', 'bilingual', 'translated', 'restore', 'cancel'].includes(
        payload.action,
      ) &&
      (!Object.hasOwn(payload, 'mode') ||
        (['toggle', 'page', 'selection'].includes(payload.action) &&
          (payload.mode === 'bilingual' || payload.mode === 'translated')))
    );
  if (channel === IPC.TranslationWorkspaceRun) return isTranslationWorkspaceRequest(payload);
  if (channel === IPC.PdfWorkspaceRead) return isPdfWorkspaceRequest(payload);
  if (channel === IPC.PdfWorkspaceRecognize) return isPdfWorkspaceRecognizeRequest(payload);
  if (channel === IPC.PdfWorkspaceExport) return isPdfWorkspaceExportRequest(payload);
  if (
    channel === IPC.SubtitleClockStart ||
    channel === IPC.WebAudioImport ||
    channel === IPC.TranslationRegionStart ||
    channel === IPC.TranslationComicStart
  )
    return isWorkspaceTabRequest(payload);
  if (channel === IPC.TranslationRegionCrop) return isRegionCropRequest(payload);
  if (channel === IPC.TranslationRegionRecognize) return isRegionSelectionReference(payload);
  if (channel === IPC.TranslationRegionTranslate) return isRegionTranslateRequest(payload);
  if (channel === IPC.TranslationRegionTranslateText) return isRegionTextTranslateRequest(payload);
  if (
    channel === IPC.TranslationWorkspaceCancel ||
    channel === IPC.TranslationWorkspaceSave ||
    channel === IPC.SubtitleClockRead ||
    channel === IPC.SubtitleClockCancel ||
    channel === IPC.WebAudioImportCancel ||
    channel === IPC.PdfWorkspaceCancel ||
    channel === IPC.PdfWorkspaceRelease ||
    channel === IPC.TranslationRegionValid ||
    channel === IPC.TranslationRegionDiscard ||
    channel === IPC.TranslationRegionCancel
  )
    return isWorkspaceJobReference(payload);
  if (channel === IPC.TranslationByokReturn) return payload === undefined;
  if (channel === IPC.TranslationPanelState) return payload === undefined;
  if (channel === IPC.TranslationPanelBounds) return isPanelBoundsPayload(payload);
  if (channel === IPC.TranslationPanelClose) return isPanelClosePayload(payload);
  if (
    channel === IPC.QualifiedScriptsList ||
    channel === IPC.QualifiedScriptsMenu ||
    channel === IPC.TranslationOpen
  )
    return payload === undefined;
  if (
    [
      IPC.QualifiedScriptsInstall,
      IPC.QualifiedScriptsInstallFile,
      IPC.QualifiedScriptsRemove,
      IPC.QualifiedScriptsSetEnabled,
    ].includes(channel as typeof IPC.QualifiedScriptsInstall)
  ) {
    try {
      const enabled = channel === IPC.QualifiedScriptsSetEnabled;
      return (
        closed(payload, enabled ? ['id', 'enabled'] : ['id']) &&
        (payload.id === 'ac-baidu' || payload.id === 'github-zh') &&
        (!enabled || typeof payload.enabled === 'boolean')
      );
    } catch {
      return false;
    }
  }
  if (channel === IPC.IdmGetStatus) return payload === undefined;
  if (channel === IPC.IdmSend) {
    try {
      if (!closed(payload, ['url'])) return false;
      const descriptor = Object.getOwnPropertyDescriptor(payload, 'url');
      return (
        descriptor !== undefined &&
        'value' in descriptor &&
        typeof descriptor.value === 'string' &&
        descriptor.value.length > 0 &&
        descriptor.value.length <= 8192
      );
    } catch {
      return false;
    }
  }
  if (
    channel === IPC.TabsGetState ||
    channel === IPC.UserScriptsList ||
    channel === IPC.UserScriptsImport
  )
    return payload === undefined;
  if (channel === IPC.TabsCreateGroup) return isCreateTabGroupPayload(payload);
  if (channel === IPC.TabsUpdateGroup) return isUpdateTabGroupPayload(payload);
  if (channel === IPC.TabsSetGroup) return isSetTabGroupPayload(payload);
  if (channel === IPC.TabsUngroup)
    return closed(payload, ['groupId']) && isTabGroupId(payload.groupId);
  if (channel === IPC.UserScriptsSetEnabled)
    return (
      closed(payload, ['id', 'enabled']) &&
      isTabGroupId(payload.id) &&
      typeof payload.enabled === 'boolean'
    );
  if (channel === IPC.UserScriptsRemove) return closed(payload, ['id']) && isTabGroupId(payload.id);
  if (channel === IPC.AppPreferencesGet) return payload === undefined;
  if (channel === IPC.AppPreferencesSet)
    return closed(payload, ['runInTray']) && typeof payload.runInTray === 'boolean';
  if (channel.startsWith('browser-library:') || channel === IPC.UiAppearance)
    return validateBrowserUiPayload(channel, payload);
  if (channel === IPC.DiagnosticExport) return parseDiagnosticExportPayload(payload) !== null;
  if (channel === IPC.DiagnosticPreview) {
    if (payload === undefined) return true;
    try {
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false;
      const prototype: unknown = Object.getPrototypeOf(payload);
      return (
        (prototype === Object.prototype || prototype === null) &&
        Reflect.ownKeys(payload).length === 0
      );
    } catch {
      return false;
    }
  }
  const allowed = schemas[channel];
  if (allowed === undefined) return true;
  if (payload === undefined)
    return allowed.length === 0 || channel === IPC.ConversationCreate || channel === IPC.TabsCreate;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false;
  const record = payload as Record<string, unknown>;
  if (transferChannels.has(channel)) {
    const prototype: unknown = Object.getPrototypeOf(record);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      Object.keys(record).length !== allowed.length
    )
      return false;
  }
  if (!Object.keys(record).every((key) => allowed.includes(key))) return false;
  if (channel === IPC.DataTransferStart)
    return record.action === 'backup' || record.action === 'restore';
  if (channel === IPC.DataTransferCancel || channel === IPC.DataTransferRecoverOriginal)
    return (
      typeof record.operationId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        record.operationId,
      )
    );
  if (channel === IPC.TabsCreate) return record.url === undefined || typeof record.url === 'string';
  if (channel === IPC.ConversationCreate)
    return record.ephemeral === undefined || typeof record.ephemeral === 'boolean';
  if (channel === IPC.ConfigProvidersSet) return validateProviderConfig(payload) !== null;
  if (channel === IPC.UiContentBounds)
    return (
      allowed.every((key) => typeof record[key] === 'number' && Number.isFinite(record[key])) &&
      Number(record.x) >= 0 &&
      Number(record.y) >= 0 &&
      Number(record.width) > 0 &&
      Number(record.height) > 0
    );
  return allowed.every((key) => {
    const value = record[key];
    if (key === 'ephemeral' || key === 'approve') return typeof value === 'boolean';
    if (typeof value !== 'string') return false;
    if (key === 'apiKey') return value.length <= 16384;
    if (key === 'providerId')
      return (
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) &&
        !['__proto__', 'constructor', 'prototype'].includes(value)
      );
    return value.trim() !== '';
  });
}

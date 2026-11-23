/// <reference lib="dom" />
import { contextBridge, ipcRenderer } from 'electron';
import { installByokInput } from '../main/translation/ui-byok-input';
import { parseByokState } from '../main/translation/ui-byok';
import {
  createTranslationUiFacade,
  type TranslationUiSnapshot,
} from '../main/translation/ui-facade';
import type { ClientSettingsSnapshot } from '../main/translation/client-settings';
import {
  allowsTermsTextInput,
  type UiGlossaryMethod,
  type UiGlossaryFileRequest,
} from '../main/translation/ui-glossary-policy';
import type { GlossaryFileResult } from '../main/translation/glossary-files';
import type { LocalBackupResult } from '../main/translation/local-backup-service';
import type {
  TranslationUiKind,
  SideTextBeginInput,
  SideTextTranslateInput,
  SideTextCancelInput,
} from '../main/translation/ui-side-facade';
import type { TranslationReply } from '../main/translation/text-runtime';
import { createUiDeviceSettingsGate } from '../main/translation/ui-device-settings';
const CHANNEL = 'translation-ui:request';
export function translationUiKind(href: string): TranslationUiKind | null {
  try {
    const url = new URL(href);
    if (
      url.protocol !== 'aibrowse-translation-ui:' ||
      url.hostname !== 'client' ||
      url.port ||
      url.username ||
      url.password ||
      url.search
    )
      return null;
    return url.pathname === '/side-panel.html'
      ? 'side-panel'
      : url.pathname === '/popup.html'
        ? 'popup'
        : url.pathname === '/options.html'
          ? 'options'
          : null;
  } catch {
    return null;
  }
}
export function allowsSideTextInput(
  href: string,
  tagName: string,
  inTranslateMain: boolean,
  trusted: boolean,
  eventType: string,
): boolean {
  return (
    translationUiKind(href) === 'side-panel' &&
    tagName.toUpperCase() === 'TEXTAREA' &&
    inTranslateMain &&
    trusted &&
    [
      'beforeinput',
      'paste',
      'compositionstart',
      'compositionupdate',
      'compositionend',
      'keydown',
    ].includes(eventType)
  );
}
export function createTranslationUiPreloadPort(
  invoke: (input: unknown) => Promise<unknown>,
  now = () => performance.now(),
  kind: TranslationUiKind = 'popup',
) {
  let gestureUntil = -1;
  let disposed = false;
  const request = async (method: string, data: unknown): Promise<unknown> => {
    if (disposed) throw new Error('翻译界面已关闭');
    const result = await invoke({ method, data });
    if (
      disposed ||
      !result ||
      typeof result !== 'object' ||
      !('ok' in result) ||
      result.ok !== true ||
      !('data' in result)
    )
      throw new Error('此控件尚未接入，操作未执行。');
    return result.data;
  };
  return {
    kind,
    read: () => request('read', {}) as Promise<TranslationUiSnapshot>,
    save: (revision: number, values: ClientSettingsSnapshot['values']) =>
      request('save', { revision, values }) as Promise<ClientSettingsSnapshot>,
    command: (name: string, data: unknown) => request('command', { name, data }),
    glossary: (name: UiGlossaryMethod, data: unknown) => request('glossary', { name, data }),
    glossaryFile: (input: UiGlossaryFileRequest) =>
      request('glossaryFile', input) as Promise<GlossaryFileResult>,
    byokState: async () => {
      const value = parseByokState(await request('byokState', {}));
      if (!value) throw Error('密钥状态不可用');
      return value;
    },
    localBackup: (input: unknown) => request('localBackup', input) as Promise<LocalBackupResult>,
    sideTextBegin: (input: SideTextBeginInput) =>
      request('sideTextBegin', input) as Promise<{ generation: number }>,
    sideTextTranslate: (input: SideTextTranslateInput) =>
      request('sideTextTranslate', input) as Promise<TranslationReply>,
    sideTextCancel: (input: SideTextCancelInput) =>
      request('sideTextCancel', input) as Promise<boolean>,
    sideLifecycle: () => request('sideLifecycle', {}) as Promise<boolean>,
    hasGesture: () => !disposed && now() <= gestureUntil,
    gesture: (trusted: boolean) => {
      if (!trusted || disposed) return;
      gestureUntil = now() + 1500;
      void request('gesture', {}).catch(() => {
        gestureUntil = -1;
      });
    },
    dispose: () => {
      disposed = true;
      gestureUntil = -1;
    },
  };
}
if (typeof window !== 'undefined' && process.isMainFrame) {
  const invoke = ipcRenderer.invoke.bind(ipcRenderer);
  const kind = translationUiKind(window.location.href);
  const port = createTranslationUiPreloadPort(
    (input) => invoke(CHANNEL, input),
    undefined,
    kind ?? 'popup',
  );
  const report = () => {
    let notice = document.getElementById('aibrowse-translation-ui-notice');
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'aibrowse-translation-ui-notice';
      notice.setAttribute('role', 'status');
      document.body?.prepend(notice);
    }
    notice.textContent =
      'AIbrowse：已接入基础翻译设置、本页翻译和手工术语库；服务凭据请在 AIbrowse 设置中配置。未接入的控件会提示操作未执行。';
  };
  const disposeByok = installByokInput(window, () =>
    invoke(CHANNEL, { method: 'byokOpen', data: {} }),
  );
  const deviceSettings = createUiDeviceSettingsGate(window);
  const facade = createTranslationUiFacade({
    ...port,
    consumeDeviceSetting: deviceSettings.consume,
    report,
  });
  for (const name of ['browser', 'immersiveTranslateBrowserAPI'])
    contextBridge.exposeInMainWorld(name, facade.browser);
  contextBridge.executeInMainWorld({
    func: () => {
      const globals = globalThis as unknown as { browser: object; chrome: object };
      Object.defineProperty(globals, 'chrome', {
        value: globals.browser,
        configurable: false,
        writable: false,
      });
    },
  });
  const sideInput = (event: Event) =>
    event.target instanceof HTMLTextAreaElement &&
    allowsSideTextInput(
      window.location.href,
      event.target.tagName,
      !!event.target.closest('.translate-main'),
      event.isTrusted,
      event.type,
    );
  for (const type of ['click', 'keydown'])
    window.addEventListener(
      type,
      (event) => {
        if (type === 'keydown' && kind === 'side-panel' && !sideInput(event)) return;
        port.gesture(event.isTrusted);
      },
      true,
    );
  // Original credential editors are unavailable until a dedicated write-only host flow exists.
  const blockTextInput = (event: Event) => {
    const target = event.target;
    if (sideInput(event)) {
      port.gesture(true);
      return;
    }
    if (
      (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
      event.type !== 'drop' &&
      (allowsTermsTextInput(
        window.location.href,
        target.tagName,
        target instanceof HTMLInputElement ? target.type : '',
        event.isTrusted,
      ) ||
        (window.location.href === 'aibrowse-translation-ui://client/options.html#import_export' &&
          target instanceof HTMLInputElement &&
          target.type === 'search' &&
          event.isTrusted))
    ) {
      port.gesture(true);
      return;
    }
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      report();
    }
  };
  for (const type of [
    'beforeinput',
    'paste',
    'drop',
    'compositionstart',
    'compositionupdate',
    'compositionend',
  ])
    window.addEventListener(type, blockTextInput, true);
  // Fixed original CSV buttons use main-owned dialogs; DOM file inputs remain unavailable.
  window.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof HTMLInputElement && event.target.type === 'file') {
        event.preventDefault();
        event.stopImmediatePropagation();
        report();
      }
    },
    true,
  );
  window.addEventListener('DOMContentLoaded', report, { once: true });
  window.addEventListener(
    'pagehide',
    () => {
      disposeByok();
      deviceSettings.dispose();
      port.dispose();
    },
    { once: true },
  );
}

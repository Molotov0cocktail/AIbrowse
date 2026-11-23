/// <reference lib="dom" />
import { exactTranslationRecord as exact } from './text-protocol';

export function projectUiDeviceSettings(value: { confirmSupportMouse?: boolean }): {
  confirmSupportMouse?: boolean;
} {
  return typeof value.confirmSupportMouse === 'boolean'
    ? { confirmSupportMouse: value.confirmSupportMouse }
    : {};
}

/** Oi adds this empty list on read; it grants no storage for URL rules. */
export function parseUiDeviceSettings(value: unknown): { confirmSupportMouse: boolean } | null {
  const hasList =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'tempTranslationUrlMatches');
  if (
    !exact(value, ['confirmSupportMouse', ...(hasList ? ['tempTranslationUrlMatches'] : [])]) ||
    typeof value.confirmSupportMouse !== 'boolean'
  )
    return null;
  if (hasList) {
    const list = value.tempTranslationUrlMatches;
    if (
      !Array.isArray(list) ||
      Object.getPrototypeOf(list) !== Array.prototype ||
      list.length !== 0 ||
      Reflect.ownKeys(list).length !== 1
    )
      return null;
  }
  return { confirmSupportMouse: value.confirmSupportMouse };
}

export type UiDeviceSettingClaim = (() => boolean) & { dispose(): void };

/** Lives only in the isolated preload; no receipt or native Event is exposed to the original page. */
export function createUiDeviceSettingsGate(owner: Window & typeof globalThis) {
  const document = owner.document;
  const route = 'aibrowse-translation-ui://client/options.html#advanced';
  const nativeTrusted = Object.getOwnPropertyDescriptor(
    new owner.Event('change'),
    'isTrusted',
  )?.get;
  const nativeTarget = Object.getOwnPropertyDescriptor(owner.Event.prototype, 'target')?.get;
  const nativeType = Object.getOwnPropertyDescriptor(owner.Event.prototype, 'type')?.get;
  const nativePhase = Object.getOwnPropertyDescriptor(owner.Event.prototype, 'eventPhase')?.get;
  const nativeChecked = Object.getOwnPropertyDescriptor(
    owner.HTMLInputElement.prototype,
    'checked',
  )?.get;
  const navigation = owner.navigation;
  const nativeEntry = Object.getOwnPropertyDescriptor(
    owner.Navigation?.prototype ?? {},
    'currentEntry',
  )?.get;
  const nativeEntryId = Object.getOwnPropertyDescriptor(
    owner.NavigationHistoryEntry?.prototype ?? {},
    'id',
  )?.get;
  const nativeEntryKey = Object.getOwnPropertyDescriptor(
    owner.NavigationHistoryEntry?.prototype ?? {},
    'key',
  )?.get;
  if (
    !navigation ||
    !nativeEntry ||
    !nativeEntryId ||
    !nativeEntryKey ||
    !nativePhase ||
    typeof owner.MutationObserver !== 'function'
  )
    return { consume: (): UiDeviceSettingClaim | null => null, dispose() {} };
  const readNavigation = () => {
    try {
      const entry: unknown = nativeEntry.call(navigation);
      const id: unknown = nativeEntryId.call(entry),
        key: unknown = nativeEntryKey.call(entry);
      return typeof id === 'string' && id.length > 0 && typeof key === 'string' && key.length > 0
        ? { id, key }
        : null;
    } catch {
      return null;
    }
  };
  interface Entry {
    input: HTMLInputElement;
    value: boolean;
    sequence: number;
    navigation: { id: string; key: string };
    ancestors: Set<Node>;
    event: Event | null;
    claimed: boolean;
  }
  let disposed = false;
  let sequence = 0;
  let active: Entry | null = null;
  let activation: Entry | null = null;
  let receipt: Entry | null = null;
  let cleanupTask: number | null = null;
  const clearTask = () => {
    if (cleanupTask !== null) owner.clearTimeout(cleanupTask);
    cleanupTask = null;
  };
  const invalidate = () => {
    sequence++;
    receipt = activation = active = null;
    clearTask();
    observer.disconnect();
  };
  const inspect = (records: MutationRecord[]) => {
    const entry = active;
    if (!entry) return;
    for (const record of records) {
      if (record.type === 'attributes' && record.target === entry.input) {
        invalidate();
        return;
      }
      for (const removed of record.removedNodes) {
        if (entry.ancestors.has(removed) || removed.contains(entry.input)) {
          invalidate();
          return;
        }
      }
    }
  };
  const observer = new owner.MutationObserver(inspect);
  const current = (entry: Entry) => {
    try {
      inspect(observer.takeRecords());
      const navigation = readNavigation();
      return (
        !disposed &&
        sequence === entry.sequence &&
        navigation?.id === entry.navigation.id &&
        navigation?.key === entry.navigation.key &&
        owner.document === document &&
        owner.location.href === route &&
        entry.input.ownerDocument === document &&
        entry.input.isConnected &&
        document.getElementById('confirmSupportMouse') === entry.input &&
        entry.input.type === 'checkbox' &&
        entry.input.name === 'switch' &&
        entry.input.getAttribute('role') === 'switch' &&
        !entry.input.disabled &&
        nativeChecked?.call(entry.input) === entry.value
      );
    } catch {
      return false;
    }
  };
  const inDispatch = (event: Event) => {
    const phase: unknown = nativePhase.call(event);
    return phase === 1 || phase === 2 || phase === 3;
  };
  const click = (event: Event) => {
    invalidate();
    try {
      if (
        disposed ||
        nativeTrusted?.call(event) !== true ||
        nativeType?.call(event) !== 'click' ||
        !inDispatch(event)
      )
        return;
      const input: unknown = nativeTarget?.call(event);
      if (!(input instanceof owner.HTMLInputElement)) return;
      const value: unknown = nativeChecked?.call(input);
      const navigation = readNavigation();
      if (typeof value !== 'boolean' || !navigation) return;
      const ancestors = new Set<Node>();
      let node: Node | null = input;
      while (node && ancestors.size < 256) {
        ancestors.add(node);
        node = node.parentNode ?? null;
      }
      if (node) return;
      const entry: Entry = {
        input,
        value,
        sequence,
        navigation,
        ancestors,
        event: null,
        claimed: false,
      };
      if (!current(entry)) return;
      active = activation = entry;
      observer.observe(document, { childList: true, subtree: true });
      observer.observe(input, {
        attributes: true,
        attributeFilter: ['id', 'type', 'name', 'role', 'disabled', 'checked'],
      });
      // Listener-to-listener microtask checkpoints occur during a native dispatch.
      cleanupTask = owner.setTimeout(() => {
        if (active === entry && !entry.claimed) invalidate();
      }, 0);
    } catch {
      invalidate();
    }
  };
  const change = (event: Event) => {
    const entry = activation;
    activation = receipt = null;
    try {
      if (
        !entry ||
        nativeTrusted?.call(event) !== true ||
        nativeType?.call(event) !== 'change' ||
        nativeTarget?.call(event) !== entry.input ||
        !inDispatch(event) ||
        !current(entry)
      ) {
        invalidate();
        return;
      }
      entry.event = event;
      receipt = entry;
    } catch {
      invalidate();
    }
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    invalidate();
    owner.removeEventListener('click', click, true);
    owner.removeEventListener('change', change, true);
    owner.removeEventListener('hashchange', invalidate, true);
    owner.removeEventListener('popstate', invalidate, true);
    owner.removeEventListener('pagehide', dispose, true);
    navigation.removeEventListener('currententrychange', invalidate, true);
  };
  owner.addEventListener('click', click, true);
  owner.addEventListener('change', change, true);
  owner.addEventListener('hashchange', invalidate, true);
  owner.addEventListener('popstate', invalidate, true);
  owner.addEventListener('pagehide', dispose, true);
  navigation.addEventListener('currententrychange', invalidate, true);
  return {
    consume(value: boolean): UiDeviceSettingClaim | null {
      const entry = receipt;
      receipt = null;
      if (!entry) return null;
      try {
        if (entry.value !== value || !entry.event || !inDispatch(entry.event) || !current(entry)) {
          invalidate();
          return null;
        }
        entry.claimed = true;
        clearTask();
        return Object.assign(() => current(entry), {
          dispose: () => {
            if (active === entry) invalidate();
          },
        });
      } catch {
        invalidate();
        return null;
      }
    },
    dispose,
  };
}

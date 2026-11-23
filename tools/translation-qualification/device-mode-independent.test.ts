/// <reference lib="dom" />
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createUiDeviceSettingsGate,
  parseUiDeviceSettings,
} from '../../src/main/translation/ui-device-settings';
import {
  TranslationClientSettingsStore,
  parseClientSettings,
} from '../../src/main/translation/client-settings';
import { createTranslationUiFacade } from '../../src/main/translation/ui-facade';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
const initial = {
  service: 'google' as const,
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual' as const,
  translationPosition: 'after' as const,
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'device-independent-'));
  roots.push(root);
  const file = path.join(root, 'settings.json');
  const store = new TranslationClientSettingsStore(file, initial);
  let selected: NativeInput;
  const document = { getElementById: () => selected, parentNode: null };
  const parent = { parentNode: document, contains: (node: unknown) => node === selected };
  const state = new WeakMap<
    object,
    { trusted: boolean; target: unknown; type: string; phase: number }
  >();
  const checked = new WeakMap<object, boolean>();
  class NativeEvent {
    constructor(type: string) {
      state.set(this, { trusted: false, target: null, type, phase: 0 });
      Object.defineProperty(this, 'isTrusted', {
        get() {
          const entry = state.get(this);
          if (!entry) throw TypeError('品牌不符');
          return entry.trusted;
        },
      });
    }
    get type() {
      return state.get(this)!.type;
    }
    get target() {
      return state.get(this)!.target;
    }
    get eventPhase() {
      return state.get(this)!.phase;
    }
  }
  class NativeInput {
    ownerDocument = document;
    parentNode = parent;
    isConnected = true;
    type = 'checkbox';
    name = 'switch';
    disabled = false;
    getAttribute() {
      return 'switch';
    }
    constructor() {
      checked.set(this, false);
    }
    get checked() {
      return checked.get(this)!;
    }
    set checked(value: boolean) {
      checked.set(this, value);
    }
  }
  selected = new NativeInput();
  const input = selected;
  const listeners = new Map<string, Set<EventListener>>();
  const navigationListeners = new Map<string, Set<EventListener>>();
  class NativeEntry {
    constructor(private readonly number: number) {}
    get id() {
      return 'entry-' + this.number;
    }
    get key() {
      return 'key-' + this.number;
    }
  }
  let currentEntry = new NativeEntry(1);
  class NativeNavigation {
    get currentEntry() {
      return currentEntry;
    }
    addEventListener(type: string, listener: EventListener) {
      if (!navigationListeners.has(type)) navigationListeners.set(type, new Set());
      navigationListeners.get(type)!.add(listener);
    }
    removeEventListener(type: string, listener: EventListener) {
      navigationListeners.get(type)?.delete(listener);
    }
  }
  let records: MutationRecord[] = [];
  class NativeObserver {
    observe() {}
    disconnect() {
      records = [];
    }
    takeRecords() {
      return records.splice(0);
    }
  }
  const owner = {
    document,
    Event: NativeEvent,
    HTMLInputElement: NativeInput,
    Navigation: NativeNavigation,
    NavigationHistoryEntry: NativeEntry,
    navigation: new NativeNavigation(),
    MutationObserver: NativeObserver,
    location: { href: 'aibrowse-translation-ui://client/options.html#advanced' },
    queueMicrotask,
    setTimeout,
    clearTimeout,
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
  };
  const emit = (type: string, event: object = {}) => {
    for (const fn of listeners.get(type) ?? []) fn(event as Event);
  };
  const gate = createUiDeviceSettingsGate(owner as unknown as Window & typeof globalThis);
  let dispatch: NativeEvent | null = null;
  const save = vi.fn(async (revision: number, values: unknown) => store.save(revision, values));
  const facade = createTranslationUiFacade({
    kind: 'options',
    read: async () => ({
      settings: store.read(),
      target: { id: 1, url: 'https://example.test', title: 'fixture' },
    }),
    save,
    command: vi.fn(),
    hasGesture: () => true,
    consumeDeviceSetting: gate.consume,
    report: vi.fn(),
  });
  return {
    file,
    store,
    save,
    gate,
    owner,
    input,
    emit,
    facade,
    capture(value: boolean, trusted = true, activationTrusted = true) {
      input.checked = value;
      const click = new NativeEvent('click');
      state.set(click, { trusted: activationTrusted, type: 'click', target: input, phase: 1 });
      emit('click', click);
      state.get(click)!.phase = 0;
      const event = new NativeEvent('change');
      state.set(event, { trusted, type: 'change', target: input, phase: 1 });
      emit('change', event);
      state.get(event)!.phase = 2;
      dispatch = event;
    },
    endDispatch() {
      if (dispatch) state.get(dispatch)!.phase = 0;
    },
    routeAba(mode: 'both' | 'identity-only' | 'epoch-only' = 'both') {
      const before = currentEntry;
      owner.location.href = 'aibrowse-translation-ui://client/options.html#basic';
      currentEntry = new NativeEntry(2);
      for (const listener of mode === 'identity-only'
        ? []
        : (navigationListeners.get('currententrychange') ?? []))
        listener({} as Event);
      owner.location.href = 'aibrowse-translation-ui://client/options.html#advanced';
      currentEntry = mode === 'epoch-only' ? before : new NativeEntry(3);
      for (const listener of mode === 'identity-only'
        ? []
        : (navigationListeners.get('currententrychange') ?? []))
        listener({} as Event);
    },
    nodeAba() {
      records.push({
        type: 'childList',
        target: document,
        removedNodes: [parent],
      } as unknown as MutationRecord);
    },
    replace() {
      selected = new NativeInput();
    },
    close() {
      gate.dispose();
    },
  };
}

describe('独立鼠标设置类型与存储边界', () => {
  it.each([undefined, null, 0, 1, 'true', {}, [], new Boolean(true)])(
    '拒绝非布尔值 %j',
    (value) => {
      expect(parseUiDeviceSettings({ confirmSupportMouse: value })).toBeNull();
      expect(() => parseClientSettings({ ...initial, confirmSupportMouse: value })).toThrow(
        'invalid',
      );
    },
  );
  it('getter、thenable、symbol、继承字段及稀疏列表不执行且拒绝', () => {
    const touched = vi.fn();
    const objects = [
      Object.defineProperty({}, 'confirmSupportMouse', { enumerable: true, get: touched }),
      { confirmSupportMouse: true, then: touched },
      { confirmSupportMouse: true, [Symbol('extra')]: true },
      Object.assign(Object.create({ marker: true }), { confirmSupportMouse: true }),
      { confirmSupportMouse: true, tempTranslationUrlMatches: Array(1) },
      {
        confirmSupportMouse: true,
        tempTranslationUrlMatches: Object.assign([], { toJSON: touched }),
      },
    ];
    for (const value of objects) expect(parseUiDeviceSettings(value)).toBeNull();
    expect(touched).not.toHaveBeenCalled();
  });
  it('缺省旧v1保持缺省和原字节；单bool CAS新实例重读', () => {
    const f = fixture();
    const old: Partial<typeof initial> = { ...initial };
    delete old.service;
    const bytes = JSON.stringify({ version: 1, revision: 7, values: old });
    fs.writeFileSync(f.file, bytes);
    expect(f.store.read().values).not.toHaveProperty('confirmSupportMouse');
    expect(fs.readFileSync(f.file, 'utf8')).toBe(bytes);
    f.store.save(7, { ...f.store.read().values, confirmSupportMouse: false });
    const reopened = new TranslationClientSettingsStore(f.file, initial);
    expect(reopened.read().values.confirmSupportMouse).toBe(false);
    expect(() => f.store.save(7, { ...initial, confirmSupportMouse: true })).toThrow('conflict');
    f.close();
  });
  it('损坏文件与hardlink不覆盖', () => {
    const f = fixture();
    fs.writeFileSync(f.file, '{broken');
    expect(() => f.store.save(0, { ...initial, confirmSupportMouse: true })).toThrow('corrupt');
    expect(fs.readFileSync(f.file, 'utf8')).toBe('{broken');
    fs.linkSync(f.file, f.file + '.linked');
    expect(() => f.store.save(0, { ...initial, confirmSupportMouse: true })).toThrow('unsafe-path');
    f.close();
  });
});

describe('独立gate到生产facade与Store', () => {
  it.each([true, false])('合法同栈原形状 %s 只消费一次；空数组不存', async (value) => {
    const f = fixture();
    f.capture(value);
    await f.facade.browser.storage.local.set({
      localConfig: { confirmSupportMouse: value, tempTranslationUrlMatches: [] },
    });
    expect(f.save).toHaveBeenCalledOnce();
    expect(f.store.read().values.confirmSupportMouse).toBe(value);
    expect(f.store.read().values).not.toHaveProperty('tempTranslationUrlMatches');
    await expect(
      f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: value } }),
    ).rejects.toThrow('device-event');
    f.close();
  });
  it('合成change不能替代真实回执', async () => {
    const f = fixture();
    f.capture(true, false);
    await expect(
      f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: true } }),
    ).rejects.toThrow();
    expect(f.save).not.toHaveBeenCalled();
    f.close();
  });
  it('根/内层getter拒绝，无序列化触发', async () => {
    const f = fixture();
    const touched = vi.fn();
    for (const value of [
      Object.defineProperty({}, 'localConfig', { enumerable: true, get: touched }),
      {
        localConfig: Object.defineProperty({}, 'confirmSupportMouse', {
          enumerable: true,
          get: touched,
        }),
      },
    ]) {
      await expect(f.facade.browser.storage.local.set(value)).rejects.toThrow();
    }
    expect(touched).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
    f.close();
  });
  it.each(['hashchange', 'popstate', 'pagehide', 'replace', 'checked'] as const)(
    'await期间 %s 失效后不进Store',
    async (kind) => {
      const f = fixture();
      f.capture(true);
      const work = f.facade.browser.storage.local.set({
        localConfig: { confirmSupportMouse: true },
      });
      if (kind === 'replace') f.replace();
      else if (kind === 'checked') f.input.checked = false;
      else f.emit(kind);
      await expect(work).rejects.toThrow('device-retired');
      expect(f.save).not.toHaveBeenCalled();
      f.close();
    },
  );
  it('DM-R1 模拟原生监听器间microtask checkpoint仍须允许当次目标处理器', async () => {
    const f = fixture();
    f.capture(true);
    // Native event callbacks may finish with an empty JS stack before the next listener runs.
    await Promise.resolve();
    await f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: true } });
    expect(f.save).toHaveBeenCalledOnce();
    f.close();
  });
  it('DM-R2 await期间history.pushState route ABA，无hash/popstate也须撤销', async () => {
    const f = fixture();
    f.capture(true);
    const work = f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: true } });
    f.routeAba();
    await expect(work).rejects.toThrow('device-retired');
    expect(f.save).not.toHaveBeenCalled();
    f.close();
  });
  it('DM-R3 程序click派生trusted change不能消费之前普通手势', async () => {
    const f = fixture();
    f.capture(true, true, false);
    await expect(
      f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: true } }),
    ).rejects.toThrow('device-event');
    expect(f.save).not.toHaveBeenCalled();
    f.close();
  });
  it.each(['identity-only', 'epoch-only'] as const)(
    '路由 %s 证据单独足以撤销claim',
    async (mode) => {
      const f = fixture();
      f.capture(true);
      const work = f.facade.browser.storage.local.set({
        localConfig: { confirmSupportMouse: true },
      });
      f.routeAba(mode);
      await expect(work).rejects.toThrow('device-retired');
      expect(f.save).not.toHaveBeenCalled();
      f.close();
    },
  );
  it('dispatch结束后不能调用旧回执；microtask未扩大至任意晚调用', async () => {
    const f = fixture();
    f.capture(true);
    f.endDispatch();
    await expect(
      f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: true } }),
    ).rejects.toThrow('device-event');
    expect(f.save).not.toHaveBeenCalled();
    f.close();
  });
  it('await期间节点祖先移除再放回由待处理MutationRecord撤销', async () => {
    const f = fixture();
    f.capture(true);
    const work = f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: true } });
    f.nodeAba();
    await expect(work).rejects.toThrow('device-retired');
    expect(f.save).not.toHaveBeenCalled();
    f.close();
  });
});

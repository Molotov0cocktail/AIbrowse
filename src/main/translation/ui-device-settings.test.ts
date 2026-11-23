import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranslationClientSettingsStore } from './client-settings';
import { createTranslationUiFacade } from './ui-facade';
import { createUiDeviceSettingsGate, parseUiDeviceSettings } from './ui-device-settings';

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
function fixture(kind: 'options' | 'popup' | 'side-panel' = 'options') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-device-'));
  roots.push(root);
  const file = path.join(root, 'settings.json');
  const store = new TranslationClientSettingsStore(file, initial);
  let gesture = true;
  let receipt: boolean | undefined;
  let current = true;
  const consumeDeviceSetting = vi.fn((value: boolean) => {
    const approved = receipt === value;
    receipt = undefined;
    return approved ? Object.assign(() => current, { dispose() {} }) : null;
  });
  const save = vi.fn(async (revision: number, values: unknown) => store.save(revision, values));
  const create = () =>
    createTranslationUiFacade({
      kind,
      read: async () => ({
        settings: store.read(),
        target: { id: 3, url: 'https://example.test', title: 'fixture' },
      }),
      save,
      command: vi.fn(),
      hasGesture: () => gesture,
      consumeDeviceSetting,
      report: vi.fn(),
    });
  return {
    facade: create(),
    create,
    store,
    file,
    save,
    consumeDeviceSetting,
    setGesture: (value: boolean) => {
      gesture = value;
    },
    approve: (value: boolean) => {
      receipt = value;
    },
    retire: () => {
      current = false;
    },
  };
}
describe('原混合设备开关的窄存储映射', () => {
  it.each([true, false])(
    '原localConfig形状%s经一次真实回执CAS持久化，重开只投影批准字段',
    async (value) => {
      const f = fixture();
      const area = f.facade.browser.storage.local;
      expect(await area.get('localConfig')).toEqual({ localConfig: {} });
      f.approve(value);
      await area.set({
        localConfig: { confirmSupportMouse: value, tempTranslationUrlMatches: [] },
      });
      expect(f.save).toHaveBeenCalledOnce();
      expect(f.consumeDeviceSetting).toHaveBeenCalledExactlyOnceWith(value);
      expect(f.store.read().values).toMatchObject({ ...initial, confirmSupportMouse: value });
      expect(f.store.read().values).not.toHaveProperty('tempTranslationUrlMatches');
      expect(await f.create().browser.storage.local.get('localConfig')).toEqual({
        localConfig: { confirmSupportMouse: value },
      });
      const config = await area.get('fullLocalUserConfig');
      expect(config.fullLocalUserConfig).not.toHaveProperty('confirmSupportMouse');
      await expect(area.set({ localConfig: { confirmSupportMouse: !value } })).rejects.toThrow();
      expect(f.save).toHaveBeenCalledOnce();
    },
  );
  it('其他设置保存保留鼠标偏好，不能从fullLocalUserConfig旁路修改', async () => {
    const f = fixture();
    f.approve(true);
    await f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: true } });
    await f.facade.browser.storage.local.set({
      fullLocalUserConfig: { translationMode: 'translation' },
    });
    expect(f.store.read().values).toMatchObject({
      confirmSupportMouse: true,
      translationMode: 'translation',
    });
    await expect(
      f.facade.browser.storage.local.set({ fullLocalUserConfig: { confirmSupportMouse: false } }),
    ).rejects.toThrow();
    expect(f.store.read().revision).toBe(2);
  });
  it('有普通手势但无专属回执不能写；无手势与错误界面均拒绝', async () => {
    for (const kind of ['options', 'popup', 'side-panel'] as const) {
      const f = fixture(kind);
      const area = f.facade.browser.storage.local;
      await expect(area.set({ localConfig: { confirmSupportMouse: true } })).rejects.toThrow();
      f.approve(true);
      f.setGesture(false);
      await expect(area.set({ localConfig: { confirmSupportMouse: true } })).rejects.toThrow();
      if (kind !== 'options') {
        f.setGesture(true);
        await expect(area.set({ localConfig: { confirmSupportMouse: true } })).rejects.toThrow();
      }
      expect(f.save).not.toHaveBeenCalled();
    }
  });
  it('sync/session不扩展本机开关写权限', async () => {
    const f = fixture();
    for (const area of [f.facade.browser.storage.sync, f.facade.browser.storage.session]) {
      f.approve(true);
      await expect(area.set({ localConfig: { confirmSupportMouse: true } })).rejects.toThrow(
        'device-area',
      );
    }
    expect(f.consumeDeviceSetting).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
  });
  it('并发CAS改变和保存失败不发布localConfig成功通知或覆盖文件', async () => {
    const f = fixture();
    const area = f.facade.browser.storage.local;
    await area.get('localConfig');
    const changed = vi.fn();
    f.facade.browser.storage.onChanged.addListener(changed);
    f.store.save(0, { ...initial, targetLanguage: 'ja' });
    const bytes = fs.readFileSync(f.file);
    f.approve(true);
    await expect(area.set({ localConfig: { confirmSupportMouse: true } })).rejects.toThrow(
      'conflict',
    );
    expect(fs.readFileSync(f.file)).toEqual(bytes);
    expect(changed).not.toHaveBeenCalled();
    expect(await area.get('localConfig')).toEqual({ localConfig: {} });
  });
  it('回执在await读取期间退役则不调用保存，成功通知抛出也不反转已提交结果', async () => {
    const f = fixture();
    f.approve(true);
    const work = f.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: true } });
    f.retire();
    await expect(work).rejects.toThrow('device-retired');
    expect(f.save).not.toHaveBeenCalled();
    const live = fixture();
    live.facade.browser.storage.onChanged.addListener(() => {
      throw Error('fixture');
    });
    live.approve(false);
    await live.facade.browser.storage.local.set({ localConfig: { confirmSupportMouse: false } });
    expect(live.store.read().values.confirmSupportMouse).toBe(false);
  });
  it('localConfig只接受明确布尔和原读取器产生的空列表，拒绝getter/Key/未知字段', async () => {
    const f = fixture();
    const getter = vi.fn(() => true);
    const arrayGetter = vi.fn(() => 0);
    const accessorArray = Object.defineProperty([], '0', { enumerable: true, get: arrayGetter });
    for (const localConfig of [
      {},
      { confirmSupportMouse: undefined },
      { confirmSupportMouse: null },
      { confirmSupportMouse: 'true' },
      { confirmSupportMouse: 1 },
      { confirmSupportMouse: true, apiKey: 'fixture' },
      { confirmSupportMouse: true, tempTranslationUrlMatches: [{ url: 'https://example.test' }] },
      { confirmSupportMouse: true, tempTranslationUrlMatches: accessorArray },
      Object.defineProperty({}, 'confirmSupportMouse', { enumerable: true, get: getter }),
      Object.assign(Object.create({ token: 'fixture' }), { confirmSupportMouse: true }),
    ]) {
      f.approve(true);
      await expect(f.facade.browser.storage.local.set({ localConfig })).rejects.toThrow();
    }
    f.approve(true);
    await expect(
      f.facade.browser.storage.local.set(
        Object.defineProperty({}, 'localConfig', { enumerable: true, get: getter }),
      ),
    ).rejects.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(arrayGetter).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
    expect(f.consumeDeviceSetting).not.toHaveBeenCalled();
  });
});

function gateFixture() {
  const events = new WeakMap<
    object,
    { target: unknown; type: string; trusted: boolean; phase: number }
  >();
  const values = new WeakMap<object, boolean>();
  class NativeEvent {
    constructor(type: string) {
      events.set(this, { target: null, type, trusted: false, phase: 0 });
      Object.defineProperty(this, 'isTrusted', {
        get() {
          const value = events.get(this);
          if (!value) throw TypeError('事件品牌不符');
          return value.trusted;
        },
      });
    }
    get target() {
      return events.get(this)!.target;
    }
    get type() {
      return events.get(this)!.type;
    }
    get eventPhase() {
      return events.get(this)!.phase;
    }
  }
  const document = { getElementById: () => selected };
  class NativeInput {
    ownerDocument = document;
    isConnected = true;
    type = 'checkbox';
    name = 'switch';
    role = 'switch';
    disabled = false;
    getAttribute() {
      return this.role;
    }
    constructor() {
      values.set(this, false);
    }
    get checked() {
      return values.get(this)!;
    }
    set checked(value: boolean) {
      values.set(this, value);
    }
  }
  const input = new NativeInput();
  let selected: NativeInput | null = input;
  const listeners = new Map<string, Set<EventListener>>();
  const tasks = new Map<number, VoidFunction>();
  let nextTask = 0;
  let entryId = 'initial';
  class NativeEntry {
    get id() {
      return entryId;
    }
    get key() {
      return entryId;
    }
  }
  const nativeEntry = new NativeEntry();
  class NativeNavigation {
    get currentEntry() {
      return nativeEntry;
    }
    addEventListener(name: string, fn: EventListener, capture: boolean) {
      owner.addEventListener('navigation:' + name, fn, capture);
    }
    removeEventListener(name: string, fn: EventListener, capture: boolean) {
      owner.removeEventListener('navigation:' + name, fn, capture);
    }
  }
  const observers: NativeObserver[] = [];
  class NativeObserver {
    records: MutationRecord[] = [];
    constructor() {
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.records = [];
    }
    takeRecords() {
      return this.records.splice(0);
    }
  }
  const owner = {
    document,
    Event: NativeEvent,
    HTMLInputElement: NativeInput,
    location: { href: 'aibrowse-translation-ui://client/options.html#advanced' },
    Navigation: NativeNavigation,
    NavigationHistoryEntry: NativeEntry,
    navigation: new NativeNavigation(),
    MutationObserver: NativeObserver,
    setTimeout: (fn: VoidFunction) => {
      tasks.set(++nextTask, fn);
      return nextTask;
    },
    clearTimeout: (id: number) => {
      tasks.delete(id);
    },
    addEventListener: (name: string, fn: EventListener, capture: boolean) => {
      expect(capture).toBe(true);
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(fn);
    },
    removeEventListener: (name: string, fn: EventListener, capture: boolean) => {
      expect(capture).toBe(true);
      expect(listeners.get(name)?.delete(fn)).toBe(true);
    },
  };
  const gate = createUiDeviceSettingsGate(owner as unknown as Window & typeof globalThis);
  const observer = observers[0];
  const emit = (name: string, event: object = {}) => {
    for (const fn of listeners.get(name) ?? []) fn(event as Event);
  };
  let lastEvent: NativeEvent | null = null;
  const dispatch = (type: string, trusted: boolean, target: unknown = input) => {
    const event = new NativeEvent(type);
    events.set(event, { trusted, target, type, phase: 1 });
    emit(type, event);
    return event;
  };
  return {
    gate,
    owner,
    input,
    listeners,
    emit,
    observer,
    tasks,
    navigate: () => {
      entryId = 'next';
    },
    finishDispatch: () => {
      if (lastEvent) events.get(lastEvent)!.phase = 0;
    },
    onlyChange: () => {
      lastEvent = dispatch('change', true);
    },
    removeThenReinsert: () => {
      observer.records.push({
        type: 'childList',
        target: document,
        removedNodes: [input],
      } as unknown as MutationRecord);
    },
    replace: () => {
      selected = new NativeInput();
    },
    flush: () => {
      for (const task of [...tasks.values()]) task();
      tasks.clear();
    },
    change: (
      trusted = true,
      target: unknown = input,
      type = 'change',
      activationTrusted = trusted,
    ) => {
      const click = dispatch('click', activationTrusted, target);
      events.get(click)!.phase = 0;
      lastEvent = dispatch(type, trusted, target);
    },
  };
}
describe('isolated原开关事件回执', () => {
  it('真实当前change只消费一次；已消费claim可跨读取await并仍复验节点', () => {
    const f = gateFixture();
    f.input.checked = true;
    f.change();
    const claim = f.gate.consume(true);
    expect(claim?.()).toBe(true);
    expect(f.gate.consume(true)).toBeNull();
    f.flush();
    expect(claim?.()).toBe(true);
    f.input.isConnected = false;
    expect(claim?.()).toBe(false);
  });
  it('事件派发结束、错值和重复消费均拒绝；新激活令旧claim退役', () => {
    const f = gateFixture();
    f.change();
    f.finishDispatch();
    expect(f.gate.consume(false)).toBeNull();
    f.change();
    expect(f.gate.consume(true)).toBeNull();
    expect(f.gate.consume(false)).toBeNull();
    f.change();
    const claim = f.gate.consume(false);
    f.change();
    expect(claim?.()).toBe(false);
    expect(f.gate.consume(false)?.()).toBe(true);
  });
  it('capture和target之间微任务checkpoint不撤当前派发回执，task清理未消费回执', async () => {
    const f = gateFixture();
    f.change();
    await Promise.resolve();
    expect(f.gate.consume(false)?.()).toBe(true);
    f.change();
    f.flush();
    expect(f.gate.consume(false)).toBeNull();
  });
  it('程序click派生trusted change及只有trusted change均缺真实激活而拒绝', () => {
    const f = gateFixture();
    f.change(true, f.input, 'change', false);
    expect(f.gate.consume(false)).toBeNull();
    f.onlyChange();
    expect(f.gate.consume(false)).toBeNull();
  });
  it('同步导航身份变化与未交付的节点移除记录都拒绝ABA', () => {
    for (const kind of ['navigation', 'node']) {
      const f = gateFixture();
      f.change();
      const claim = f.gate.consume(false);
      expect(claim?.()).toBe(true);
      if (kind === 'navigation') f.navigate();
      else f.removeThenReinsert();
      expect(claim?.()).toBe(false);
    }
  });
  it('claim完成后释放观察器与task，旧release不撤新操作', () => {
    const f = gateFixture();
    f.change();
    const first = f.gate.consume(false);
    f.change();
    const second = f.gate.consume(false);
    first?.dispose();
    expect(second?.()).toBe(true);
    second?.dispose();
    expect(second?.()).toBe(false);
    expect(f.tasks.size).toBe(0);
  });
  it('native getter拒字面伪事件和合成Event，即使有isTrusted:true字段', () => {
    const f = gateFixture();
    f.emit('change', { isTrusted: true, type: 'change', target: f.input });
    expect(f.gate.consume(false)).toBeNull();
    f.change(false);
    expect(f.gate.consume(false)).toBeNull();
    f.change(true, f.input, 'click');
    expect(f.gate.consume(false)).toBeNull();
    f.change(true, { checked: false, type: 'checkbox' });
    expect(f.gate.consume(false)).toBeNull();
  });
  it.each(['connected', 'owner', 'selected', 'type', 'name', 'role', 'disabled', 'route'])(
    '拒绝不符合原控件身份的%s',
    (kind) => {
      const f = gateFixture();
      if (kind === 'connected') f.input.isConnected = false;
      if (kind === 'owner') f.input.ownerDocument = { getElementById: () => f.input };
      if (kind === 'selected') f.replace();
      if (kind === 'type') f.input.type = 'text';
      if (kind === 'name') f.input.name = 'other';
      if (kind === 'role') f.input.role = 'button';
      if (kind === 'disabled') f.input.disabled = true;
      if (kind === 'route') f.owner.location.href += '?unexpected';
      f.change();
      expect(f.gate.consume(false)).toBeNull();
    },
  );
  it('route ABA、新change和原控件被替换令已经消费claim退役', () => {
    for (const kind of ['hashchange', 'popstate', 'change', 'replace']) {
      const f = gateFixture();
      f.change();
      const claim = f.gate.consume(false);
      expect(claim?.()).toBe(true);
      if (kind === 'replace') f.replace();
      else if (kind === 'change') f.change(false);
      else f.emit(kind);
      expect(claim?.()).toBe(false);
    }
  });
  it('checked使用native getter，不执行节点伪造访问器', () => {
    const f = gateFixture();
    const get = vi.fn(() => true);
    Object.defineProperty(f.input, 'checked', { get });
    f.change();
    expect(f.gate.consume(false)?.()).toBe(true);
    expect(get).not.toHaveBeenCalled();
  });
  it('pagehide清理全部capture监听器和观察器且幂等，已捕获和已消费回执均失效', () => {
    const f = gateFixture();
    f.change();
    const claim = f.gate.consume(false);
    f.change();
    f.emit('pagehide');
    f.gate.dispose();
    expect(claim?.()).toBe(false);
    expect(f.gate.consume(false)).toBeNull();
    expect([...f.listeners.keys()].sort()).toEqual([
      'change',
      'click',
      'hashchange',
      'navigation:currententrychange',
      'pagehide',
      'popstate',
    ]);
    expect([...f.listeners.values()].every((set) => set.size === 0)).toBe(true);
  });
  it('空URL列表必须无额外属性/访问器/继承差异，投影不保留URL数据', () => {
    const read = vi.fn();
    const named = Object.defineProperty([], 'extra', { enumerable: true, get: read });
    const inherited = Object.setPrototypeOf([], Object.create(Array.prototype));
    for (const tempTranslationUrlMatches of [named, inherited, [undefined], null, {}])
      expect(
        parseUiDeviceSettings({ confirmSupportMouse: true, tempTranslationUrlMatches }),
      ).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(
      parseUiDeviceSettings({ confirmSupportMouse: true, tempTranslationUrlMatches: [] }),
    ).toEqual({ confirmSupportMouse: true });
  });
});

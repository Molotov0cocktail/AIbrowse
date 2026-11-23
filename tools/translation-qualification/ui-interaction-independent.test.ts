import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTranslationUiFacade,
  type TranslationUiSnapshot,
} from '../../src/main/translation/ui-facade';
import { createClientTrustedInput } from '../../src/main/translation/client-interaction-patch';
import { createTranslationClientFacade } from '../../src/main/translation/client-facade';
import type { TranslationReply } from '../../src/main/translation/text-runtime';

const pairs = [
  ['google', 'google-free', 'google'],
  ['bing', 'bing-free', 'bing'],
  ['custom', 'custom1', 'aibrowse-model'],
] as const;
const selection = (type: string, id: string) => ({
  translationService: type,
  userTranslationServices: { translationService: id },
  translationServiceChangedbyUserAt: '2026-11-07T00:00:00.000Z',
});
function fixture() {
  let snapshot: TranslationUiSnapshot = {
    settings: {
      version: 2,
      revision: 3,
      values: {
        service: 'google',
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
      },
    },
    target: { id: 9, url: 'https://fixture.test', title: 'fixture' },
  };
  const commands: { method: string; service: unknown; revision: number }[] = [];
  const pending: (() => void)[] = [];
  const save = vi.fn(
    async (revision: number, values: TranslationUiSnapshot['settings']['values']) =>
      new Promise<TranslationUiSnapshot['settings']>((resolve, reject) => {
        pending.push(() => {
          if (revision !== snapshot.settings.revision) return reject(Error('CAS conflict'));
          snapshot = { ...snapshot, settings: { version: 2, revision: revision + 1, values } };
          resolve(snapshot.settings);
        });
      }),
  );
  const facade = createTranslationUiFacade({
    read: async () => structuredClone(snapshot),
    save,
    command: async (method) => {
      commands.push({
        method,
        service: snapshot.settings.values.service,
        revision: snapshot.settings.revision,
      });
      return true;
    },
    hasGesture: () => true,
    report() {},
  });
  const set = (data: unknown) =>
    facade.browser.runtime.sendMessage({ payload: { method: 'setUserConfig', data } });
  const send = (method: string, data: unknown = {}) =>
    facade.browser.tabs.sendMessage(9, { payload: { method, data } });
  const update = (id: string) =>
    send('updateTranslationService', { translationService: id, trigger: 'popup' });
  return { facade, set, send, update, pending, commands, save };
}
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());

describe('独立原目录协议与并发审核', () => {
  it.each(pairs)('完整原配置只接受冻结目录并以双字段选择保存 %s/%s', async (type, id, service) => {
    const f = fixture();
    const initial = await f.facade.browser.runtime.sendMessage({
      payload: { method: 'getUserConfig' },
    });
    const config = initial.data as Record<string, unknown>;
    const catalog = config.translationServices as Record<string, Record<string, unknown>>;
    expect(Object.keys(catalog)).toEqual(['google-free', 'bing-free', 'custom1']);
    expect(catalog['google-free']).toMatchObject({ type: 'google', group: 'free' });
    expect(catalog['bing-free']).toMatchObject({ type: 'bing', group: 'free' });
    const saved = f.facade.browser.storage.local.set({
      fullLocalUserConfig: { ...config, ...selection(type, id) },
    });
    await flush();
    expect(f.pending).toHaveLength(1);
    f.pending[0]();
    await saved;
    expect(f.save.mock.calls[0][1].service).toBe(service);
    for (const changed of [
      { ...catalog, google: catalog['google-free'] },
      { ...catalog, 'google-pro': { type: 'google', group: 'pro' } },
      { ...catalog, 'google-free': { ...catalog['google-free'], type: 'custom' } },
      { ...catalog, custom1: { ...catalog.custom1, url: 'https://evil.test' } },
    ]) {
      await expect(
        f.set({ ...config, ...selection(type, id), translationServices: changed }),
      ).rejects.toThrow();
    }
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.commands).toHaveLength(0);
  });

  it.each(pairs)('通知先于双字段保存仍等待正确CAS %s/%s', async (type, id, service) => {
    const f = fixture();
    const updated = f.update(id);
    const saved = f.set(selection(type, id));
    await flush();
    expect(f.pending).toHaveLength(1);
    expect(f.commands).toHaveLength(0);
    f.pending[0]();
    await Promise.all([saved, updated]);
    await f.send('translatePage');
    expect(f.commands).toEqual([{ method: 'translatePage', service, revision: 4 }]);
    const result = await f.facade.browser.runtime.sendMessage({
      payload: { method: 'getUserConfig' },
    });
    expect(result.data).toMatchObject({
      translationService: type,
      userTranslationServices: { translationService: id },
      beta: true,
    });
    expect(result.data).not.toHaveProperty('isPro');
    expect(result.data).not.toHaveProperty('translationServiceChangedbyUserAt');
  });

  const rejected = [
    selection('custom', 'google-free'),
    selection('google', 'custom1'),
    selection('bing-free', 'bing-free'),
    selection('custom1', 'custom1'),
    selection('custom', 'custom2'),
    selection('google', 'google-pro'),
    { translationService: 'custom', userTranslationServices: null },
    {
      translationService: 'google',
      userTranslationServices: { translationService: 'google-free', url: 'https://evil.test' },
    },
    {
      translationService: 'google',
      userTranslationServices: Object.assign(
        { translationService: 'google-free' },
        { [Symbol('extra')]: true },
      ),
    },
    {
      translationService: 'google',
      userTranslationServices: Object.create({ translationService: 'google-free' }),
    },
    {
      translationService: 'google',
      userTranslationServices: {
        get translationService() {
          return 'google-free';
        },
      },
    },
    { userTranslationServices: { translationService: 'custom1' } },
    {
      ...selection('google', 'google-free'),
      translationServiceChangedbyUserAt: '2026-11-07T24:00:00.000Z',
    },
    {
      ...selection('google', 'google-free'),
      translationServiceChangedbyUserAt: '2026-02-29T00:00:00.000Z',
    },
    {
      ...selection('google', 'google-free'),
      translationServices: { google: { url: 'https://evil.test' } },
    },
    { ...selection('google', 'google-free'), isPro: true },
    JSON.parse(
      '{"translationService":"custom","userTranslationServices":{"translationService":"custom1","__proto__":{"isPro":true}}}',
    ) as unknown,
  ];
  it.each(rejected)('恶意/矛盾目录字段不保存且不能继续旧服务 %#', async (data) => {
    const f = fixture();
    await expect(f.set(data)).rejects.toThrow();
    expect(f.save).not.toHaveBeenCalled();
    await expect(f.send('translatePage')).rejects.toThrow();
    expect(f.commands).toHaveLength(0);
  });

  it('非法早期设置关闭旧服务，新的有效选择持久化后才恢复翻译', async () => {
    const f = fixture();
    const getter = vi.fn(() => 'google-free');
    await expect(
      f.set({
        translationService: 'google',
        userTranslationServices: Object.defineProperty({}, 'translationService', {
          enumerable: true,
          get: getter,
        }),
      }),
    ).rejects.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
    await expect(f.send('translatePage')).rejects.toThrow();
    const saved = f.set(selection('custom', 'custom1'));
    await flush();
    expect(f.pending).toHaveLength(1);
    expect(f.commands).toHaveLength(0);
    f.pending[0]();
    await saved;
    await f.send('translatePage');
    expect(f.commands).toEqual([
      { method: 'translatePage', service: 'aibrowse-model', revision: 4 },
    ]);
  });

  it.each([true, false])('真正CAS竞争不会放行失效选择 oldFirst=%s', async (oldFirst) => {
    const f = fixture();
    const first = f.set(selection('bing', 'bing-free')).then(
      () => true,
      () => false,
    );
    const firstUpdate = f.update('bing-free').then(
      () => true,
      () => false,
    );
    await flush();
    const second = f.set(selection('custom', 'custom1')).then(
      () => true,
      () => false,
    );
    const secondUpdate = f.update('custom1').then(
      () => true,
      () => false,
    );
    await flush();
    expect(f.pending).toHaveLength(2);
    f.pending[oldFirst ? 0 : 1]();
    await flush();
    f.pending[oldFirst ? 1 : 0]();
    const outcomes = await Promise.all([first, firstUpdate, second, secondUpdate]);
    expect(outcomes[0]).toBe(oldFirst);
    expect(outcomes[2]).toBe(!oldFirst);
    expect(f.commands).toHaveLength(0);
    if (oldFirst) await expect(f.send('translatePage')).rejects.toThrow();
    else {
      await f.send('translatePage');
      expect(f.commands).toEqual([
        { method: 'translatePage', service: 'aibrowse-model', revision: 4 },
      ]);
    }
  });

  it('通知无保存超时后保持拒绝，即使旧设置本身可翻译', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const update = f.update('custom1').then(
      () => true,
      () => false,
    );
    await flush();
    await vi.advanceTimersByTimeAsync(1501);
    expect(await update).toBe(false);
    await expect(f.send('translatePage')).rejects.toThrow();
    expect(f.commands).toHaveLength(0);
  });
});

describe('独立原生事件品牌审核', () => {
  it('伪对象、自有getter、Proxy和原型伪装不读取敌手isTrusted', () => {
    const allow = createClientTrustedInput({ isActive: () => true });
    let reads = 0;
    const spoof = Object.defineProperty(Object.create(Event.prototype), 'isTrusted', {
      get() {
        reads++;
        return true;
      },
    }) as unknown;
    const hostile = new Proxy(
      {},
      {
        get() {
          reads++;
          return true;
        },
      },
    );
    for (const value of [
      spoof,
      hostile,
      { isTrusted: true },
      new Event('keydown'),
      new Proxy(new Event('mouseup'), {}),
    ])
      expect(allow(value)).toBe(false);
    expect(reads).toBe(0);
  });

  it('不可改原生getter及子原型污染和Reflect.apply替换不改变真假判定', () => {
    const allow = createClientTrustedInput({ isActive: () => true });
    const descriptor = Object.getOwnPropertyDescriptor(Event.prototype, 'isTrusted');
    expect(descriptor?.configurable).toBe(false);
    expect(() =>
      Object.defineProperty(Event.prototype, 'isTrusted', { configurable: true, get: () => true }),
    ).toThrow();
    class SpoofedEvent extends Event {}
    Object.defineProperty(SpoofedEvent.prototype, 'isTrusted', { get: () => true });
    const oldApply = Reflect.apply;
    let actual: boolean;
    try {
      Reflect.apply = () => true;
      actual = allow(new SpoofedEvent('keydown'));
    } finally {
      Reflect.apply = oldApply;
    }
    expect(actual).toBe(false);
  });

  it('原生派发合成鼠标/键盘/触屏事件与旧生命周期均零接受', () => {
    let active = true;
    const allow = createClientTrustedInput({ isActive: () => active });
    const target = new EventTarget();
    let accepted = 0;
    for (const type of ['keydown', 'keyup', 'mousedown', 'mouseup', 'touchstart', 'touchend']) {
      target.addEventListener(type, (event) => {
        if (allow(event)) accepted++;
      });
      target.dispatchEvent(new Event(type));
    }
    active = false;
    target.dispatchEvent(new Event('keydown'));
    expect(accepted).toBe(0);
  });
});

function contentFixture(builtInLocales?: Readonly<Record<string, unknown>>) {
  let resolve!: (result: TranslationReply) => void;
  const response = new Promise<TranslationReply>((done) => {
    resolve = done;
  });
  const cancel = vi.fn(async () => true);
  const facade = createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 1,
      values: {
        service: 'aibrowse-model',
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
      },
    },
    manifest: {},
    documentUrl: 'https://fixture.test',
    builtInLocales,
    getControlledConfig: async (_url, config) => config,
    host: { translate: async () => response, cancel },
  });
  const call = (method: string, data: unknown) =>
    facade.browser.runtime.sendMessage({
      from: 'content:main',
      to: 'background:main',
      payload: { method, data },
    });
  const fetch = () =>
    call('fetch', {
      url: 'https://aibrowse-translation.invalid/text',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text_list: ['Hello'], source_lang: 'en', target_lang: 'zh-CN' }),
    });
  const permit = (id: string) =>
    call('acquirePermit', {
      key: 'custom1',
      limit: 4,
      meta: { requestId: id, reason: 'process-sentence-group' },
    });
  return {
    ...facade,
    call,
    fetch,
    permit,
    cancel,
    finish: () => resolve({ ok: true, translations: [{ id: 'p0', text: '你好' }] }),
  };
}
describe('独立原Uc当前实例取消边界', () => {
  it('未接locale字典时拒绝，不虚构可用资源或开放URL', async () => {
    const f = contentFixture();
    await expect(f.call('getBuiltInI18nLocales', {})).rejects.toThrow();
    expect(() => f.browser.runtime.getURL()).toThrow();
    f.dispose();
  });

  it('传入字典只返回副本，读请求不能覆盖字典或改变配置', async () => {
    const f = contentFixture({ 'zh-CN': { title: '翻译' } });
    const result = await f.call('getBuiltInI18nLocales', { url: 'https://evil.test' });
    const value = result.data as Record<string, { title: string }>;
    value['zh-CN'].title = '攻击';
    expect(await f.call('getBuiltInI18nLocales', {})).toEqual({
      ok: true,
      data: { 'zh-CN': { title: '翻译' } },
    });
    f.dispose();
    await expect(f.call('getBuiltInI18nLocales', {})).rejects.toThrow();
  });
  it.each([
    {},
    { key: null, meta: { reason: 'clean-engine-ctx' } },
    { meta: { reason: 'clean-engine-ctx', requestId: 'other' } },
    { meta: { reason: 'clean-engine-ctx' }, service: 'google' },
    { key: 'google', meta: { reason: 'clean-engine-ctx' } },
    { meta: { reason: 'other' } },
    { meta: Object.create({ reason: 'clean-engine-ctx' }) },
  ])('缺省服务键不扩大到任意理由/范围 %#', async (data) => {
    const f = contentFixture();
    const pending = f.fetch();
    await expect(f.call('clearTranslateQueue', data)).rejects.toThrow();
    expect(f.cancel).not.toHaveBeenCalled();
    f.finish();
    await expect(pending).resolves.toMatchObject({ ok: true });
    f.dispose();
  });

  it.each([false, true])(
    '原Uc取消本实例waiter及晚结果，其他同服务文档不受影响 undefinedKey=%s',
    async (undefinedKey) => {
      vi.useFakeTimers();
      const first = contentFixture(),
        second = contentFixture();
      const a = first.fetch().then(
        () => true,
        () => false,
      );
      const b = second.fetch();
      for (let i = 0; i < 4; i++) await first.permit('r' + i);
      const waiting = first.permit('waiter').then(
        () => true,
        () => false,
      );
      const data = undefinedKey
        ? { key: undefined, meta: { reason: 'clean-engine-ctx' } }
        : { meta: { reason: 'clean-engine-ctx' } };
      await first.call('clearTranslateQueue', data);
      expect(await waiting).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(first.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: 'client_1' });
      expect(second.cancel).not.toHaveBeenCalled();
      await expect(first.permit('next')).resolves.toMatchObject({ ok: true });
      first.finish();
      second.finish();
      expect(await a).toBe(false);
      await expect(b).resolves.toMatchObject({ ok: true });
      first.dispose();
      second.dispose();
    },
  );
});

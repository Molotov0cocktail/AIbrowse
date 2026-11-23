import { it, expect, vi } from 'vitest';
import { createTranslationUiFacade, type TranslationUiSnapshot } from './ui-facade';
import type { UiGlossaryMethod } from './ui-glossary-policy';
it('未支持的原后台调用只返回固定路径类别，正文和未知方法不回显且能力仍拒绝', async () => {
  const f = serviceFixture();
  await expect(f.send('popupEventReport', { key: 'private-sentinel' })).rejects.toThrow(
    'content:popupEventReport',
  );
  await expect(f.send('private-sentinel')).rejects.toThrow('content:unknown');
  await expect(
    f.facade.browser.runtime.sendMessage({
      payload: {
        method: 'markAdBannerFirstShown',
        data: { id: 'private-sentinel' },
      },
    }),
  ).rejects.toThrow('send:markAdBannerFirstShown');
  await expect(
    f.facade.browser.runtime.sendMessage({
      payload: {
        method: 'private-sentinel',
      },
    }),
  ).rejects.toThrow('send:unknown');
  await expect(
    f.facade.browser.storage.local.set({
      immersiveTranslateCacheKey_popup_trial_pro_show_count: 'private-sentinel',
    }),
  ).rejects.toThrow('storage.set:popup-trial-count');
  await expect(f.facade.browser.storage.local.set({ 'private-sentinel': true })).rejects.toThrow(
    'storage.set:unknown',
  );
  expect(f.command).not.toHaveBeenCalled();
  expect(f.pending).toHaveLength(0);
});
function serviceFixture(
  kind: 'popup' | 'options' | 'side-panel' = 'popup',
  entry?: 'hidden' | 'hover' | 'pin',
) {
  let snapshot: TranslationUiSnapshot = {
    settings: {
      version: 2,
      revision: 1,
      values: {
        service: 'google',
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true, ...(entry === undefined ? {} : { sidePanelEntry: entry }) },
      },
    },
    target: { id: 3, url: 'https://example.test', title: 'fixture' },
  };
  const pending: { complete(): void; reject(): void }[] = [];
  const command = vi.fn(async () => true);
  const facade = createTranslationUiFacade({
    kind,
    read: async () => snapshot,
    save: async (revision, values) =>
      new Promise((resolve, reject) =>
        pending.push({
          complete() {
            snapshot = { ...snapshot, settings: { version: 2, revision: revision + 1, values } };
            resolve(snapshot.settings);
          },
          reject() {
            reject(new Error('保存失败'));
          },
        }),
      ),
    command,
    hasGesture: () => true,
    report: vi.fn(),
  });
  const save = (translationService: string) =>
    facade.browser.runtime.sendMessage({
      payload: { method: 'setUserConfig', data: { translationService } },
    });
  const send = (method: string, data: unknown = {}) =>
    facade.browser.tabs.sendMessage(3, { payload: { method, data } });
  return { pending, command, save, send, facade };
}
it('浮球总开关局部保存保留已选侧栏入口，不把缺字段当清除', async () => {
  const f = serviceFixture('popup', 'pin');
  const saved = f.facade.browser.runtime.sendMessage({
    payload: { method: 'setUserConfig', data: { pcFloatBall: { enable: false } } },
  });
  await vi.waitFor(() => expect(f.pending).toHaveLength(1));
  f.pending[0].complete();
  await saved;
  const config = await f.facade.browser.runtime.sendMessage({
    payload: { method: 'getUserConfig' },
  });
  expect(config.data).toMatchObject({ pcFloatBall: { enable: false, sidePanelEntry: 'pin' } });
});
it('浮球局部保存拒绝未知字段及访问器，不进入主进程保存', async () => {
  const f = serviceFixture('popup', 'pin');
  const getter = vi.fn(() => true);
  for (const field of [
    { enable: false, script: 'forged' },
    { enable: false, sidePanelEntry: 'other' },
    Object.defineProperty({}, 'enable', { enumerable: true, get: getter }),
  ])
    await expect(
      f.facade.browser.runtime.sendMessage({
        payload: { method: 'setUserConfig', data: { pcFloatBall: field } },
      }),
    ).rejects.toThrow();
  expect(f.pending).toHaveLength(0);
  expect(getter).not.toHaveBeenCalled();
});
it.each([
  ['google', 'google-free', 'google'],
  ['bing', 'bing-free', 'bing'],
  ['custom', 'custom1', 'aibrowse-model'],
])('原Ic服务双字段%s/%s保存与重读保持宿主映射', async (type, id, service) => {
  const f = serviceFixture();
  const saved = f.facade.browser.runtime.sendMessage({
    payload: {
      method: 'setUserConfig',
      data: {
        translationService: type,
        userTranslationServices: { translationService: id },
        translationServiceChangedbyUserAt: '2026-11-07T00:00:00.000Z',
      },
    },
  });
  const updated = f.send('updateTranslationService', { translationService: id, trigger: 'popup' });
  await vi.waitFor(() => expect(f.pending).toHaveLength(1));
  expect(f.command).not.toHaveBeenCalled();
  f.pending[0].complete();
  await Promise.all([saved, updated]);
  const read = await f.facade.browser.runtime.sendMessage({ payload: { method: 'getUserConfig' } });
  expect(read.data).toMatchObject({
    service,
    translationService: type,
    userTranslationServices: { translationService: id },
    beta: true,
  });
  expect(read.data).not.toHaveProperty('translationServiceChangedbyUserAt');
  expect(read.data).not.toHaveProperty('isPro');
  await f.send('translatePage');
  expect(f.command).toHaveBeenCalledOnce();
});
it('原侧栏生命周期仅空frozen port并只通知一次，通用Port拒绝', async () => {
  const sideLifecycle = vi.fn(async () => true);
  const facade = createTranslationUiFacade({
    kind: 'side-panel',
    read: vi.fn(),
    save: vi.fn(),
    command: vi.fn(),
    hasGesture: () => true,
    report: vi.fn(),
    sideLifecycle,
  });
  const port = facade.browser.runtime.connect({ name: 'side_panel_life_cycle' });
  expect(Object.isFrozen(port)).toBe(true);
  expect(Reflect.ownKeys(port)).toEqual([]);
  facade.browser.runtime.connect({ name: 'side_panel_life_cycle' });
  expect(sideLifecycle).toHaveBeenCalledOnce();
  expect(() => facade.browser.runtime.connect({ name: 'fetchStream' })).toThrow();
  expect(() =>
    facade.browser.runtime.connect({ name: 'side_panel_life_cycle', url: 'https://evil' }),
  ).toThrow();
  expect(() =>
    serviceFixture().facade.browser.runtime.connect({ name: 'side_panel_life_cycle' }),
  ).toThrow();
});
it('lastTranslate仅明确选择字段在内存回读，不保存输入/译文或未接助手与术语语义', async () => {
  const f = serviceFixture('side-panel');
  const value = {
    services: ['google-free'],
    langs: ['zh-CN'],
    sourceLang: 'auto',
    autoDetectLang: 'en',
    professionalModeEnabled: true,
    aiAssistantId: undefined,
    glossaryIds: [],
    text: '',
  };
  await f.facade.browser.storage.local.set({ lastTranslate: value });
  value.services.push('bing-free');
  const result = await f.facade.browser.storage.local.get('lastTranslate');
  expect(result.lastTranslate).toMatchObject({ services: ['google-free'], text: '' });
  expect(f.pending).toHaveLength(0);
  for (const patch of [
    { text: 'user secret' },
    { translatedText: 'output' },
    { glossaryIds: ['custom-a'] },
    { aiAssistantId: 'assistant-1' },
    { apiKey: 'secret' },
  ])
    await expect(
      f.facade.browser.storage.local.set({ lastTranslate: { ...value, ...patch } }),
    ).rejects.toThrow();
  expect(
    await serviceFixture('side-panel').facade.browser.storage.local.get('lastTranslate'),
  ).toEqual({});
  await expect(
    serviceFixture().facade.browser.storage.local.set({ lastTranslate: value }),
  ).rejects.toThrow();
});
it('popup原两次text打开意图均委托宿主真实状态且不传播windowId', async () => {
  const f = serviceFixture();
  const send = (method: string, data: unknown) =>
    f.facade.browser.runtime.sendMessage({ payload: { method, data } });
  expect(
    await send('toggleSidePanel', {
      open: true,
      source: 'popup_ad_banner',
      targetTab: 'text',
      windowId: 222,
    }),
  ).toEqual({ ok: true, data: true });
  expect(
    await send('openSidePanelTab', { trigger: 'popup', openOnly: true, targetTab: 'text' }),
  ).toEqual({ ok: true, data: true });
  expect(f.command.mock.calls).toEqual([
    ['openSidePanel', {}],
    ['openSidePanel', {}],
  ]);
  for (const data of [
    { open: true, source: 'popup', targetTab: 'messages' },
    { open: true, source: 'popup', targetTab: 'text', url: 'https://evil' },
    { open: false, source: 'popup', targetTab: 'text' },
  ])
    await expect(send('toggleSidePanel', data)).rejects.toThrow();
  await expect(
    send('openSidePanelTab', { trigger: 'popup', openOnly: true, targetTab: 'file' }),
  ).rejects.toThrow();
  expect(f.command).toHaveBeenCalledTimes(2);
});
it('side配置免费协议参数固定且不加入权益或密钥', async () => {
  const f = serviceFixture('side-panel');
  const read = await f.facade.browser.runtime.sendMessage({ payload: { method: 'getUserConfig' } });
  expect(read.data).toMatchObject({
    translationServices: {
      google: { enableBrowserApi: true, publicKey: 'aibrowse-public-client', retry: 0 },
      'google-free': { enableBrowserApi: true, publicKey: 'aibrowse-public-client' },
      bing: { concurrencyLimit: 4 },
      custom1: { maxTextGroupLengthPerRequest: 32 },
    },
  });
  expect(read.data).not.toHaveProperty('isPro');
  await expect(
    f.facade.browser.runtime.sendMessage({
      payload: { method: 'fetch', data: { url: 'https://evil' } },
    }),
  ).rejects.toThrow();
});
it.each([
  { translationService: 'google', userTranslationServices: { translationService: 'bing-free' } },
  { translationService: 'custom', userTranslationServices: { translationService: 'custom2' } },
  {
    translationService: 'google',
    userTranslationServices: { translationService: 'google-free', token: 'secret' },
  },
  {
    translationService: 'google',
    userTranslationServices: { translationService: { id: 'google-free' } },
  },
  { translationService: 'google', userTranslationServices: [] },
  { userTranslationServices: { translationService: 'google-free' } },
  { translationService: 'google', translationServiceChangedbyUserAt: '2026-02-30T00:00:00.000Z' },
  { translationService: 'google', userTranslationServices: { translationService: 'google-pro' } },
])('原选择未知/矛盾/嵌套字段拒绝且不放行旧服务 %#', async (data) => {
  const f = serviceFixture();
  await expect(
    f.facade.browser.runtime.sendMessage({ payload: { method: 'setUserConfig', data } }),
  ).rejects.toThrow();
  expect(f.pending).toHaveLength(0);
  await expect(f.send('translatePage')).rejects.toThrow();
  expect(f.command).not.toHaveBeenCalled();
});
it('完整原配置回写保留canonical目录，目录修改与遥测仍拒绝', async () => {
  const f = serviceFixture();
  const read = await f.facade.browser.runtime.sendMessage({ payload: { method: 'getUserConfig' } });
  const config = read.data as Record<string, unknown>;
  expect(Object.keys(config.translationServices as object)).toEqual([
    'google-free',
    'bing-free',
    'custom1',
  ]);
  const saved = f.facade.browser.storage.local.set({
    fullLocalUserConfig: {
      ...config,
      translationService: 'custom',
      userTranslationServices: { translationService: 'custom1' },
      translationServiceChangedbyUserAt: '2026-11-07T00:00:00.000Z',
      updatedAt: '2026-11-07T00:00:00.000Z',
      localUpdatedAt: '2026-11-07T00:00:00.000Z',
    },
  });
  await vi.waitFor(() => expect(f.pending).toHaveLength(1));
  f.pending[0].complete();
  await saved;
  await expect(
    f.facade.browser.storage.local.set({
      fullLocalUserConfig: {
        ...config,
        translationServices: {
          ...(config.translationServices as object),
          'google-pro': { visible: true },
        },
      },
    }),
  ).rejects.toThrow();
  await expect(
    f.send('change_translate_service', { trigger: 'popup', translation_service: 'google_custom1' }),
  ).rejects.toThrow();
  expect(f.pending).toHaveLength(1);
  expect(f.command).not.toHaveBeenCalled();
});
it('原服务通知等匹配CAS完成，通知本身不发正文', async () => {
  const f = serviceFixture();
  const saved = f.save('bing');
  const updated = f.send('updateTranslationService', {
    translationService: 'bing',
    trigger: 'popup',
  });
  let updatedEarly = false;
  void updated.then(() => {
    updatedEarly = true;
  });
  await vi.waitFor(() => expect(f.pending).toHaveLength(1));
  expect(updatedEarly).toBe(false);
  expect(f.command).not.toHaveBeenCalled();
  f.pending[0].complete();
  await Promise.all([saved, updated]);
  expect(f.command).not.toHaveBeenCalled();
  await f.send('translatePage');
  expect(f.command).toHaveBeenCalledOnce();
});
it('原wrt吞掉保存失败后，后继翻译仍拒绝且可还原已有页面', async () => {
  const f = serviceFixture();
  const saved = f.save('bing').catch(() => undefined);
  const updated = f
    .send('updateTranslationService', { translationService: 'bing' })
    .catch(() => undefined);
  await vi.waitFor(() => expect(f.pending).toHaveLength(1));
  f.pending[0].reject();
  await Promise.all([saved, updated]);
  await expect(f.send('translatePage')).rejects.toThrow();
  expect(f.command).not.toHaveBeenCalled();
  await f.send('restorePage');
  expect(f.command).toHaveBeenCalledWith('restorePage', {});
});
it('快速服务变更的旧保存完成不能放行新选择', async () => {
  const f = serviceFixture();
  const first = f.save('bing');
  const oldUpdate = f
    .send('updateTranslationService', { translationService: 'bing' })
    .catch(() => undefined);
  await vi.waitFor(() => expect(f.pending).toHaveLength(1));
  const second = f.save('custom1');
  const update = f.send('updateTranslationService', { translationService: 'custom1' });
  await vi.waitFor(() => expect(f.pending).toHaveLength(2));
  f.pending[0].complete();
  await first;
  await oldUpdate;
  let finished = false;
  const translate = f.send('translatePage').then(() => {
    finished = true;
  });
  await Promise.resolve();
  expect(finished).toBe(false);
  expect(f.command).not.toHaveBeenCalled();
  f.pending[1].complete();
  await Promise.all([second, update, translate]);
  expect(f.command).toHaveBeenCalledOnce();
});
it('未知服务通知被原UI吞错后也不能偷偷继续原服务', async () => {
  const f = serviceFixture();
  await f
    .send('updateTranslationService', { translationService: 'unknown' })
    .catch(() => undefined);
  await expect(f.send('translatePage')).rejects.toThrow();
  expect(f.command).not.toHaveBeenCalled();
});
it('原主按钮toggle只在真实gesture后按宿主状态映射固定命令', async () => {
  const command = vi.fn(async (name: string) => (name === 'getPageStatus' ? 'Original' : true));
  const facade = createTranslationUiFacade({
    read: async () => ({
      settings: {
        version: 1,
        revision: 0,
        values: {
          sourceLanguage: 'auto',
          targetLanguage: 'zh-CN',
          interfaceLanguage: 'zh-CN',
          translationMode: 'dual',
          translationPosition: 'after',
          translationTheme: 'none',
          pcFloatBall: { enable: true },
        },
      },
      target: { id: 3, url: 'http://127.0.0.1/fixture', title: 'test' },
    }),
    save: vi.fn(),
    command,
    hasGesture: () => true,
    report: vi.fn(),
  });
  await facade.browser.tabs.sendMessage(3, {
    from: 'popup:main',
    to: 'content:main:3',
    payload: { method: 'toggleTranslatePage', data: { trigger: 'popup', startedAt: 1 } },
  });
  expect(command.mock.calls.map((call) => call[0])).toEqual(['getPageStatus', 'translatePage']);
});
it('原模式保存真实CAS，密钥/端点/未知写不伪成功', async () => {
  const snapshot: TranslationUiSnapshot = {
    settings: {
      version: 1,
      revision: 7,
      values: {
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
      },
    },
    target: { id: 3, url: 'https://example.com', title: 'test' },
  };
  const save = vi.fn(async (_version: number, values: typeof snapshot.settings.values) => ({
    ...snapshot.settings,
    revision: 8,
    values,
  }));
  const facade = createTranslationUiFacade({
    read: async () => snapshot,
    save,
    command: vi.fn(),
    hasGesture: () => true,
    report: vi.fn(),
  });
  const duplicate = {
    payload: {
      method: 'setUserConfig',
      data: {
        translationMode: 'translation',
        updatedAt: '2026-11-07T00:00:00.000Z',
        localUpdatedAt: '2026-11-07T00:00:00.000Z',
      },
    },
  };
  await Promise.all([
    facade.browser.runtime.sendMessage(duplicate),
    facade.browser.runtime.sendMessage(duplicate),
  ]);
  expect(save).toHaveBeenCalledWith(7, expect.objectContaining({ translationMode: 'translation' }));
  for (const data of [
    { key: 'secret' },
    { token: 'secret' },
    { translationServices: { custom1: { url: 'https://evil' } } },
  ])
    await expect(
      facade.browser.runtime.sendMessage({ payload: { method: 'setUserConfig', data } }),
    ).rejects.toThrow();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1]).not.toHaveProperty('updatedAt');
  const savedBefore = save.mock.calls.length;
  await facade.browser.runtime.sendMessage({
    payload: { method: 'setUserConfig', data: { translationService: 'bing' } },
  });
  expect(save.mock.lastCall?.[1].service).toBe('bing');
  const read = await facade.browser.runtime.sendMessage({ payload: { method: 'getUserConfig' } });
  expect(read.data).toMatchObject({
    translationService: 'bing',
    translationServices: { custom1: { visible: true } },
  });
  await expect(
    facade.browser.runtime.sendMessage({
      payload: { method: 'setUserConfig', data: { translationService: 'https://evil' } },
    }),
  ).rejects.toThrow();
  expect(save).toHaveBeenCalledTimes(savedBefore + 1);
  await expect(
    facade.browser.runtime.sendMessage({
      payload: { method: 'setUserConfig', data: { updatedAt: 'bad', localUpdatedAt: 'bad' } },
    }),
  ).rejects.toThrow();
});
it('原术语RPC原样闭合映射、term不添hash，固定刷新键不开放其他storage', async () => {
  const term = { id: 'custom-a', name: '词库', author: 'self', glossaries: [{ k: 'x', v: 'y' }] };
  const glossary = vi.fn(async (name: UiGlossaryMethod) =>
    name === 'queryTerms'
      ? term
      : name === 'getGlossaryRollbackState'
        ? null
        : name === 'notifyTermsChanged'
          ? '123'
          : [],
  );
  const facade = createTranslationUiFacade({
    read: vi.fn(),
    save: vi.fn(),
    command: vi.fn(),
    glossary,
    hasGesture: () => true,
    report: vi.fn(),
  });
  expect(
    await facade.browser.runtime.sendMessage({
      payload: { method: 'queryTerms', data: 'custom-a' },
    }),
  ).toEqual({ ok: true, data: term });
  expect(glossary).toHaveBeenLastCalledWith('queryTerms', 'custom-a');
  expect(
    await facade.browser.runtime.sendMessage({
      payload: { method: 'getGlossaryRollbackState', data: 'custom-a' },
    }),
  ).toEqual({ ok: true, data: null });
  await facade.browser.storage.local.set({ termsLastSyncTimestamp: '999' });
  expect(glossary).toHaveBeenLastCalledWith('notifyTermsChanged', '999');
  await facade.browser.storage.local.get('termsLastSyncTimestamp');
  expect(glossary).toHaveBeenLastCalledWith('readTermsTimestamp', {});
  await expect(
    facade.browser.storage.local.set({ termsLastSyncTimestamp: '999', token: 'secret' }),
  ).rejects.toThrow();
  await expect(
    facade.browser.runtime.sendMessage({
      payload: { method: 'fetch', data: 'https://example.com' },
    }),
  ).rejects.toThrow();
});
it('原更多功能缺targetTab仅固定source可开text，状态查询来自宿主', async () => {
  const f = serviceFixture();
  const getter = vi.fn(() => 'popup_more_settings');
  await expect(
    f.facade.browser.runtime.sendMessage({
      payload: {
        method: 'toggleSidePanel',
        data: Object.defineProperty({ open: true }, 'source', { enumerable: true, get: getter }),
      },
    }),
  ).rejects.toThrow();
  expect(getter).not.toHaveBeenCalled();
  f.command.mockResolvedValue(false);
  const before = await f.send('getSidePanelViewportSnapshot');
  expect(before).toEqual({ ok: true, data: { kind: 'aibrowse-owned-side', open: false } });
  f.command.mockResolvedValue(true);
  expect(
    await f.facade.browser.runtime.sendMessage({
      payload: {
        method: 'toggleSidePanel',
        data: { open: true, source: 'popup_more_settings', windowId: undefined },
      },
    }),
  ).toEqual({ ok: true, data: true });
  expect(await f.send('isNativeSidePanelVisible', { before: before.data })).toEqual({
    ok: true,
    data: true,
  });
  f.command.mockResolvedValue(false);
  expect(await f.send('isNativeSidePanelVisible', { before: before.data })).toEqual({
    ok: true,
    data: false,
  });
  for (const data of [
    { open: true, source: 'arbitrary' },
    { open: true, source: 'popup_more_settings', targetTab: 'files' },
    { open: true, source: 'popup_more_settings', url: 'https://evil' },
  ])
    await expect(
      f.facade.browser.runtime.sendMessage({ payload: { method: 'toggleSidePanel', data } }),
    ).rejects.toThrow();
  await expect(
    f.send('isNativeSidePanelVisible', { before: { kind: 'viewport', open: true } }),
  ).rejects.toThrow();
});

import { expect, it, vi } from 'vitest';
import {
  uiRejectionLabel,
  uiStorageRejectionLabel,
} from '../../src/main/translation/ui-rejection-label';
import {
  createTranslationUiFacade,
  type TranslationUiSnapshot,
} from '../../src/main/translation/ui-facade';

const secret = 'private-test-value-https://fixture.invalid/?key=redacted';
function fixture(kind: 'popup' | 'options' = 'popup') {
  let gesture = false;
  const snapshot: TranslationUiSnapshot = {
    target: { id: 9, url: 'https://fixture.invalid/', title: 'fixture' },
    settings: {
      version: 2,
      revision: 1,
      values: {
        service: 'google',
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'en',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
      },
    },
  };
  const command = vi.fn(async (method: string, data: unknown) => {
      void method;
      void data;
      return 'Original';
    }),
    save = vi.fn(async () => snapshot.settings),
    report = vi.fn(),
    byokState = vi.fn(async () => ({ hasKey: true }));
  const facade = createTranslationUiFacade({
    kind,
    read: async () => snapshot,
    save,
    command,
    report,
    byokState,
    hasGesture: () => gesture,
  });
  const content = (method: unknown, data: unknown = {}) =>
    facade.browser.tabs.sendMessage(9, { payload: { method, data } });
  const send = (method: unknown, data: unknown = {}) =>
    facade.browser.runtime.sendMessage({ payload: { method, data } });
  return {
    facade,
    content,
    send,
    command,
    save,
    report,
    byokState,
    setGesture: (value: boolean) => {
      gesture = value;
    },
  };
}

it('诊断helper不读取getter或转换未知对象，symbol/恶意字符串只能产生固定unknown', () => {
  const read = vi.fn(() => {
      throw Error(secret);
    }),
    object = Object.defineProperty({}, 'toString', { get: read });
  for (const value of [
    secret,
    Symbol(secret),
    object,
    Object.create({ toString: read }),
    null,
    undefined,
    '\nPopupEventReport\0' + secret,
    'popupEventReport:' + secret,
  ]) {
    expect(uiRejectionLabel('content', value)).toBe('content:unknown');
    expect(uiRejectionLabel('send', value)).toBe('send:unknown');
  }
  const key = 'feature_usage_stats',
    input = Object.defineProperty({}, key, { enumerable: true, get: read });
  expect(uiStorageRejectionLabel('set', input)).toBe('storage.set:usage-statistics');
  expect(uiStorageRejectionLabel('set', { [key]: 1, [Symbol(secret)]: 1 })).toBe(
    'storage.set:unknown',
  );
  expect(
    uiStorageRejectionLabel(
      'set',
      new Proxy(
        {},
        {
          ownKeys: () => {
            throw Error(secret);
          },
        },
      ),
    ),
  ).toBe('storage.set:unknown');
  expect(uiStorageRejectionLabel('remove', object)).toBe('storage.remove:unknown');
  expect(read).not.toHaveBeenCalled();
});

it('实际facade所有新增RPC标签只拒绝且不读取data、不触发功能或保存', async () => {
  const f = fixture(),
    getter = vi.fn(() => {
      throw Error(secret);
    }),
    data = Object.defineProperty({}, 'private', { get: getter });
  const methods = [
    'popupEventReport',
    'getEnableEditTranslationState',
    'invalidateConfigCache',
    'updateGlobalContext',
    'updateImageMenu',
    'updateUninstallUrl',
    'notifyMessageCenterSidePanelBadge',
    'markAdBannerFirstShown',
    'fetch',
    'openAboutPage',
    'autoEnableSubtitleChanged',
    'setCurrentPageLanguageByClient',
    'updateFloatBallEnable',
    secret,
    Symbol(secret),
  ];
  for (const method of methods)
    for (const [name, call] of [
      ['content', f.content],
      ['send', f.send],
    ] as const) {
      const label = typeof method === 'string' && methods.indexOf(method) < 13 ? method : 'unknown';
      await expect(call(method, data)).rejects.toThrow(
        new Error('原版控件暂不支持此操作：' + name + ':' + label),
      );
    }
  expect(getter).not.toHaveBeenCalled();
  expect(f.command).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
  expect(JSON.stringify(f.report.mock.calls)).not.toContain(secret);
});

it('实际storage固定类别不读value/getter，未知和混合key继续拒绝且不保存', async () => {
  const f = fixture(),
    read = vi.fn(() => {
      throw Error(secret);
    });
  const entries = [
    ['immersiveTranslateCacheKey_popup_trial_pro_show_count', 'popup-trial-count'],
    [
      'immersiveTranslateCacheKey_popup_service_recommendation_guide_shown',
      'service-recommendation-guide',
    ],
    [
      'immersiveTranslateStoreKey_popup_selection_translate_drawer_active_tab',
      'selection-drawer-tab',
    ],
    ['immersiveTranslateStoreKey_messageCenterLocalState', 'official-message-center'],
    ['immersiveTranslateStoreKey_language_service_available', 'language-service-state'],
    ['feature_usage_stats', 'usage-statistics'],
    ['userConfigHistory', 'config-history'],
  ] as const;
  for (const [key, label] of entries) {
    await expect(
      f.facade.browser.storage.local.set(
        Object.defineProperty({}, key, { enumerable: true, get: read }),
      ),
    ).rejects.toThrow('storage.set:' + label);
    await expect(f.facade.browser.storage.local.remove(key)).rejects.toThrow(
      'storage.remove:' + label,
    );
    await expect(
      f.facade.browser.storage.local.set({ [key]: secret, other: secret }),
    ).rejects.toThrow('storage.set:unknown');
  }
  for (const value of [
    { [secret]: secret },
    { [Symbol(secret)]: secret },
    Object.create({ feature_usage_stats: secret }),
  ])
    await expect(f.facade.browser.storage.local.set(value)).rejects.toThrow('storage.set:unknown');
  await expect(f.facade.browser.storage.local.clear()).rejects.toThrow('storage.clear:unknown');
  expect(read).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
  expect(JSON.stringify(f.report.mock.calls)).not.toContain(secret);
});

it('原页面命令和BYOK闭合返回/上下文限制不变', async () => {
  const f = fixture();
  await expect(f.content('getPageStatus')).resolves.toEqual({ ok: true, data: 'Original' });
  for (const method of ['translatePage', 'restorePage'])
    await expect(f.content(method)).rejects.toThrow();
  expect(f.command).toHaveBeenCalledTimes(1);
  f.setGesture(true);
  for (const method of ['translatePage', 'restorePage'])
    await expect(f.content(method)).resolves.toEqual({ ok: true, data: 'Original' });
  expect(f.command.mock.calls.map((call) => call[0])).toEqual([
    'getPageStatus',
    'translatePage',
    'restorePage',
  ]);
  await expect(f.send('byokState')).rejects.toThrow('byok-state');
  expect(f.byokState).not.toHaveBeenCalled();
  const options = fixture('options');
  await expect(options.send('byokState')).resolves.toEqual({ ok: true, data: { hasKey: true } });
  await expect(options.send('byokState', { apiKey: secret })).rejects.toThrow('byok-state');
  await expect(options.send('readKey')).rejects.toThrow('send:unknown');
  expect(options.byokState).toHaveBeenCalledTimes(1);
  expect(options.command).not.toHaveBeenCalled();
});

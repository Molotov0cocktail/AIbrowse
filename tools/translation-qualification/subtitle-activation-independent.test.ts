import { expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import { TranslationClientCoordinator } from '../../src/main/translation/client-coordinator';
import type { UserDocumentBinding } from '../../src/main/translation/document-leases';
import type { ClientAssets } from '../../src/main/translation/client-assets';
import type { ClientSettingsSnapshot } from '../../src/main/translation/client-settings';
import type { SubtitleTranslationSession } from '../../src/main/translation/subtitle-session';
import {
  createNativeSubtitleCapability,
  ownsNativeSubtitleCapability,
  createNativeSubtitleContext,
} from '../../src/main/translation/client-subtitle-capability';
import { createClientSubtitleSettingsPolicy } from '../../src/main/translation/client-subtitle-settings';

function fixture(languages = ['en', 'zh-CN']) {
  const identity = {
    tabId: 'tab',
    webContentsId: 1,
    generation: 1,
    navigationSerial: 1,
    loadSerial: 1,
  };
  const settings: ClientSettingsSnapshot = {
    version: 2,
    revision: 1,
    values: {
      service: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'en',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'none',
      pcFloatBall: { enable: true },
    },
  };
  const contents = {
    getURL: () => 'https://fixture.invalid/',
    executeJavaScriptInIsolatedWorld: async (_world: number, scripts: { code: string }[]) =>
      scripts[0].code === 'INSTALL' ? true : { ok: true, data: 'Original' },
  } as unknown as WebContents;
  const activate = vi.fn(async () => true),
    buildScript = vi.fn(() => ({ script: 'INSTALL', patches: [], sha256: 'fixture' }));
  const controller = {
    observeUserDocument: (): UserDocumentBinding => {
      const abort = new AbortController();
      return {
        identity,
        webContents: contents,
        mainFrame: {} as WebFrameMain,
        signal: abort.signal,
        isCurrent: () => !abort.signal.aborted,
        release: () => abort.abort(),
      };
    },
    registerTranslationProjection: () => () => {},
  };
  const coordinator = new TranslationClientCoordinator({
    controller,
    bridge: {
      activate,
      deactivate() {},
      getAuthorization: () => ({ leaseId: 'lease', nonce: 'a'.repeat(32) }),
    },
    assets: {} as ClientAssets,
    readSettings: () => settings,
    inputLanguages: languages,
    resolveAdapter: async () => ({ translate: async (batch) => batch.paragraphs }),
    isOpen: () => true,
    buildScript,
  });
  return {
    coordinator,
    identity,
    settings,
    activate,
    buildScript,
    session: (i = 0) =>
      (activate.mock.calls[i] as unknown[])[5] as SubtitleTranslationSession | undefined,
    capability: (i = 0) => (buildScript.mock.calls[i] as unknown[])[6],
  };
}
const begin = {
  operationId: 'op',
  mediaId: 'm',
  trackId: 't',
  trackRevision: 1,
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  cues: [{ id: 'cue', start: 0, end: 1, text: 'Exact. ' }],
};

it('main身份cap只认可原对象，Proxy/复制/继承/复活同kind都不能授权且不读getter', () => {
  const issued = createNativeSubtitleCapability(),
    getter = vi.fn(() => issued.kind);
  expect(ownsNativeSubtitleCapability(issued)).toBe(true);
  for (const value of [
    new Proxy(issued, {}),
    Object.create(issued),
    { ...issued },
    structuredClone(issued),
    Object.defineProperty({}, 'kind', { get: getter }),
  ])
    expect(ownsNativeSubtitleCapability(value)).toBe(false);
  expect(getter).not.toHaveBeenCalled();
  expect(Object.isFrozen(issued)).toBe(true);
});

it.each(['auto', 'disabled', 'simple'] as const)(
  '%s停用同步abort，重建session/cap且旧token不能复活',
  async (mode) => {
    const f = fixture();
    try {
      await f.coordinator.prepare(f.identity);
      const old = f.session()!;
      expect(old).toBeDefined();
      const capability = f.capability();
      expect(ownsNativeSubtitleCapability(capability)).toBe(true);
      const grant = (await old.begin(begin))!,
        token = { operationId: grant.operationId, generation: grant.generation },
        route = old.resolve(token, 'zh-CN')!;
      expect(old.resolve(token, 'ja')).toBeNull();
      f.settings.revision++;
      if (mode === 'simple') {
        f.settings.values.popupMode = 'simple';
        f.settings.values.simpleModeDisabledFeatures = ['subtitle'];
      } else
        f.settings.values.generalRule = {
          'subtitleRule.add': mode === 'auto' ? { autoEnableSubtitle: false } : { disabled: true },
        };
      const refresh = f.coordinator.refreshSettings();
      expect(route.signal.aborted).toBe(true);
      expect(old.resolve(token, 'zh-CN')).toBeNull();
      await refresh;
      expect(f.session(1)).toBeUndefined();
      expect(ownsNativeSubtitleCapability(f.capability(1))).toBe(true);
      expect(f.capability(1)).not.toBe(capability);
      f.settings.revision++;
      f.settings.values.generalRule = {
        'subtitleRule.add': { autoEnableSubtitle: true, disabled: false },
      };
      f.settings.values.popupMode = 'full';
      f.settings.values.simpleModeDisabledFeatures = [];
      await f.coordinator.refreshSettings();
      expect(f.session(2)).toBeDefined();
      expect(f.session(2)).not.toBe(old);
      expect(old.resolve(token, 'zh-CN')).toBeNull();
      expect(JSON.stringify(f.settings)).not.toContain('native-loaded');
      expect(f.settings.values.generalRule.enableSubtitle).toBeUndefined();
    } finally {
      await f.coordinator.dispose();
    }
  },
);

it('不支持目标语言不创建字幕session，legacy enable=true不绕过语言或auto门', async () => {
  const f = fixture(['en']);
  try {
    f.settings.values.generalRule = { enableSubtitle: true };
    await f.coordinator.prepare(f.identity);
    expect(f.session()).toBeUndefined();
    expect(ownsNativeSubtitleCapability(f.capability())).toBe(true);
  } finally {
    await f.coordinator.dispose();
  }
});

it('未知条件/非空站点rules拒绝，私有clone保留Ke/raw与全部其它引用', () => {
  const policy = createClientSubtitleSettingsPolicy(),
    derive = createNativeSubtitleContext(true);
  const make = () => ({
    targetLanguage: 'zh-CN',
    subtitleTranslateService: 'google',
    config: { rules: [], generalRule: { enableSubtitle: false }, rawUserConfig: {} },
    state: { translationMode: 'dual' },
    rule: { enableSubtitle: false, subtitleRule: { autoEnableSubtitle: true, disabled: false } },
  });
  const original = make(),
    before = JSON.stringify(original),
    derived = derive(original) as ReturnType<typeof make>;
  expect(policy.allowsContext(derived)).toBe(true);
  expect(derived).not.toBe(original);
  expect(derived.rule).not.toBe(original.rule);
  expect(derived.config).toBe(original.config);
  expect(derived.state).toBe(original.state);
  expect(derived.rule.subtitleRule).toBe(original.rule.subtitleRule);
  expect(JSON.stringify(original)).toBe(before);
  for (const value of [
    { ...original, rule: { ...original.rule, condition: { unknown: true } } },
    { ...original, config: { ...original.config, generalRule: { condition: { unknown: true } } } },
    { ...original, config: { ...original.config, rules: [{}] } },
    { ...original, config: { ...original.config, rules: { length: 0 } } },
  ])
    expect(policy.allowsContext(derive(value))).toBe(false);
  original.rule.enableSubtitle = true;
  expect(policy.allowsContext(createNativeSubtitleContext(false)(original))).toBe(false);
});

it('SAC-R1仅接受原默认严格空condition，getter/继承/符号/非枚举/非空均拒绝', () => {
  const policy = createClientSubtitleSettingsPolicy(),
    derive = createNativeSubtitleContext(true);
  const make = (rule: object, generalRule: object) => ({
    rule: { enableSubtitle: false, subtitleRule: { autoEnableSubtitle: true }, ...rule },
    config: { rules: [], generalRule },
  });
  for (const empty of [{}, Object.create(null)]) {
    const original = make({ condition: empty }, { condition: empty });
    expect(policy.allowsContext(derive(original))).toBe(true);
    expect(original.rule.enableSubtitle).toBe(false);
  }
  const getter = vi.fn(() => ({}));
  const inherited = Object.create({ condition: {} });
  for (const bad of [
    { condition: null },
    { condition: [] },
    { condition: { unknown: true } },
    { condition: { [Symbol('unknown')]: true } },
    { condition: Object.create({ unknown: true }) },
    Object.defineProperty({}, 'condition', { get: getter, enumerable: true }),
    Object.defineProperty({}, 'condition', { value: {}, enumerable: false }),
    inherited,
  ]) {
    // Preserve descriptors and prototypes to avoid accidentally normalizing the counterexample.
    const value = make({}, {});
    Object.defineProperties(bad, Object.getOwnPropertyDescriptors(value.rule));
    value.rule = bad as typeof value.rule;
    expect(policy.allowsContext(derive(value))).toBe(false);
    expect(policy.allowsContext(derive(make({}, bad)))).toBe(false);
  }
  expect(getter).not.toHaveBeenCalled();
});

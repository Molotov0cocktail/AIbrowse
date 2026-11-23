import { expect, it, vi } from 'vitest';
import vm from 'node:vm';
import { createClientBackgroundPolicy } from '../../src/main/translation/client-background-policy';
const policy = createClientBackgroundPolicy();
const languages = () => ({ targetLanguage: 'zh-CN', interfaceLanguage: 'en' });

it('本地事实不继承调用者账号/AB/安装/平台声明，输出仅闭合非身份字段', () => {
  const facts = policy.conditions({
    ...languages(),
    isPro: true,
    isMax: true,
    isLogin: true,
    isTeam: true,
    abTag: 'a',
    fakeUserId: 'id',
    installedDays: 7,
    platform: 'safari',
  });
  expect(facts).toEqual({
    isPro: false,
    isMax: false,
    isLogin: false,
    isTeam: false,
    version: '1.34.4',
    versionNumber: 13404,
    platform: 'other',
    isMobile: false,
    isMacOS: false,
    isMacSafari: false,
    ...languages(),
  });
  expect(Object.isFrozen(facts)).toBe(true);
  expect(policy.region()).toEqual({ networkRegion: null, reason: 'official_service_not_used' });
});

it.each(['targetLanguage', 'interfaceLanguage'])('conditions拒绝%s访问器且不执行正文', (field) => {
  const getter = vi.fn(() => 'en');
  const input = Object.defineProperty(languages(), field, { get: getter, enumerable: true });
  expect(() => policy.conditions(input)).toThrow();
  expect(getter).not.toHaveBeenCalled();
});

it('conditions拒绝继承字段和symbol参数，未把prototype当自身metadata', () => {
  expect(() => policy.conditions(Object.create(languages()))).toThrow();
  expect(() => policy.conditions({ ...languages(), [Symbol('foreign')]: true })).toThrow();
});

it.each(['google', 'bing', 'custom1'])(
  'finalize保留本地规则/locale及显式%s用途，冻结远端rule cron',
  (service) => {
    for (const enable of [false, true]) {
      const rule = { key: 'local' },
        locales = ['zh-CN', 'en'];
      const config = {
        translationService: 'unexpected',
        disableRuleUpdate: false,
        rules: [rule],
        locales,
        generalRule: {
          subtitleRule: { autoEnableSubtitle: false },
          selectionTranslation: { enable: !enable, triggerMode: 'icon' },
        },
      };
      const before = JSON.stringify(config);
      const approved = {
        translationService: service,
        inputTranslationService: service,
        mouseHoverTranslationService: service,
        subtitleTranslateService: service,
        generalRule: { 'selectionTranslation.add': { enable, service } },
      };
      const result = policy.finalize(config, approved) as typeof config & {
        inputTranslationService: string;
        mouseHoverTranslationService: string;
        subtitleTranslateService: string;
      };
      expect(result).toMatchObject({
        disableRuleUpdate: true,
        translationService: service,
        inputTranslationService: service,
        mouseHoverTranslationService: service,
        subtitleTranslateService: service,
        generalRule: {
          subtitleRule: { autoEnableSubtitle: false },
          selectionTranslation: { enable, service, triggerMode: 'icon' },
        },
      });
      expect(result.rules).toBe(config.rules);
      expect(result.locales).toBe(locales);
      expect(JSON.stringify(config)).toBe(before);
    }
  },
);

it.each(['config', 'approved', 'nested'])('finalize拒绝%s访问器且不调用它', (where) => {
  const getter = vi.fn(() => true),
    config = { generalRule: { selectionTranslation: { enable: false } } },
    approved = { generalRule: { 'selectionTranslation.add': { enable: true } } };
  if (where === 'config')
    Object.defineProperty(config, 'foreign', { get: getter, enumerable: true });
  else if (where === 'approved')
    Object.defineProperty(approved, 'generalRule', { get: getter, enumerable: true });
  else
    Object.defineProperty(approved.generalRule['selectionTranslation.add'], 'enable', {
      get: getter,
      enumerable: true,
    });
  expect(() => policy.finalize(config, approved)).toThrow();
  expect(getter).not.toHaveBeenCalled();
});

it('policy序列化不依赖外部模块或能力，输入数据与地区未知状态同值', () => {
  const output = vm.runInNewContext(
    `const policy=(${createClientBackgroundPolicy.toString()})(); JSON.stringify({facts:policy.conditions(JSON.parse(input)),region:policy.region()})`,
    { input: JSON.stringify(languages()) },
  ) as string;
  expect(JSON.parse(output)).toEqual({
    facts: policy.conditions(languages()),
    region: policy.region(),
  });
});

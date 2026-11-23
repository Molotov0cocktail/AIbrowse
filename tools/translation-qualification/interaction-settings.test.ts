import { describe, expect, it, vi } from 'vitest';
import { parseClientSettings } from '../../src/main/translation/client-settings';

const initial = {
  service: 'google',
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual',
  translationPosition: 'after',
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
const preferences = {
  popupMode: 'simple',
  simpleModeDisabledFeatures: ['hover', 'input'],
  enableInputTranslation: false,
  enableInputTranslationWithoutTriggerKey: false,
  inputTranslationMode: 'dual',
  inputTargetLanguage: 'ja',
  enableEnToZhInputTargetLang: false,
  inputTranslationService: 'aibrowse-model',
  mouseHoverTranslationService: 'inherit',
  generalRule: {
    mouseHoverHoldKey: 'Ctrl',
    mouseHoverPreferenceKey: 'Ctrl',
    'selectionTranslation.add': {
      enable: true,
      triggerMode: 'mini',
      triggerModeForIcon: 'hover',
      enableWhenSameLanguage: true,
      enableAutoRead: false,
    },
  },
};

describe('原交互偏好闭合持久化资格', () => {
  it('接受原回调字段并保留关闭开关，不给旧设置插入默认', () => {
    expect(parseClientSettings({ ...initial, ...preferences })).toEqual({
      ...initial,
      ...preferences,
    });
    expect(parseClientSettings(initial)).toEqual(initial);
  });
  it('原局部selection.add不抹掉其它设置，也不主动插入原默认项', () => {
    const patch = { generalRule: { 'selectionTranslation.add': { enable: true } } };
    expect(parseClientSettings({ ...initial, ...patch })).toEqual({ ...initial, ...patch });
  });
  it.each(['inherit', 'google', 'bing', 'aibrowse-model'])(
    '输入及悬停可选已资格服务%s，仍不允许端点和Key',
    (service) => {
      expect(
        parseClientSettings({
          ...initial,
          inputTranslationService: service,
          mouseHoverTranslationService: service,
        }),
      ).toMatchObject({ inputTranslationService: service, mouseHoverTranslationService: service });
    },
  );
  it.each([
    { inputTranslationService: 'custom1' },
    { inputTranslationService: 'https://example.test/' },
    { inputTargetLanguage: 'auto' },
    { popupMode: 'unknown' },
    { simpleModeDisabledFeatures: ['input', 'input'] },
    { simpleModeDisabledFeatures: ['unknown'] },
    { generalRule: { selectors: ['body'] } },
    { generalRule: { 'selectionTranslation.add': { html: '<b>bad</b>' } } },
    { generalRule: { 'selectionTranslation.add': { enable: 'true' } } },
    { generalRule: { 'selectionTranslation.add': { triggerMode: 'Other' } } },
    { apiKey: 'synthetic-sentinel' },
  ])('拒绝未资格字段与非法枚举 %#', (patch) => {
    expect(() => parseClientSettings({ ...initial, ...patch })).toThrow('invalid');
  });
  it('新嵌套字段只读data descriptor，不触发getter或继承toJSON', () => {
    const getter = vi.fn(() => true);
    const hostile = [
      Object.defineProperty({}, 'enable', { enumerable: true, get: getter }),
      Object.assign(Object.create({ toJSON: getter }) as object, { enable: true }),
      Object.defineProperty({ enable: true }, 'hidden', { value: true }),
    ];
    for (const field of hostile)
      expect(() =>
        parseClientSettings({
          ...initial,
          generalRule: { 'selectionTranslation.add': field },
        }),
      ).toThrow('invalid');
    expect(getter).not.toHaveBeenCalled();
  });
});

import { expect, it, vi } from 'vitest';
import vm from 'node:vm';
import { createClientSubtitleSettingsPolicy } from './client-subtitle-settings';
import {
  parseClientInteractionSettings,
  mergeClientInteractionSettings,
} from './client-interaction-settings';
import { pickClientInteractionSettings } from './ui-interaction-settings';

it('原字幕自动与禁用是独立add差量，不重绑enableSubtitle字段', () => {
  const input = {
    generalRule: {
      enableSubtitle: true,
      'subtitleRule.add': { autoEnableSubtitle: false, disabled: true },
    },
  };
  expect(parseClientInteractionSettings(input)).toEqual(input);
  expect(pickClientInteractionSettings(input)).toEqual(input);
});

const policy = createClientSubtitleSettingsPolicy();
const context = () => ({
  targetLanguage: 'zh-CN',
  subtitleTranslateService: 'custom1',
  config: {},
  state: {},
  rule: { enableSubtitle: true, subtitleRule: { autoEnableSubtitle: true, disabled: false } },
});

it('缺差量按固定版本已生效默认解释，不把默认写回设置或把工程门冒充自动偏好', () => {
  const input = { generalRule: { enableSubtitle: true } },
    before = structuredClone(input);
  expect(policy.stored(input)).toEqual({
    automatic: true,
    disabled: false,
    modeDisabled: false,
  });
  expect(policy.parseDelta({})).toEqual({});
  expect(input).toEqual(before);
  expect(policy.allowsStored(input)).toBe(true);
  expect(
    policy.allowsStored({ generalRule: { 'subtitleRule.add': { autoEnableSubtitle: true } } }),
  ).toBe(true);
});

it('main同时尊重自动false、禁用true和简单模式，非字幕字段不抹偏好', () => {
  for (const delta of [{ autoEnableSubtitle: false }, { disabled: true }])
    expect(
      policy.allowsStored({ generalRule: { enableSubtitle: true, 'subtitleRule.add': delta } }),
    ).toBe(false);
  expect(policy.allowsStored({ generalRule: { enableSubtitle: true }, popupMode: 'simple' })).toBe(
    true,
  );
  expect(
    policy.allowsStored({
      generalRule: { enableSubtitle: true },
      popupMode: 'simple',
      simpleModeDisabledFeatures: ['subtitle'],
    }),
  ).toBe(false);
  expect(
    policy.allowsStored({
      generalRule: { enableSubtitle: true },
      popupMode: 'simple',
      simpleModeDisabledFeatures: [],
    }),
  ).toBe(true);
});

it('最终ctx遵从原resolved优先和disabled硬门，不仅检查enableSubtitle', () => {
  const current = context();
  expect(policy.allowsContext(current)).toBe(true);
  current.rule.subtitleRule.autoEnableSubtitle = false;
  expect(policy.allowsContext(current)).toBe(false);
  const resolved = {
    ...current,
    rule: {
      ...current.rule,
      subtitleRule: { ...current.rule.subtitleRule, resolvedAutoEnableSubtitle: true },
    },
  };
  expect(policy.allowsContext(resolved)).toBe(true);
  resolved.rule.subtitleRule.disabled = true;
  expect(policy.allowsContext(resolved)).toBe(false);
  expect(
    policy.allowsContext({ ...context(), rule: { enableSubtitle: true, subtitleRule: {} } }),
  ).toBe(false);
});

it('简单模式和尚未资格的非空translationOnlyPattern安全拒绝', () => {
  expect(policy.allowsContext({ ...context(), config: { popupMode: 'simple' } })).toBe(true);
  expect(
    policy.allowsContext({
      ...context(),
      config: { popupMode: 'simple', simpleModeDisabledFeatures: ['subtitle'] },
    }),
  ).toBe(false);
  expect(
    policy.allowsContext({
      ...context(),
      config: { popupMode: 'simple', simpleModeDisabledFeatures: 'subtitle' },
    }),
  ).toBe(false);
  expect(
    policy.allowsContext({
      ...context(),
      config: {
        popupMode: 'full',
        rawUserConfig: { popupMode: 'simple', simpleModeDisabledFeatures: ['subtitle'] },
      },
    }),
  ).toBe(false);
  expect(
    policy.allowsContext({
      ...context(),
      config: { popupMode: 'simple', simpleModeDisabledFeatures: ['input'] },
    }),
  ).toBe(true);
  const current = context();
  expect(
    policy.allowsContext({
      ...current,
      rule: {
        ...current.rule,
        subtitleRule: { ...current.rule.subtitleRule, translationOnlyPattern: ['*'] },
      },
    }),
  ).toBe(false);
});

it('仅两个boolean支持，访问器/未知站点字段/坏原型均拒绝', () => {
  const getter = vi.fn(() => true);
  for (const value of [
    { autoEnableSubtitle: 'false' },
    { disabled: 1 },
    { youtubeAutoEnableSubtitle: true },
    { subtitleSiteOverrides: { test: true } },
    Object.create({ autoEnableSubtitle: true }),
    Object.defineProperty({}, 'disabled', { get: getter, enumerable: true }),
  ])
    expect(() => policy.parseDelta(value)).toThrow('invalid');
  expect(
    policy.allowsContext({
      ...context(),
      rule: {
        enableSubtitle: true,
        subtitleRule: Object.defineProperty({ autoEnableSubtitle: true }, 'disabled', {
          get: getter,
        }),
      },
    }),
  ).toBe(false);
  expect(getter).not.toHaveBeenCalled();
});

it('设置签名不序列化ctx的DOM/循环状态，自动或禁用变化仍撤旧代', () => {
  const current = context(),
    cyclic: { self?: unknown } = {};
  cyclic.self = cyclic;
  const first = policy.signature(current);
  expect(policy.signature({ ...current, mainFrame: cyclic, state: { runtimeCounter: 99 } })).toBe(
    first,
  );
  current.rule.subtitleRule.autoEnableSubtitle = false;
  expect(policy.signature(current)).not.toBe(first);
});

it('字幕设置policy序列化后不依赖main模块或外部常量', () => {
  const result = vm.runInNewContext(
    `const policy=(${createClientSubtitleSettingsPolicy.toString()})();JSON.stringify({stored:policy.stored({generalRule:{enableSubtitle:true}}),allowed:policy.allowsContext(JSON.parse(input))})`,
    { input: JSON.stringify(context()) },
  ) as string;
  expect(JSON.parse(result)).toMatchObject({
    stored: { automatic: true, disabled: false },
    allowed: true,
  });
});

it('单字段字幕更新及其它交互更新都保留旧独立字幕偏好', () => {
  const previous = {
    generalRule: { 'subtitleRule.add': { autoEnableSubtitle: false, disabled: false } },
  };
  expect(
    mergeClientInteractionSettings(previous, {
      generalRule: { 'subtitleRule.add': { disabled: true } },
    }),
  ).toEqual({ generalRule: { 'subtitleRule.add': { autoEnableSubtitle: false, disabled: true } } });
  expect(
    mergeClientInteractionSettings(previous, { generalRule: { mouseHoverHoldKey: 'Alt' } }),
  ).toEqual({ generalRule: { ...previous.generalRule, mouseHoverHoldKey: 'Alt' } });
});

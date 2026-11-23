import { expect, it } from 'vitest';
import vm from 'node:vm';
import {
  createNativeSubtitleCapability,
  ownsNativeSubtitleCapability,
  createNativeSubtitleContext,
} from './client-subtitle-capability';
import { createClientSubtitleSettingsPolicy } from './client-subtitle-settings';

const policy = createClientSubtitleSettingsPolicy();
const context = () => ({
  config: { generalRule: { enableSubtitle: false }, rules: [], rawUserConfig: {} },
  rule: { enableSubtitle: false, subtitleRule: { autoEnableSubtitle: true, disabled: false } },
  state: {},
});
it('固定原默认空condition允许；原ctx与空对象保持不变', () => {
  for (const condition of [{}, Object.create(null)]) {
    const original = context();
    Object.assign(original.rule, { condition });
    Object.assign(original.config.generalRule, { condition });
    const before = JSON.stringify(original);
    expect(policy.allowsContext(createNativeSubtitleContext(true)(original))).toBe(true);
    expect(JSON.stringify(original)).toBe(before);
  }
});
it('条件访问器、symbol、自定义原型、非空与非对象保持拒绝且不调用getter', () => {
  let gets = 0;
  const getter = () => {
    gets++;
    return {};
  };
  for (const owner of ['rule', 'general'] as const) {
    for (const condition of [
      undefined,
      null,
      false,
      [],
      { enableSubtitle: {} },
      { [Symbol('unknown')]: true },
      Object.create({}),
      Object.create({ inherited: true }),
      Object.defineProperty({}, 'hidden', { value: true }),
      Object.defineProperty({}, 'accessor', { get: getter }),
    ]) {
      const original = context(),
        target = owner === 'rule' ? original.rule : original.config.generalRule;
      Object.assign(target, { condition });
      expect(policy.allowsContext(createNativeSubtitleContext(true)(original))).toBe(false);
    }
    const original = context(),
      target = owner === 'rule' ? original.rule : original.config.generalRule;
    Object.defineProperty(target, 'condition', { get: getter, enumerable: true });
    expect(policy.allowsContext(createNativeSubtitleContext(true)(original))).toBe(false);
  }
  expect(gets).toBe(0);
});
it('内部能力依main对象身份，复制对象与页面声明均不能授予', () => {
  const issued = createNativeSubtitleCapability();
  expect(ownsNativeSubtitleCapability(issued)).toBe(true);
  expect(ownsNativeSubtitleCapability(createNativeSubtitleCapability())).toBe(true);
  for (const fake of [undefined, null, true, issued.kind, { ...issued }, structuredClone(issued)])
    expect(ownsNativeSubtitleCapability(fake)).toBe(false);
});
it('缺内部能力时legacy enable为true也不得通过；有能力且默认自动则可用', () => {
  const original = context();
  original.rule.enableSubtitle = true;
  expect(policy.allowsContext(createNativeSubtitleContext(false)(original))).toBe(false);
  original.rule.enableSubtitle = false;
  expect(policy.allowsContext(createNativeSubtitleContext(true)(original))).toBe(true);
});
it('私有派生在检查之前且不修改Ke、raw或任何原设置，保持原嵌套引用', () => {
  const original = context(),
    before = structuredClone(original);
  const derived = createNativeSubtitleContext(true)(original) as typeof original;
  expect(derived).not.toBe(original);
  expect(derived.rule).not.toBe(original.rule);
  expect(derived.config).toBe(original.config);
  expect(derived.rule.subtitleRule).toBe(original.rule.subtitleRule);
  expect(derived.state).toBe(original.state);
  expect(original).toEqual(before);
  expect(derived.rule.enableSubtitle).toBe(true);
});
it.each([
  { autoEnableSubtitle: false },
  { disabled: true },
  { resolvedAutoEnableSubtitle: false },
  { translationOnlyPattern: ['*'] },
])('内部能力不覆盖最终字幕规则 %j', (delta) => {
  const original = context();
  Object.assign(original.rule.subtitleRule, delta);
  expect(policy.allowsContext(createNativeSubtitleContext(true)(original))).toBe(false);
});
it.each([{ enabled: false }, { popupMode: 'simple', simpleModeDisabledFeatures: ['subtitle'] }])(
  '内部能力不覆盖客户端停用或简洁偏好 %j',
  (delta) => {
    const original = context();
    Object.assign(original.config, delta);
    expect(policy.allowsContext(createNativeSubtitleContext(true)(original))).toBe(false);
  },
);
it('条件和未知站点配置不得用晚期enable覆盖冒充预合并', () => {
  for (const mutate of [
    (value: ReturnType<typeof context>) =>
      Object.assign(value.rule, { condition: { enableSubtitle: {} } }),
    (value: ReturnType<typeof context>) =>
      Object.assign(value.config.generalRule, { condition: { unknown: {} } }),
    (value: ReturnType<typeof context>) => Object.assign(value.config, { rules: [{ id: 'site' }] }),
  ]) {
    const original = context();
    mutate(original);
    expect(policy.allowsContext(createNativeSubtitleContext(true)(original))).toBe(false);
  }
});
it('私有派生序列化不依赖main模块，也不接受公共事件作为参数', () => {
  const result = vm.runInNewContext(
    `const derive=(${createNativeSubtitleContext.toString()})(true); JSON.stringify(derive(JSON.parse(input)))`,
    { input: JSON.stringify(context()) },
  );
  expect(policy.allowsContext(JSON.parse(result as string))).toBe(true);
  expect(policy.allowsContext(createNativeSubtitleContext(true)({ detail: context() }))).toBe(
    false,
  );
});

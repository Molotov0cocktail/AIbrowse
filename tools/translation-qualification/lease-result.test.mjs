import test from 'node:test';
import assert from 'node:assert/strict';
import { expected, evaluateLease } from './lease-result.mjs';
const good = () => ({
  version: 2,
  completed: true,
  willQuit: true,
  error: null,
  requests: 24,
  externalAllowed: 0,
  denied: 0,
  outcomes: Object.fromEntries(
    Object.entries(expected).map(([name, keys]) => [
      name,
      {
        ...Object.fromEntries(keys.map((key) => [key, true])),
        ...(name === 'navigation' ? { adapterCalls: 1, lateCode: 'cancelled' } : {}),
      },
    ]),
  ),
});
test('完整闭合证据通过', () => assert.equal(evaluateLease(good(), 0, false), true));
for (const [group, keys] of Object.entries(expected))
  for (const key of keys)
    for (const bad of [false, 1, 'true', null, undefined])
      test(`拒绝 ${group}.${key}=${String(bad)}`, () => {
        const value = good();
        value.outcomes[group][key] = bad;
        assert.equal(evaluateLease(value, 0, false), false);
      });
for (const field of Object.keys(good()))
  test(`拒绝缺失 ${field}`, () => {
    const value = good();
    delete value[field];
    assert.equal(evaluateLease(value, 0, false), false);
  });
for (const bad of [-1, 0, 9, 61, Infinity, '24'])
  test(`拒绝请求数 ${String(bad)}`, () => {
    const value = good();
    value.requests = bad;
    assert.equal(evaluateLease(value, 0, false), false);
  });
test('拒绝非正常退出、超时和额外字段', () => {
  assert.equal(evaluateLease(good(), 1, false), false);
  assert.equal(evaluateLease(good(), 0, true), false);
  assert.equal(evaluateLease({ ...good(), extra: true }, 0, false), false);
});
test('拒绝晚到成功、重复adapter、外发及未正常quit', () => {
  for (const alter of [
    (v) => (v.outcomes.navigation.lateCode = 'success'),
    (v) => (v.outcomes.navigation.adapterCalls = 2),
    (v) => (v.externalAllowed = 1),
    (v) => (v.willQuit = false),
  ]) {
    const value = good();
    alter(value);
    assert.equal(evaluateLease(value, 0, false), false);
  }
});

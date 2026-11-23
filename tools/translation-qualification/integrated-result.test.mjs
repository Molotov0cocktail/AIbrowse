import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateIntegrated, requiredIntegratedChecks } from './integrated-result.mjs';
const valid = () => ({
  completed: true,
  willQuit: true,
  error: null,
  requests: 2,
  sentinelAttempts: 0,
  adapterCalls: 3,
  checks: Object.fromEntries(requiredIntegratedChecks.map((name) => [name, true])),
});
test('完整且正常退出的事实通过', () => assert.equal(evaluateIntegrated(valid(), 0, false), true));
test('缺少检查或空checks拒绝', () => {
  const r = valid();
  delete r.checks.onlyProjection;
  assert.equal(evaluateIntegrated(r, 0, false), false);
  assert.equal(evaluateIntegrated({ ...valid(), checks: {} }, 0, false), false);
});
test('强杀退出错误和缺失willQuit拒绝', () => {
  assert.equal(evaluateIntegrated(valid(), 0, true), false);
  assert.equal(evaluateIntegrated(valid(), 1, false), false);
  assert.equal(evaluateIntegrated({ ...valid(), willQuit: false }, 0, false), false);
});
test('预算与网络反例拒绝', () => {
  assert.equal(evaluateIntegrated({ ...valid(), requests: 101 }, 0, false), false);
  assert.equal(evaluateIntegrated({ ...valid(), sentinelAttempts: 1 }, 0, false), false);
});
test('原56门及新增真实浮球门均不可省略或以truthy替代', () => {
  assert.equal(requiredIntegratedChecks.length, 65);
  for (const name of requiredIntegratedChecks) {
    const missing = valid();
    delete missing.checks[name];
    assert.equal(evaluateIntegrated(missing, 0, false), false, name);
    const truthy = valid();
    truthy.checks[name] = 'true';
    assert.equal(evaluateIntegrated(truthy, 0, false), false, name);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRenderGate } from './controlled-render-result.mjs';
test('空结果、完成或单独拒绝事件不等于渲染通过', () => {
  const r = {
    completed: true,
    error: null,
    outcomes: {
      provider: { events: [{ accepted: false }, { accepted: false }, { accepted: false }] },
    },
  };
  assert.equal(evaluateRenderGate(null, 0).completed, false);
  assert.equal(evaluateRenderGate(r, 1).completed, false);
  assert.equal(evaluateRenderGate(r, 0).providerRejected, false);
  assert.equal(evaluateRenderGate(r, 0).fullBundleQualified, false);
});
test('接收器命中不能由布尔宣称覆盖', () => {
  const r = { requests: ['/provider-css'], outcomes: { outputNoRequests: true } };
  assert.equal(evaluateRenderGate(r, 0).outputNoRequests, false);
});
test('inert零请求需要明确正控时点', () => {
  const r = { outcomes: { inertNoRequests: true, afterInertRequests: ['/fixture', '/inert-img'] } };
  assert.equal(evaluateRenderGate(r, 0).inertNoRequests, false);
});

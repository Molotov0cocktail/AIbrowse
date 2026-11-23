import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFreeLive, FIXTURE } from './free-live-result.mjs';
const identity = {
  programSha256: '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  budget: { totalSeconds: 90, perServiceSeconds: 30, perServiceRequests: 1, totalRequests: 2 },
};
const result = {
  programSha256: identity.programSha256,
  completed: true,
  userData: false,
  userKey: false,
  fallbackCalls: 0,
  totalRequests: 2,
  services: ['google', 'bing'].map((service) => ({
    service,
    targetLanguage: service === 'google' ? 'zh-CN' : 'zh-Hans',
    requests: 1,
    category: 'success',
    durationMs: 1,
    translations: FIXTURE.map((p) => ({ ...p })),
  })),
};
test('协议绿态仍必须人工语义审核，不以200或原文回显称整体通过', () => {
  assert.deepEqual(evaluateFreeLive(result, identity, 0, false, true), {
    protocolPassed: true,
    semanticReview: 'required',
    overallPassed: false,
  });
});
test('缺预算/多请求/缺段/错ID/失败/强杀/源变化一律不通过', () => {
  for (const mutate of [
    (r) => {
      r.totalRequests = 3;
    },
    (r) => {
      r.programSha256 = 'changed';
    },
    (r) => {
      r.services[1].targetLanguage = 'zh-CN';
    },
    (r) => {
      r.totalRequests = -1;
    },
    (r) => {
      r.services[0].durationMs = -1;
    },
    (r) => {
      r.services[0].requests = 2;
    },
    (r) => {
      r.services[0].translations.pop();
    },
    (r) => {
      r.services[0].translations[0].id = 'forged';
    },
    (r) => {
      r.services[1].category = 'http-error';
    },
    (r) => {
      r.completed = false;
    },
  ]) {
    const r = globalThis.structuredClone(result);
    mutate(r);
    assert.equal(evaluateFreeLive(r, identity, 0, false, true).protocolPassed, false);
  }
  for (const args of [
    [result, {}, 0, false, true],
    [result, identity, 1, false, true],
    [result, identity, 0, true, true],
    [result, identity, 0, false, false],
  ])
    assert.equal(evaluateFreeLive(...args).protocolPassed, false);
});

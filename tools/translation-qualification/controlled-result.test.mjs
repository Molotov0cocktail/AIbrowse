import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateControlledContent, evaluateControlledSecurity } from './controlled-result.mjs';
test('空结果不通过', () => {
  assert.equal(evaluateControlledContent(null, 0).completed, false);
  assert.equal(evaluateControlledContent({}, 0).bilingual, false);
  assert.equal(evaluateControlledSecurity(null).domBypassObserved, false);
});
test('完成与原消息成功不能代替实际DOM双语', () => {
  const r = {
    completed: true,
    error: null,
    requests: 2,
    outcomes: { translate: { ok: true }, translated: [{ text: 'source' }] },
  };
  assert.equal(evaluateControlledContent(r, 0).completed, true);
  assert.equal(evaluateControlledContent(r, 0).bilingual, false);
  assert.equal(evaluateControlledContent(r, 0).restored, false);
  assert.equal(evaluateControlledContent(r, 1).completed, false);
});
test('网络API拒绝不能代替DOM外发阻断', () => {
  const r = {
    completed: true,
    error: null,
    outcomes: { world: { fetch: 'rejected', xhr: 'rejected', websocket: 'rejected' } },
  };
  assert.equal(evaluateControlledSecurity(r).apiBlocked, true);
  assert.equal(evaluateControlledSecurity(r).domBypassObserved, false);
  assert.equal(evaluateControlledContent(r, 0).productionSecurity, false);
});

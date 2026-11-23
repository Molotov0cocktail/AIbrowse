/* global structuredClone */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOVER_UI_CHECKS, evaluateHoverUi } from './hover-ui-result.mjs';
test('悬停窗口证据缺任何检查或取消/身份/真实事件均拒绝', () => {
  const batches = ['A green bicycle waits near the library.', 'Hold old synthetic sentence.'].map(
    (text) => ({ targetLanguage: 'zh-CN', paragraphs: [{ id: 'p0', text }] }),
  );
  const r = {
    completed: true,
    willQuit: true,
    error: null,
    checks: Object.fromEntries(HOVER_UI_CHECKS.map((name) => [name, true])),
    network: { denied: 0 },
    typedCalls: [1, 2].map((generation) => ({
      ...batches[generation - 1],
      hoverOperation: { operationId: 'hover-' + generation, generation },
    })),
    hoverEvents: Array.from({ length: 3 }, () => [
      { type: 'keydown', key: 'Alt', trusted: true, altModifier: true },
      { type: 'keyup', key: 'Alt', trusted: true, altModifier: false },
    ]).flat(),
  };
  const e = { exitCode: 0, forced: false },
    a = { requests: 3, providerCalls: 2, rejected: 0, batches, aborted: [1], released: [0, 1] };
  assert(evaluateHoverUi(r, e, true, a));
  for (const name of HOVER_UI_CHECKS) {
    const bad = structuredClone(r);
    bad.checks[name] = false;
    assert(!evaluateHoverUi(bad, e, true, a));
  }
  for (const change of [
    (bad) => {
      bad.hoverEvents = [];
    },
    (bad) => {
      bad.hoverEvents[0].altModifier = false;
    },
    (bad) => {
      bad.hoverEvents[1].altModifier = true;
    },
    (bad) => {
      bad.typedCalls[1].hoverOperation.operationId = 'hover-1';
    },
    (bad) => {
      bad.network.denied = 1;
    },
  ]) {
    const bad = structuredClone(r);
    change(bad);
    assert(!evaluateHoverUi(bad, e, true, a));
  }
  assert(!evaluateHoverUi(r, e, true, { ...a, aborted: [] }));
  assert(!evaluateHoverUi(r, e, true, { ...a, aborted: [0] }));
  assert(!evaluateHoverUi(r, e, true, { ...a, batches: [...batches].reverse() }));
  assert(!evaluateHoverUi(r, e, false, a));
});

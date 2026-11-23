import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SIDE_UI_MINIMUM_CHECKS, evaluateSideUi } from './side-ui-result.mjs';
const report = () => ({
  completed: true,
  willQuit: true,
  error: null,
  checks: Object.fromEntries(SIDE_UI_MINIMUM_CHECKS.map((name) => [name, true])),
  inputs: [{ trusted: true, length: 39 }],
  clicks: Array.from({ length: 6 }, () => ({ actual: { trusted: true, expected: true } })),
  typedCalls: [
    {
      service: 'aibrowse-model',
      generation: 1,
      paragraphs: [{ id: 'p1', text: 'A green bicycle waits near the library.' }],
    },
  ],
  network: { denied: 0 },
});
const execution = { exitCode: 0, forced: false };
const accounting = { requests: 2, providerCalls: 1, rejected: 0 };
test('仅完整首轮诊断证据可通过，缺门与伪输入均拒绝', () => {
  assert(evaluateSideUi(report(), execution, true, accounting));
  for (const name of SIDE_UI_MINIMUM_CHECKS) {
    const value = report();
    delete value.checks[name];
    assert(!evaluateSideUi(value, execution, true, accounting));
  }
  const synthetic = report();
  synthetic.inputs[0].trusted = false;
  assert(!evaluateSideUi(synthetic, execution, true, accounting));
  assert(!evaluateSideUi(report(), execution, false, accounting));
  assert(!evaluateSideUi(report(), { exitCode: 0, forced: true }, true, accounting));
  assert(!evaluateSideUi(report(), execution, true, { ...accounting, providerCalls: 21 }));
});

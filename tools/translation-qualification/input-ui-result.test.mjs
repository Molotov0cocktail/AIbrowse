import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INPUT_UI_CHECKS, INPUT_UI_SEGMENTS, evaluateInputUi } from './input-ui-result.mjs';
function fixture() {
  return {
    report: {
      completed: true,
      willQuit: true,
      error: null,
      checks: Object.fromEntries(INPUT_UI_CHECKS.map((k) => [k, true])),
      network: { denied: 0 },
      typedCalls: Array.from({ length: 5 }, (_, i) => ({
        inputOperation: { operationId: 'input_' + i, generation: i + 1 },
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'p0', text: INPUT_UI_SEGMENTS[i] }],
      })),
      inputs: [
        { event: 'input', trusted: true },
        { event: 'keydown', trusted: true, alt: true, key: 'i' },
      ],
      clicks: [{ actual: { trusted: true, expected: true } }],
    },
    execution: { exitCode: 0, forced: false },
    accounting: {
      requests: 8,
      providerCalls: 5,
      batches: INPUT_UI_SEGMENTS.map((text) => ({
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'p0', text }],
      })),
      rejected: 0,
      aborted: [2, 3, 4],
      released: [0, 1, 2, 3, 4],
    },
  };
}
test('完整合成输入切片通过，稳定身份与每门不可省', () => {
  const f = fixture();
  assert(evaluateInputUi(f.report, f.execution, true, f.accounting));
  for (const k of INPUT_UI_CHECKS) {
    const c = JSON.parse(JSON.stringify(f));
    c.report.checks[k] = false;
    assert(!evaluateInputUi(c.report, c.execution, true, c.accounting));
  }
  assert(!evaluateInputUi(f.report, f.execution, false, f.accounting));
});
test('无真实事件、缺取消、未释放或来源门缺失均不通过', () => {
  for (const change of [
    (f) => (f.report.inputs = []),
    (f) => (f.accounting.aborted = []),
    (f) => (f.accounting.released = []),
    (f) => (f.report.checks.sourceCurrentUi = false),
    (f) => f.report.typedCalls.pop(),
    (f) => (f.accounting.rejected = 1),
    (f) => (f.report.clicks = []),
    (f) => (f.report.typedCalls[0].paragraphs[0].text = 'wrong'),
    (f) => (f.accounting.batches[0].paragraphs[0].text = 'wrong'),
    (f) => (f.report.typedCalls[1].inputOperation.operationId = 'input_0'),
    (f) => (f.accounting.providerCalls = 6),
  ]) {
    const f = fixture();
    change(f);
    assert(!evaluateInputUi(f.report, f.execution, true, f.accounting));
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGlossaryUi, GLOSSARY_UI_CHECKS } from './glossary-ui-result.mjs';

function fixture() {
  return {
    report: {
      completed: true,
      willQuit: true,
      error: null,
      checks: Object.fromEntries(GLOSSARY_UI_CHECKS.map((name) => [name, true])),
      clicks: Array.from({ length: 10 }, () => ({ actual: { trusted: true, expected: true } })),
      inputs: Array.from({ length: 4 }, () => ({ trusted: true, match: true })),
      network: { provider: 0 },
      providerState: { listReceived: true, hasKey: [] },
    },
    execution: { exitCode: 0, forced: false },
    stable: true,
    accounting: { requests: 1, rejected: 0 },
  };
}
function evaluate(value) {
  return evaluateGlossaryUi(value.report, value.execution, value.stable, value.accounting);
}

test('独立判定器逐项缺门不得通过', () => {
  assert.equal(evaluate(fixture()), true);
  for (const key of GLOSSARY_UI_CHECKS) {
    const value = fixture();
    delete value.report.checks[key];
    assert.equal(evaluate(value), false, key);
  }
});

test('独立判定器拒绝不可信动作、无完成、退出失败与预算超限', () => {
  const changes = [
    (v) => {
      v.report.clicks[0].actual.expected = false;
    },
    (v) => {
      v.report.clicks[0].actual.trusted = false;
    },
    (v) => {
      v.report.clicks = [];
    },
    (v) => {
      v.report.inputs[0].match = false;
    },
    (v) => {
      v.report.inputs[0].trusted = false;
    },
    (v) => {
      v.report.inputs = [];
    },
    (v) => {
      v.report.completed = false;
    },
    (v) => {
      v.report.willQuit = false;
    },
    (v) => {
      v.report.error = '失败';
    },
    (v) => {
      v.execution.exitCode = 1;
    },
    (v) => {
      v.execution.forced = true;
    },
    (v) => {
      v.stable = false;
    },
    (v) => {
      v.accounting.requests = 0;
    },
    (v) => {
      v.accounting.requests = 101;
    },
    (v) => {
      v.accounting.requests = 1.5;
    },
    (v) => {
      v.accounting.rejected = 1;
    },
    (v) => {
      v.report.providerState.listReceived = false;
    },
    (v) => {
      v.report.providerState.hasKey = [true];
    },
    (v) => {
      v.report.network.provider = 1;
    },
  ];
  for (const change of changes) {
    const value = fixture();
    change(value);
    assert.equal(evaluate(value), false);
  }
});

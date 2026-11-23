import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGlossaryUi, GLOSSARY_UI_CHECKS } from './glossary-ui-result.mjs';
const fixture = () => ({
  completed: true,
  willQuit: true,
  error: null,
  checks: Object.fromEntries(GLOSSARY_UI_CHECKS.map((name) => [name, true])),
  clicks: Array.from({ length: 8 }, () => ({ actual: { trusted: true, expected: true } })),
  inputs: Array.from({ length: 4 }, () => ({ trusted: true, match: true })),
  network: { provider: 0 },
  providerState: { listReceived: true, hasKey: [false] },
});
test('完整普通入口原UI证据通过', () =>
  assert.equal(
    evaluateGlossaryUi(fixture(), { exitCode: 0, forced: false }, true, {
      requests: 1,
      rejected: 0,
    }),
    true,
  ));
test('缺门、失败、伪点击、伪输入、Provider、强杀及源码漂移不通过', () => {
  const changes = [
    (r) => {
      delete r.checks.created;
    },
    (r) => {
      r.checks.unexpected = false;
    },
    (r) => {
      r.error = 'failure';
    },
    (r) => {
      r.clicks[0].actual.trusted = false;
    },
    (r) => {
      r.inputs[0].trusted = false;
    },
    (r) => {
      r.network.provider = 1;
    },
    (r) => {
      r.willQuit = false;
    },
  ];
  for (const change of changes) {
    const r = fixture();
    change(r);
    assert.equal(
      evaluateGlossaryUi(r, { exitCode: 0, forced: false }, true, { requests: 1, rejected: 0 }),
      false,
    );
  }
  assert.equal(
    evaluateGlossaryUi(fixture(), { exitCode: 0, forced: true }, true, {
      requests: 1,
      rejected: 0,
    }),
    false,
  );
  assert.equal(
    evaluateGlossaryUi(fixture(), { exitCode: 0, forced: false }, false, {
      requests: 1,
      rejected: 0,
    }),
    false,
  );
});

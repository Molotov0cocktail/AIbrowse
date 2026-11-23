import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GLOSSARY_CSV_UI_CHECKS, evaluateGlossaryCsvUi } from './glossary-csv-ui-result.mjs';
const valid = () => ({
  completed: true,
  willQuit: true,
  error: null,
  checks: Object.fromEntries(GLOSSARY_CSV_UI_CHECKS.map((key) => [key, true])),
  clicks: Array.from({ length: 7 }, () => ({ actual: { trusted: true, expected: true } })),
  fileDialogs: Array.from({ length: 5 }, () => ({ expectedOwner: true })),
  network: { provider: 0, denied: 0 },
});
const evaluate = (report) =>
  evaluateGlossaryCsvUi(report, { exitCode: 0, forced: false }, true, { requests: 1, rejected: 0 });
test('完整正常原控件文件场通过', () => assert.equal(evaluate(valid()), true));
test('每一门不可省略或truthy替代', () => {
  for (const key of GLOSSARY_CSV_UI_CHECKS) {
    const missing = valid();
    delete missing.checks[key];
    assert.equal(evaluate(missing), false);
    missing.checks[key] = 'true';
    assert.equal(evaluate(missing), false);
  }
});
test('合成点击、错误owner、额外dialog及网络一律拒绝', () => {
  const click = valid();
  click.clicks[0].actual.trusted = false;
  assert.equal(evaluate(click), false);
  const owner = valid();
  owner.fileDialogs[0].expectedOwner = false;
  assert.equal(evaluate(owner), false);
  const extra = valid();
  extra.fileDialogs.push({ expectedOwner: true });
  assert.equal(evaluate(extra), false);
  const network = valid();
  network.network.provider = 1;
  assert.equal(evaluate(network), false);
  assert.equal(
    evaluateGlossaryCsvUi(valid(), { exitCode: 0, forced: true }, true, {
      requests: 1,
      rejected: 0,
    }),
    false,
  );
  assert.equal(
    evaluateGlossaryCsvUi(valid(), { exitCode: 0, forced: false }, false, {
      requests: 1,
      rejected: 0,
    }),
    false,
  );
  assert.equal(
    evaluateGlossaryCsvUi(valid(), { exitCode: 0, forced: false }, true, {
      requests: 101,
      rejected: 0,
    }),
    false,
  );
});

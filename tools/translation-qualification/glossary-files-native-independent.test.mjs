// Read-only replay of the bounded native evidence; never launch Electron or use the network.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GLOSSARY_CSV_UI_CHECKS, evaluateGlossaryCsvUi } from './glossary-csv-ui-result.mjs';

const evidence = path.resolve('log/translation-integration-20261107');
const root = path.join(evidence, 'glossary-csv-ui-c07110fd-c2df-4206-af76-06ab38d5faee');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const report = read(path.join(root, 'result.json'));
const summary = read(path.join(root, 'summary.json'));
const input = read(path.join(root, 'input.json'));
const execution = read(path.join(root, 'execution.json'));
const accounting = read(path.join(root, 'accounting.json'));
const bindingReview = read(path.join(evidence, 'glossary-files-native-binding-review.json'));
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const evaluate = (value = report, state = execution, stable = true, budget = accounting) =>
  evaluateGlossaryCsvUi(value, state, stable, budget);

test('独立native原件：841项现场绑定收据对应run输入及审核源码，当前判定器仍同摘要', () => {
  assert.equal(bindingReview.count, 841);
  assert.equal(bindingReview.allMatch, true);
  assert.equal(bindingReview.reviewedSourceMatches, true);
  assert.equal(bindingReview.files.length, Object.keys(input.binding).length);
  for (const entry of bindingReview.files) {
    assert.equal(entry.matches, true);
    assert.equal(entry.sha256, input.binding[entry.path]);
  }
  for (const file of [
    'tools/translation-qualification/glossary-csv-ui-result.mjs',
    'tools/translation-qualification/glossary-csv-ui-harness.cjs',
  ])
    assert.equal(sha(file), input.binding[file]);
});

test('独立native原件：实际16门、正常退出与一条有界本机请求成立', () => {
  assert.deepEqual(Object.keys(report.checks).sort(), [...GLOSSARY_CSV_UI_CHECKS].sort());
  assert.equal(Object.keys(report.checks).length, 16);
  assert.equal(evaluate(), true);
  assert.equal(summary.pass, true);
  assert.equal(summary.stable, true);
  assert.deepEqual(execution, { exitCode: 0, forced: false });
  assert.deepEqual(accounting, { requests: 1, rejected: 0 });
  assert.deepEqual(summary.accounting, accounting);
  assert.equal(report.willQuit, true);
});

test('独立native原件：八次原控件可信点击、五次精确父窗口文件对话框、状态顺序闭合', () => {
  assert.equal(report.clicks.length, 8);
  for (const click of report.clicks) {
    assert.equal(click.actual.trusted, true);
    assert.equal(click.actual.expected, true);
  }
  assert.deepEqual(
    report.clicks.map((click) => click.label),
    ['设置', 'AI 术语库', '新建术语库', 'csv 导入', '导出', '导入', '导入', '导入'],
  );
  assert.equal(report.fileDialogs.length, 5);
  for (const item of report.fileDialogs) {
    assert.equal(item.ownerId, 5);
    assert.equal(item.expectedOwner, true);
    assert.deepEqual(item.filters, [
      {
        name: item.kind === 'save' ? 'CSV 文件' : '术语文件',
        extensions: item.kind === 'save' ? ['csv'] : ['csv', 'txt'],
      },
    ]);
    if (item.kind === 'open') assert.deepEqual(item.properties, ['openFile']);
    else assert.equal(item.defaultPath, 'csv qualification_glossary.csv');
  }
  assert.deepEqual(
    report.operations
      .filter((operation) => operation.method === 'glossaryFile')
      .map((operation) => operation.fileStatus),
    ['saved', 'exported', 'saved', 'cancelled', null],
  );
});

test('独立native原件：同文档路由ABA发生于最后pending操作，拒绝晚返回', () => {
  const last = report.operations.findLastIndex((operation) => operation.method === 'glossaryFile');
  assert.equal(report.operations[last].returned, true);
  assert.equal(report.operations[last].ok, false);
  const [away, back] = report.navigations.slice(-2);
  assert.equal(away.isMainFrame, true);
  assert.equal(back.isMainFrame, true);
  assert.equal(away.isSameDocument, true);
  assert.equal(back.isSameDocument, true);
  assert.equal(away.operationIndex, last + 1);
  assert.equal(back.operationIndex, last + 1);
  assert.equal(away.url, 'aibrowse-translation-ui://client/options.html#terms');
  assert.ok(back.url.startsWith(away.url + '/custom-'));
  assert.equal(report.checks.navigationRetired, true);
});

test('独立native原件：最终Store仅三次提交，导出安全前缀和65字节逐字核对', () => {
  const store = read(path.join(root, 'profile/translation/glossaries.json'));
  assert.equal(store.revision, 3);
  assert.equal(store.terms.length, 2);
  assert.ok(store.terms.some((term) => term.id === 'default'));
  const custom = store.terms.find((term) => term.id.startsWith('custom-'));
  assert.equal(custom.name, 'csv qualification');
  assert.deepEqual(custom.glossaries, [{ k: 'nebula replaced', v: '替换星云', tl: 'zh-CN' }]);
  const file = path.join(root, 'fixtures/export.csv');
  assert.equal(
    fs.readFileSync(file, 'utf8'),
    "source,target,tgt_lng\r\nnebula,星云,zh-CN\r\n'=1+1,'+SUM(A1),zh-CN",
  );
  assert.equal(fs.statSync(file).size, 65);
  assert.equal(report.exported.bytes, 65);
  assert.equal(sha(file), report.exported.sha256);
  for (const capture of report.captures) assert.equal(sha(capture.file), capture.sha256);
});

test('独立native判定：缺门、错误退出、强杀、漂移、非可信点击、错误owner、网络异常不可通过', () => {
  for (const name of GLOSSARY_CSV_UI_CHECKS) {
    const missing = globalThis.structuredClone(report);
    delete missing.checks[name];
    assert.equal(evaluate(missing), false);
    missing.checks[name] = 'true';
    assert.equal(evaluate(missing), false);
  }
  for (const mutate of [
    (value) => {
      value.completed = false;
    },
    (value) => {
      value.willQuit = false;
    },
    (value) => {
      value.error = 'failure';
    },
    (value) => {
      value.clicks[0].actual.trusted = false;
    },
    (value) => {
      value.clicks[0].actual.expected = false;
    },
    (value) => {
      value.fileDialogs[0].expectedOwner = false;
    },
    (value) => {
      value.fileDialogs.pop();
    },
    (value) => {
      value.network.denied = 1;
    },
    (value) => {
      value.network.provider = 1;
    },
  ]) {
    const bad = globalThis.structuredClone(report);
    mutate(bad);
    assert.equal(evaluate(bad), false);
  }
  assert.equal(evaluate(report, { exitCode: 1, forced: false }), false);
  assert.equal(evaluate(report, { exitCode: 0, forced: true }), false);
  assert.equal(evaluate(report, execution, false), false);
  for (const requests of [0, 101, -1, 1.5])
    assert.equal(evaluate(report, execution, true, { requests, rejected: 0 }), false);
});

test('独立native历史：首次default初始化失败仍被拒绝，不因正常退出误报通过', () => {
  const old = path.join(evidence, 'glossary-csv-ui-d6760093-3611-4dcc-9420-842314049a6f');
  const oldReport = read(path.join(old, 'result.json'));
  assert.equal(read(path.join(old, 'summary.json')).pass, false);
  assert.equal(
    evaluate(
      oldReport,
      read(path.join(old, 'execution.json')),
      true,
      read(path.join(old, 'accounting.json')),
    ),
    false,
  );
  assert.ok(
    oldReport.operations.some(
      (operation) => operation.glossary === 'saveTermsIfCurrent' && operation.ok === false,
    ),
  );
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import C from './selection-ui-contract.cjs';
import scenarioModule from './selection-ui-scenario.cjs';
const runner = fs.readFileSync('tools/translation-qualification/input-ui-run.mjs', 'utf8'),
  harness = fs.readFileSync('tools/translation-qualification/input-ui-harness.cjs', 'utf8');
const parse = (text) =>
  ts.createSourceFile('tool.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const runnerAst = parse(runner),
  harnessAst = parse(harness);
function nodes(ast, accept) {
  const result = [];
  const visit = (node) => {
    if (accept(node)) result.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return result;
}
const declaration = (ast, name) =>
  nodes(ast, (n) => ts.isVariableDeclaration(n) && n.name.getText(ast) === name)[0];
const argumentCode =
  runner.slice(runner.indexOf('const args ='), runner.indexOf('const root =')) +
  ';({scenario,mode,selectionStage})';
const args = (values) =>
  JSON.parse(
    JSON.stringify(
      vm.runInNewContext(argumentCode, { process: { argv: ['node', 'runner', ...values] } }),
    ),
  );
test('实际CLI解析保留input/hover/diagnostic并闭合两个selection阶段', () => {
  for (const [input, expected] of [
    [[], { scenario: 'input', mode: 'FULL' }],
    [['--hover'], { scenario: 'hover', mode: 'FULL' }],
    [['--diagnostic'], { scenario: 'input', mode: 'DIAGNOSTIC_ONLY' }],
    [['--hover', '--diagnostic'], { scenario: 'hover', mode: 'DIAGNOSTIC_ONLY' }],
    [['--diagnostic', '--hover'], { scenario: 'hover', mode: 'DIAGNOSTIC_ONLY' }],
    [['--selection'], { scenario: 'selection', mode: 'FULL', selectionStage: 'positive' }],
    [['--selection-full'], { scenario: 'selection', mode: 'FULL', selectionStage: 'full' }],
    [
      ['--selection', '--diagnostic'],
      { scenario: 'selection', mode: 'DIAGNOSTIC_ONLY', selectionStage: 'positive' },
    ],
    [
      ['--diagnostic', '--selection'],
      { scenario: 'selection', mode: 'DIAGNOSTIC_ONLY', selectionStage: 'positive' },
    ],
  ])
    assert.deepEqual(args(input), expected);
  for (const input of [
    ['--selection', '--selection-full'],
    ['--selection', '--hover'],
    ['--selection-full', '--hover'],
    ['--selection-full', '--diagnostic'],
    ['--selection', '--selection'],
    ['--hover', '--hover'],
    ['--unknown'],
  ])
    assert.throws(() => args(input), undefined, input.join(' '));
});
test('实际binding含全部selection工具、fixture设置只作用selection', () => {
  const binding = vm.runInNewContext(
    declaration(runnerAst, 'binding').initializer.getText(runnerAst),
    {
      sources: [],
      tree: () => [],
      originalInputSource: 'original',
      hash: () => 'bound',
      scenario: 'input',
    },
  );
  for (const name of [
    'contract.cjs',
    'scenario.cjs',
    'result.mjs',
    'result.test.mjs',
    'original.test.mjs',
    'integration.test.mjs',
    'delivery.cjs',
    'delivery.test.mjs',
  ])
    assert.equal(binding['tools/translation-qualification/selection-ui-' + name], 'bound');
  const literal = nodes(
    harnessAst,
    (n) =>
      ts.isObjectLiteralExpression(n) &&
      n.properties.some((p) => p.name?.getText(harnessAst) === 'values') &&
      n.properties.some((p) => p.name?.getText(harnessAst) === 'revision'),
  )[0];
  const read = (scenario) =>
    vm.runInNewContext('(' + literal.getText(harnessAst) + ')', {
      input: { scenario },
      require: (name) => {
        assert.equal(name, './selection-ui-contract.cjs');
        return C;
      },
    }).values;
  assert.deepEqual(read('selection').generalRule, C.settings);
  assert.equal(read('hover').generalRule.mouseHoverHoldKey, 'Alt');
  assert.equal(read('input').generalRule, undefined);
  assert(runner.includes("scenario === 'selection' ? selectionContract.fixture : ''"));
});
test('实际typed采集保持三purpose的operation身份，不误记无purpose调用', () => {
  const branch = nodes(
    harnessAst,
    (n) =>
      ts.isIfStatement(n) &&
      n.expression.getText(harnessAst).includes("channel === 'translation-content:translate'"),
  )[0].getText(harnessAst);
  for (const purpose of ['selectionOperation', 'inputOperation', 'hoverOperation']) {
    const report = { typedCalls: [] },
      operation = { operationId: 'owned', generation: 1 },
      payload = {
        requestId: 'request',
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'p0', text: C.source }],
        [purpose]: operation,
      };
    vm.runInNewContext(branch, {
      channel: 'translation-content:translate',
      args: [payload],
      report,
    });
    assert.equal(report.typedCalls.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(report.typedCalls[0])), payload);
  }
  const report = { typedCalls: [] };
  vm.runInNewContext(branch, {
    channel: 'translation-content:translate',
    args: [{ requestId: 'unowned' }],
    report,
  });
  assert.equal(report.typedCalls.length, 0);
});
test('实际selection分支在鼠标设置后，只有CDP attach/detach，不进入input/hover trace；失败仍detach', async () => {
  const run = nodes(harnessAst, (n) => ts.isFunctionDeclaration(n) && n.name?.text === 'run')[0];
  const branches = Array.from(run.body.statements),
    index = branches.findIndex(
      (n) =>
        ts.isIfStatement(n) &&
        n.expression.getText(harnessAst) === "input.scenario === 'selection'",
    );
  assert(index > 0);
  assert.equal(branches[index - 1].getText(harnessAst), 'await prepareMouseMode(page, popupView);');
  const code = branches[index].getText(harnessAst);
  assert(!code.includes('sendCommand'));
  assert(!code.includes('attachInputTrace'));
  assert(!code.includes('attachHoverTrace'));
  for (const fails of [false, true]) {
    const calls = [],
      report = {},
      input = { scenario: 'selection', selectionStage: 'positive', mode: 'FULL' };
    let attached = false;
    const page = {
      isDestroyed: () => false,
      debugger: {
        isAttached: () => attached,
        attach: () => {
          attached = true;
          calls.push('attach');
        },
        detach: () => {
          attached = false;
          calls.push('detach');
        },
      },
    };
    const context = {
      input,
      page,
      report,
      assert,
      win: {},
      tab: {},
      check() {},
      until() {},
      delay() {},
      invoke() {},
      capture() {},
      persist() {
        calls.push('persist');
      },
      live() {},
      root: 'fixture',
      app: { quit: () => calls.push('quit') },
      require: (name) => {
        assert.equal(name, './selection-ui-scenario.cjs');
        return async (options) => {
          assert.equal(options.selectionStage, 'positive');
          calls.push('scenario');
          if (fails) throw Error('scenario failure');
        };
      },
    };
    const pending = vm.runInNewContext('(async()=>{' + code + '})()', context);
    if (fails) await assert.rejects(pending, /scenario failure/);
    else await pending;
    assert.equal(attached, false);
    assert.deepEqual(
      calls,
      fails
        ? ['attach', 'scenario', 'detach']
        : ['attach', 'scenario', 'detach', 'persist', 'quit'],
    );
    assert.equal(report.completed, !fails ? true : undefined);
  }
  assert(harness.includes('optionsWindow.isDestroyed() && options.isDestroyed()'));
  assert(harness.includes("page.executeJavaScript('document.hasFocus()')"));
});
test('CDP三鼠标事件映射的按键位与坐标闭合，非鼠标/非左键拒绝', () => {
  const map = scenarioModule.selectionMouseEvent;
  assert.deepEqual(map({ type: 'mouseMove', x: 12, y: 34 }), {
    type: 'mouseMoved',
    x: 12,
    y: 34,
    button: 'none',
    buttons: 0,
    clickCount: 0,
    pointerType: 'mouse',
  });
  assert.equal(map({ type: 'mouseMove', button: 'left', x: 12, y: 34 }).buttons, 1);
  assert.equal(
    map({ type: 'mouseDown', button: 'left', clickCount: 1, x: 12, y: 34 }).type,
    'mousePressed',
  );
  assert.equal(map({ type: 'mouseDown', button: 'left', clickCount: 1, x: 12, y: 34 }).buttons, 1);
  assert.equal(map({ type: 'mouseUp', button: 'left', clickCount: 1, x: 12, y: 34 }).buttons, 0);
  for (const event of [
    { type: 'keyDown', x: 1, y: 2 },
    { type: 'mouseMove', x: NaN, y: 2 },
    { type: 'mouseMove', x: -1, y: 2 },
    { type: 'mouseMove', button: 'right', x: 1, y: 2 },
    { type: 'mouseDown', button: 'left', clickCount: 2, x: 1, y: 2 },
    { type: 'mouseUp', x: 1, y: 2 },
  ])
    assert.throws(() => map(event));
});

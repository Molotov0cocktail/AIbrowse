import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const parse = (file) =>
  ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
function findOne(ast, predicate) {
  const found = [];
  const visit = (node) => {
    if (predicate(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.equal(found.length, 1);
  return found[0];
}
test('原输入导航取消场景调用实际preload的nav.navigate且仅一次', async () => {
  const preload = parse('src/preload/index.ts');
  const property = findOne(
    preload,
    (node) => ts.isPropertyAssignment(node) && node.name.getText(preload) === 'nav',
  );
  const source = parse('tools/translation-qualification/input-ui-harness.cjs');
  const call = findOne(
    source,
    (node) =>
      ts.isCallExpression(node) &&
      node.expression.getText(source) === 'invoke' &&
      node.arguments[1]?.getText(source) === "'navigate'",
  );
  const calls = [];
  const invokeMain = async (channel, payload) => {
    calls.push({ channel, payload });
    return true;
  };
  const code = ts.transpileModule('const nav=' + property.initializer.getText(preload), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const nav = new Function('invoke', 'IPC', code + ';return nav;')(invokeMain, {
    NavNavigate: 'nav:navigate',
  });
  const bridge = { nav, tabs: {} };
  const invoke = (namespace, method, ...args) => bridge[namespace][method](...args);
  const actual = new Function('invoke', 'tab', 'input', 'return ' + call.getText(source));
  assert.equal(
    await actual(invoke, { id: 'fixture-tab' }, { base: 'http://127.0.0.1:12345' }),
    true,
  );
  assert.deepEqual(calls, [
    {
      channel: 'nav:navigate',
      payload: { tabId: 'fixture-tab', input: 'http://127.0.0.1:12345/next' },
    },
  ]);
});

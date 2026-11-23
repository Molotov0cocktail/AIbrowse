// Independent actual-handler composition and destructive-evidence tests. No native launch.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performance } from 'node:perf_hooks';
import { Buffer } from 'node:buffer';
import ts from 'typescript';
import { evaluateByokUi, requiredChecks } from './byok-ui-result.mjs';
import C from './byok-ui-contract.cjs';
const parse = (file) =>
  ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
function find(ast, predicate) {
  const nodes = [];
  function visit(node) {
    if (predicate(node)) nodes.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(nodes.length, 1);
  return nodes[0].getText(ast);
}
const wrapperAst = parse('tools/translation-qualification/input-ui-harness.cjs');
const wrapper = find(
  wrapperAst,
  (node) => ts.isBinaryExpression(node) && node.left.getText(wrapperAst) === 'ipcMain.handle',
);
const hostAst = parse('src/main/translation/ui-host.ts');
const registration = find(
  hostAst,
  (node) =>
    ts.isCallExpression(node) &&
    node.expression.getText(hostAst) === 'ipc.handle' &&
    node.arguments[0]?.getText(hostAst) === 'TRANSLATION_UI_CHANNEL',
);
const hostJs = ts.transpileModule(registration, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const authorAst = parse('tools/translation-qualification/byok-ui-result.test.mjs');
const fixtureFn = find(
  authorAst,
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'fixture',
);
function fixture() {
  const args = vm.runInNewContext('(' + fixtureFn + ')()', { requiredChecks, C });
  // Establish coherent owners before testing destruction, unlike the author's positive fixture.
  args[0].byok.nativeOpens.forEach((open, i) => {
    open.id = i === 0 ? 10 : 11;
    open.requests[0].senderId = open.id;
  });
  assert.equal(evaluateByokUi(...args), true);
  return args;
}
for (const [method, raw, wanted] of [
  ['byokOpen', true, true],
  ['byokState', { hasKey: true }, true],
  ['byokState', { hasKey: false }, false],
])
  test('真实产品包络经过实际观察器:' + method + '/' + wanted, async () => {
    const report = { operations: [] },
      ipcMain = {};
    let invoke;
    vm.runInNewContext(wrapper, {
      ipcMain,
      report,
      probePerformance: performance,
      persist() {},
      win: undefined,
      handle: (_channel, handler) => {
        invoke = handler;
      },
    });
    const context = vm.createContext({
      ipc: ipcMain,
      TRANSLATION_UI_CHANNEL: 'translation-ui:request',
      authority: { handle: async () => raw },
    });
    vm.runInContext(hostJs, context);
    const frame = { url: C.route },
      sender = { id: 10, mainFrame: frame };
    const result = await invoke({ sender, senderFrame: frame }, { method, data: {} });
    assert.equal(result.ok, true);
    assert.equal(report.byokRequests[0].returned, true);
    assert.equal(report.byokRequests[0].ok, true);
    assert.equal(report.byokRequests[0].result, wanted);
  });

test('一致身份结构正控', () => assert.equal(evaluateByokUi(...fixture()), true));
for (const [name, mutate] of [
  [
    'missing-click-indices',
    (r) =>
      r.byok.steps.forEach((step) => {
        delete step.clickIndex;
      }),
  ],
  [
    'reused-one-click-for-all-actions',
    (r) =>
      r.byok.steps.forEach((step) => {
        if (Number.isInteger(step.clickIndex)) step.clickIndex = 0;
      }),
  ],
  [
    'reopened-actions-use-destroyed-owner',
    (r) => {
      for (const open of r.byok.nativeOpens.slice(1)) {
        open.id = 10;
        open.requests[0].senderId = 10;
      }
    },
  ],
  [
    'all-opens-reuse-initial-main-receipt',
    (r) => {
      for (const open of r.byok.nativeOpens) {
        open.id = 10;
        open.requests = [r.byokRequests[0]];
        open.requestsStart = 0;
        open.requestsEnd = 1;
      }
    },
  ],
  [
    'hidden-steps-have-no-phase-or-owner',
    (r) => {
      for (const step of r.byok.steps.filter((step) => step.phase.endsWith('Hidden'))) {
        step.phase = 'fakeHidden';
        step.id = 999;
      }
    },
  ],
  [
    'main-receipt-time-is-infinite',
    (r) => {
      r.byok.nativeOpens[0].requests[0].receivedAtMs = Infinity;
      r.byok.nativeOpens[0].requests[0].returnedAtMs = Infinity;
    },
  ],
  [
    'native-send-return-before-send',
    (r) => {
      r.byok.nativeOpens[0].sends[0].atMs = 9000;
    },
  ],
])
  test('独立破坏例应拒绝:' + name, () => {
    const args = fixture();
    mutate(args[0]);
    assert.equal(evaluateByokUi(...args), false);
  });

test('实际凭据观测不能把明文base64当作合成新Key的DPAPI证据', () => {
  const ast = parse('tools/translation-qualification/byok-ui-scenario.cjs');
  const declaration = find(
    ast,
    (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'credential',
  );
  const bytes = Buffer.from(
    JSON.stringify({
      providers: {
        'openai-compatible': Buffer.from('byok-fixture-independent').toString('base64'),
      },
    }),
  );
  const read = vm.runInNewContext('(()=>{const ' + declaration + ';return credential;})()', {
    path: { join: () => 'synthetic-profile/credentials.json' },
    profile: 'synthetic-profile',
    fs: {
      lstatSync: () => ({
        isFile: () => true,
        isSymbolicLink: () => false,
        nlink: 1,
        size: bytes.length,
      }),
      readFileSync: () => bytes,
    },
    secretBytes: Buffer.from('byok-fixture-independent'),
    hash: () => 'a'.repeat(64),
  });
  assert.throws(() => read(), '未加密的base64不应被凭据观测接受为DPAPI存储证据');
});

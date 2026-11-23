import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { build } from 'esbuild';

const source = fs.readFileSync(process.argv[2], 'utf8');
const sourceSha256 = createHash('sha256').update(source).digest('hex');
if (sourceSha256 !== 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058')
  throw Error('原options身份不符');
const bundle = await build({
  entryPoints: ['src/main/translation/ui-glossary-file-patch.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const api = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
);
const code = process.argv.includes('--original') ? source : api.patchGlossaryFileUi(source);
new vm.Script(code); // Syntax only: never execute the whole original program in main.
const ast = ts.createSourceFile('options.js', code, ts.ScriptTarget.Latest, true);
const find = (node, predicate) => {
  if (predicate(node)) return node;
  let found;
  ts.forEachChild(node, (child) => {
    if (!found) found = find(child, predicate);
  });
  return found;
};
const fn = (name) =>
  find(ast, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
const prop = (node, name) =>
  find(
    node,
    (item) => ts.isPropertyAssignment(item) && item.name.getText(ast) === name,
  )?.initializer.getText(ast);
const variable = (node, name) =>
  find(
    node,
    (item) => ts.isVariableDeclaration(item) && item.name.getText(ast) === name,
  )?.initializer.getText(ast);
const scenarios = [];
for (const status of ['saved', 'cancelled', 'failed']) {
  const calls = [],
    refresh = [],
    alerts = [],
    navigation = { href: '#terms' };
  let oldPicker = 0,
    hashes = 0,
    repeatSave = 0;
  const term = { id: 'custom-csv', glossaries: [{ k: 'nebula', v: '星云' }] };
  const context = vm.createContext({
    __aibrowseGlossaryFile: api.runGlossaryFileAction,
    browser: {
      runtime: {
        sendMessage: async (input) => {
          calls.push(input.payload.data);
          return status === 'failed'
            ? { ok: false }
            : {
                ok: true,
                data: status === 'saved' ? { status, term, hash: 'a'.repeat(64) } : { status },
              };
        },
      },
    },
    r: () => {},
    i: () => {},
    a: () => {},
    T: () => oldPicker++,
    s: (key) => key,
    alert: () => alerts.push('error'),
    window: { location: navigation },
  });
  // The original tU list callback is invoked directly, including its cancellation branch.
  context.r = false;
  await vm.runInContext('(' + prop(fn('tU'), 'onImport') + ')()', context);
  const list = {
    calls: calls.length,
    navigated: navigation.href === '#terms/custom-csv',
    oldPicker,
    alerts: alerts.length,
  };
  calls.length = 0;
  alerts.length = 0;
  Object.assign(context, {
    n: term,
    q: { current: false },
    D: null,
    P: false,
    L: null,
    C: () => {},
    St: () => alerts.push('error'),
    t: (key) => key,
    Q: { current: null },
    Qr: async () => {
      hashes++;
      return 'a'.repeat(64);
    },
    r: (value) => refresh.push(value),
    A: () => {},
    Ja: () => repeatSave++,
  });
  // J is the actual canonical refresh (Qr, Q.current, r); W/Ja are deliberately not used.
  context.J = vm.runInContext('(' + variable(fn('nU'), 'J') + ')', context);
  const replace = prop(fn('nU'), 'onImportFile');
  if (replace) await vm.runInContext('(' + replace + ')()', context);
  else {
    context.document = { getElementById: () => ({ click: () => oldPicker++ }) };
    const originalClick = find(
      fn('s3e'),
      (node) =>
        ts.isPropertyAssignment(node) &&
        node.name.getText(ast) === 'onClick' &&
        node.initializer.getText(ast).includes('getElementById("import-glossary")'),
    );
    await vm.runInContext('(' + originalClick.initializer.getText(ast) + ')()', context);
  }
  scenarios.push({
    status,
    list,
    replaceCalls: calls.length,
    replaceRequest: calls[0] ?? null,
    refreshes: refresh.length,
    hashes,
    repeatSave,
    alerts: alerts.length,
    lockReleased: context.q.current === false,
  });
}
let exportCalls = 0,
  exportRefresh = 0,
  oldDownloads = 0;
const exportContext = vm.createContext({
  __aibrowseGlossaryFile: api.runGlossaryFileAction,
  n: { id: 'custom-csv' },
  q: { current: false },
  D: null,
  P: false,
  L: null,
  C: () => {},
  St: () => {},
  t: (x) => x,
  J: () => exportRefresh++,
  browser: {
    runtime: {
      sendMessage: async (message) => {
        if (message.payload.data.kind === 'export' && message.payload.data.id === 'custom-csv')
          exportCalls++;
        return { ok: true, data: { status: 'exported' } };
      },
    },
  },
  e: [],
  i: 'fixture',
  x_: () => '',
  Blob: class {},
  URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
  document: {
    createElement: () => ({ click: () => oldDownloads++ }),
    body: { appendChild: () => {}, removeChild: () => {} },
  },
  setTimeout: (callback) => callback(),
});
const exportProp = prop(fn('nU'), 'onExportFile');
if (exportProp)
  exportContext.__aibrowseExportFile = vm.runInContext('(' + exportProp + ')', exportContext);
await vm.runInContext('(' + variable(fn('s3e'), 'W') + ')()', exportContext);
const pass =
  exportCalls === 1 &&
  exportRefresh === 0 &&
  oldDownloads === 0 &&
  scenarios.every(
    (row) =>
      row.list.oldPicker === 0 &&
      row.list.calls === 1 &&
      row.replaceCalls === 1 &&
      row.replaceRequest?.kind === 'replace' &&
      row.replaceRequest.id === 'custom-csv' &&
      row.repeatSave === 0 &&
      row.lockReleased &&
      (row.status === 'saved'
        ? row.list.navigated && row.refreshes === 1 && row.hashes === 1 && row.alerts === 0
        : !row.list.navigated &&
          row.refreshes === 0 &&
          row.alerts === (row.status === 'failed' ? 1 : 0)),
  );
console.log(
  JSON.stringify(
    {
      sourceSha256,
      patchCount: api.GLOSSARY_FILE_UI_PATCHES.length,
      scenarios,
      exportCalls,
      exportRefresh,
      oldDownloads,
      pass,
      boundary: '仅实际原callback/canonical刷新离线重放；无native或文件对话框证明',
    },
    null,
    2,
  ),
);
process.exitCode = pass ? 0 : 1;

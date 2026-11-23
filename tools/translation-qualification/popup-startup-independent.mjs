// Independently bind the one-expression delta to the pinned original popup effect.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import process from 'node:process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';
import { defaultProgramPath } from './subtitle-original.mjs';
import { hash, identities } from './client-background-prototype.mjs';
const directory = path.dirname(defaultProgramPath()),
  log = 'log/translation-integration-20261107/';
const bundled = await build({
  stdin: {
    contents:
      "export {CLIENT_BACKGROUND_PLAN} from './src/main/translation/client-background-plan';export {clientBackgroundPatches,patchBackgroundUi} from './src/main/translation/client-background-patch';export {createTranslationUiFacade} from './src/main/translation/ui-facade';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const api = module.exports;
const oldModule = { exports: {} };
new Function(
  'module',
  'exports',
  ts.transpileModule(fs.readFileSync(log + 'popup-startup-before-background-plan.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText,
)(oldModule, oldModule.exports);
const oldPlan = oldModule.exports.CLIENT_BACKGROUND_PLAN,
  rows = [],
  assemblies = {};
let popup;
for (const file of Object.keys(identities)) {
  const bytes = fs.readFileSync(path.join(directory, file), 'utf8');
  assert.equal(hash(bytes), identities[file][0]);
  const plan = api.CLIENT_BACKGROUND_PLAN[file],
    old = oldPlan[file];
  assert.equal(plan.sha256, old.sha256);
  const added = plan.entries.filter(
    (e) => !old.entries.some((p) => JSON.stringify(p) === JSON.stringify(e)),
  );
  assert.equal(added.length, file === 'popup.js' ? 1 : 0);
  for (const entry of old.entries)
    assert.ok(plan.entries.some((e) => JSON.stringify(e) === JSON.stringify(entry)));
  const patches = api.clientBackgroundPatches(bytes, file);
  assert.equal(patches.length, plan.entries.length);
  if (file !== 'content_main.js') {
    const assembled = api.patchBackgroundUi(bytes, bytes, file);
    new vm.Script(assembled.script);
    assemblies[file] = assembled.sha256;
  }
  rows.push({
    name: file + ' preserves all existing exact patch entries',
    oldEntries: old.entries.length,
    newEntries: plan.entries.length,
    pass: true,
  });
  if (file === 'popup.js')
    popup = {
      bytes,
      patch: patches.find((p) => p.name.includes('skip-popup-startup-telemetry')),
      entry: added[0],
    };
}
assert.equal(
  rows.reduce((n, r) => n + r.oldEntries, 0),
  28,
);
assert.equal(
  rows.reduce((n, r) => n + r.newEntries, 0),
  29,
);
const ast = ts.createSourceFile('popup', popup.bytes, 99, true),
  nodes = [];
function visit(n) {
  nodes.push(n);
  ts.forEachChild(n, visit);
}
visit(ast);
const one = (predicate) => {
  const found = nodes.filter(predicate);
  assert.equal(found.length, 1);
  return found[0];
};
const effect = one(
  (n) =>
    ts.isCallExpression(n) &&
    n.expression.getText(ast) === 'ce' &&
    n.arguments[0]?.getText(ast).includes('key:"show_popup"'),
);
const call = one(
  (n) =>
    ts.isCallExpression(n) && n.getStart(ast) === popup.entry.start && n.end === popup.entry.end,
);
assert.equal(call.getText(ast), 'I0("popupEventReport",!1,{key:"show_popup",params:{}})');
assert.equal(popup.patch.after, 'void 0');
const original = effect.getText(ast),
  patched = original.replace(popup.patch.before, popup.patch.after);
const i0 = one((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'I0').getText(ast),
  dispatch = one(
    (n) => ts.isMethodDeclaration(n) && n.name.getText(ast) === 'dispatchMessage',
  ).getText(ast);
const commandCalls = [],
  reports = [],
  facade = api.createTranslationUiFacade({
    kind: 'popup',
    hasGesture: () => true,
    read: async () => ({
      target: { id: 9, url: 'https://fixture.invalid/', title: 'fixture' },
      settings: {
        version: 2,
        revision: 1,
        values: {
          service: 'google',
          sourceLanguage: 'auto',
          targetLanguage: 'zh-CN',
          interfaceLanguage: 'en',
          translationMode: 'dual',
          translationPosition: 'after',
          translationTheme: 'none',
          pcFloatBall: { enable: true },
        },
      },
    }),
    save: async () => {
      throw Error('unexpected save');
    },
    command: async (method) => {
      commandCalls.push(method);
      return 'Original';
    },
    report: (value) => reports.push(value),
  });
const permutations = [];
for (const g of [null, {}])
  for (const phase of ['boot', 'ready', 'unknown'])
    for (const once of [false, true]) {
      const states = [];
      for (const [variant, body] of [
        ['red', original],
        ['green', patched],
      ]) {
        const promises = [],
          requests = [],
          ctx = vm.createContext({
            g,
            E: phase,
            ye: { current: once },
            ce: (callback) => callback(),
            Be: facade.browser,
            Fs: () => true,
            mC: () => true,
            Ze: () => false,
            setTimeout: () => {
              throw Error('unexpected close scheduling');
            },
          });
        vm.runInContext('globalThis.transport=({' + dispatch + '});' + i0, ctx);
        ctx.Le = async (dest, request) => {
          requests.push(request.method);
          return ctx.transport.dispatchMessage(
            { type: dest.type, id: 9 },
            { payload: request },
            9,
            dest.topFrame,
          );
        };
        const realI0 = ctx.I0;
        ctx.I0 = (...args) => {
          const p = realI0(...args);
          promises.push(
            p.then(
              () => ({ ok: true }),
              (e) => ({ ok: false, message: e.message }),
            ),
          );
          return p;
        };
        vm.runInContext(body, ctx);
        vm.runInContext(body, ctx);
        const results = await Promise.all(promises),
          eligible = !!g && phase === 'ready' && !once;
        assert.equal(requests.length, variant === 'red' && eligible ? 1 : 0);
        assert.equal(ctx.ye.current, once || eligible);
        if (results.length)
          assert.deepEqual(results, [
            { ok: false, message: '原版控件暂不支持此操作：content:popupEventReport' },
          ]);
        states.push(ctx.ye.current);
      }
      assert.equal(states[0], states[1]);
      permutations.push({ hasContext: !!g, phase, priorOnce: once, pass: true });
    }
assert.deepEqual(commandCalls, []);
assert.equal(reports.length, 1);
rows.push({
  name: '12 real effect/I0/dispatch/production-facade red-green states preserve once-ref and readiness',
  pass: true,
});
for (const method of ['getPageStatus', 'translatePage', 'restorePage'])
  assert.deepEqual(await facade.browser.tabs.sendMessage(9, { payload: { method, data: {} } }), {
    ok: true,
    data: 'Original',
  });
assert.deepEqual(commandCalls, ['getPageStatus', 'translatePage', 'restorePage']);
rows.push({ name: 'production functional commands survive startup patch', pass: true });
for (const changed of [
  popup.bytes + popup.patch.before,
  popup.bytes.replace(popup.patch.before, ''),
])
  assert.throws(() => api.patchBackgroundUi(changed, popup.bytes, 'popup.js'), /不唯一/);
assert.throws(() => api.clientBackgroundPatches(popup.bytes + ' ', 'popup.js'), /身份不符/);
rows.push({ name: 'duplicate/missing/transformed source rejected', pass: true });
const priorFacade = fs.readFileSync(log + 'popup-startup-before-ui-facade.ts', 'utf8');
const byok = JSON.parse(fs.readFileSync(log + 'ui-byok-r1-candidate.json'));
assert.equal(
  hash(priorFacade),
  byok.frozenManifest.find((e) => e.path === 'src/main/translation/ui-facade.ts').sha256,
);
let normalized = fs.readFileSync('src/main/translation/ui-facade.ts', 'utf8');
for (const [before, after] of [
  ["import { uiRejectionLabel, uiStorageRejectionLabel } from './ui-rejection-label';\n", ''],
  ["return fail(uiStorageRejectionLabel('set', input));", 'return fail();'],
  [
    "remove: async (input?: unknown) => fail(uiStorageRejectionLabel('remove', input)),",
    'remove: async () => fail(),',
  ],
  [
    "clear: async () => fail(uiStorageRejectionLabel('clear', undefined)),",
    'clear: async () => fail(),',
  ],
  ["return fail(uiRejectionLabel('content', method));", 'return fail();'],
  ["else return fail(uiRejectionLabel('send', method));", 'else return fail();'],
]) {
  assert.equal(normalized.split(before).length, 2);
  normalized = normalized.replace(before, after);
}
assert.equal(normalized, priorFacade);
rows.push({
  name: 'only six diagnostic substitutions relative to exact BYOK-approved facade; no authority/return/gesture changes',
  pass: true,
});
process.stdout.write(
  JSON.stringify(
    {
      verdict: 'PASS限定popup startup与诊断增量',
      rows,
      permutations,
      assemblies,
      priorByokFacade: hash(priorFacade),
      originalPopupHash: hash(popup.bytes),
      historicalSecondUiError: 'unknown',
      native: 0,
      network: 0,
      provider: 0,
    },
    null,
    2,
  ) + '\n',
);

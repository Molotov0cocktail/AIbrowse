import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { hash } from './client-background-prototype.mjs';
const source = fs.readFileSync(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
  ),
  'utf8',
);
assert.equal(hash(source), '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e');
const ast = ts.createSourceFile('content_main.js', source, 99, true, ts.ScriptKind.JS),
  functions = new Map(),
  limiterReferences = [];
let limiter, cronCallback;
function scan(node) {
  if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node.getText(ast));
  if (ts.isIdentifier(node) && node.text === 'uE')
    limiterReferences.push({ offset: node.getStart(ast), kind: ts.SyntaxKind[node.parent.kind] });
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'uE')
    limiter = node.initializer.getText(ast);
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(ast) === 'xM' &&
    node.arguments[1]?.getText(ast) === '!0'
  ) {
    let owner = node.parent;
    while (owner && !ts.isArrowFunction(owner)) owner = owner.parent;
    cronCallback = owner?.getText(ast);
  }
  ts.forEachChild(node, scan);
}
scan(ast);
assert.equal(limiterReferences.length, 2);
assert.ok(limiter);
assert.ok(cronCallback);
const result = {
  kind: 'exact-original-startup-reproduction',
  sourceSha256: hash(source),
  limiterReferences,
  cron: [],
  isolatedReset: null,
  methods: [],
  remainingUnknown: true,
};
for (const removeScheduler of [false, true]) {
  const writes = [],
    ui = [];
  const context = {
    Ke: () => null,
    I: { debug() {}, error() {} },
    He: { local: { set: async (key) => writes.push(key) } },
    Ev: 'lastRunTime',
    te: () => '',
    MT: () => {},
    Wbe: () => {},
    Lm: () => {},
    c: () => ui.push('config'),
    xr: () => 'en',
    f: () => ui.push('language'),
    Pt: () => 'Original',
    i: () => ui.push('status'),
    C: { current: () => ui.push('refresh') },
  };
  const callback = removeScheduler ? cronCallback.replace('xM(Y.interval,!0),', '') : cronCallback;
  vm.runInNewContext(
    functions.get('xM') + `;(${callback})({interval:60000,disableRuleUpdate:true})`,
    context,
  );
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(writes.length, removeScheduler ? 0 : 1);
  assert.deepEqual(ui, ['config', 'language', 'status', 'refresh']);
  result.cron.push({ removeScheduler, writes, ui, configDisabled: true });
}
const resetWrites = [];
vm.runInNewContext(`const mH='RATE_LIMITER_TICKS',uE=${limiter};uE.clearStrictTicks()`, {
  He: {
    local: {
      set: (key, value) => {
        resetWrites.push({ key, empty: value === '{}' });
        return Promise.resolve();
      },
    },
  },
});
assert.deepEqual(resetWrites, [{ key: 'RATE_LIMITER_TICKS', empty: true }]);
result.isolatedReset = resetWrites;
const bundled = await build({
  stdin: {
    contents:
      "export {createTranslationClientFacade} from './src/main/translation/client-facade';export {clientBackgroundPatches} from './src/main/translation/client-background-patch';",
    resolveDir: process.cwd(),
    loader: 'ts',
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
const facade = module.exports.createTranslationClientFacade({
  settings: {
    version: 1,
    revision: 0,
    values: {
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'en',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'none',
      pcFloatBall: { enable: true },
    },
  },
  manifest: { version: '1.34.4' },
  documentUrl: 'https://fixture.invalid/',
  host: {
    translate: async () => {
      throw Error('forbidden');
    },
    cancel: async () => true,
  },
  getControlledConfig: async (_url, config) => config,
});
const pending = [];
const Ee = (_to, payload) => {
  const promise = facade.browser.runtime
    .sendMessage({ from: 'content:main', to: 'background:main', payload })
    .then((reply) => reply.data);
  pending.push(promise);
  void promise.catch(() => {});
  return promise;
};
const Gm = vm.runInNewContext(functions.get('Gm') + ';Gm', { Ee });
const first = await Gm('custom1', { limit: 1, interval: 60000 }),
  second = await Gm('custom1', { limit: 1, interval: 60000 });
assert.equal(first, 0);
assert.ok(second > 59000 && second <= 60000);
result.actualLimiter = { first, second, origin: 'original Gm -> production facade getDelay' };
for (const name of ['qm', 'SC']) {
  const calls = [];
  vm.runInNewContext(functions.get(name) + `;${name}(${name === 'qm' ? '{}' : ''})`, {
    Ee: (_to, payload) => {
      calls.push({ method: payload.method, fields: Object.keys(payload.data ?? {}) });
      return Promise.resolve();
    },
  });
  result.methods.push({ function: name, calls });
}
await Promise.all(pending);
const patches = module.exports.clientBackgroundPatches(source, 'content_main.js');
for (const anchor of ['xM(Y.interval,!0),', 'uE.clearStrictTicks(),']) {
  const patch = patches.find((item) => item.before === anchor);
  assert.ok(patch);
  assert.equal(patch.after, '');
}
const menuPatch = patches.find((item) => item.before === functions.get('qm'));
assert.ok(menuPatch);
let menuRequests = 0;
const menuResult = vm.runInNewContext(menuPatch.after + ';qm({})', {
  Ee: () => {
    menuRequests++;
    throw Error('must not schedule');
  },
});
assert.equal(menuResult, undefined);
assert.equal(menuRequests, 0);
result.productionPatchVerified = {
  cron: true,
  isolatedReset: true,
  menuUnscheduledWithoutSuccess: true,
  menuCapability: 'not implemented; remains a later product capability',
};
facade.dispose();
fs.writeFileSync(
  'log/translation-integration-20261107/client-background-startup-repro.json',
  JSON.stringify(result, null, 2) + '\n',
);
process.stdout.write(
  JSON.stringify({
    pass: true,
    cronCases: 2,
    limiterReferences: 2,
    actualLimiter: result.actualLimiter,
  }) + '\n',
);

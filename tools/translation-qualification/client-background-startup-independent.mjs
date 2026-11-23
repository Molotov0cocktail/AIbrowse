// Incremental checks against exact original callbacks and production patch entries.
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers';
import { prototype } from './client-background-prototype.mjs';
import { defaultProgramPath } from './subtitle-original.mjs';
const p = prototype(path.dirname(defaultProgramPath()), 'content_main.js');
const bundled = await build({
  stdin: {
    contents: `export {clientBackgroundPatches} from './src/main/translation/client-background-patch'; export {createTranslationClientFacade} from './src/main/translation/client-facade'; export {buildClientScript} from './src/main/translation/client-script'; export {readClientAssets} from './src/main/translation/client-assets';`,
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
const api = module.exports,
  patches = api.clientBackgroundPatches(p.source, 'content_main.js'),
  cases = [];
let changed = p.source;
for (const patch of patches) {
  assert.equal(changed.split(patch.before).length, 2);
  changed = changed.replace(patch.before, patch.after);
}
let callback;
const references = [];
function visit(node) {
  if (ts.isIdentifier(node) && node.text === 'uE')
    references.push({ offset: node.getStart(p.ast), parent: ts.SyntaxKind[node.parent.kind] });
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(p.ast) === 'xM' &&
    node.arguments[1]?.getText(p.ast) === '!0'
  ) {
    let owner = node;
    while (owner && !ts.isArrowFunction(owner)) owner = owner.parent;
    assert.equal(callback, undefined);
    callback = owner.getText(p.ast);
  }
  ts.forEachChild(node, visit);
}
visit(p.ast);
assert.equal(references.length, 2);
assert.deepEqual(
  references.map((row) => row.parent),
  ['VariableDeclaration', 'PropertyAccessExpression'],
);
assert.ok(callback);
const cronPatch = patches.find((row) => row.before === 'xM(Y.interval,!0),');
assert.equal(cronPatch?.after, '');
const afterCallback = callback.replace(cronPatch.before, cronPatch.after);
assert.equal(changed.split(afterCallback).length, 2);
for (const [name, body] of [
  ['old', callback],
  ['production', afterCallback],
]) {
  const writes = [],
    ui = [],
    remote = [];
  const environment = {
    Ke: () => null,
    I: { debug() {}, error() {} },
    He: { local: { set: async (key) => writes.push(key) } },
    Ev: 'lastRunTime',
    te() {},
    MT: () => remote.push('MT'),
    Wbe: () => remote.push('Wbe'),
    Lm: () => remote.push('Lm'),
    c: () => ui.push('config'),
    xr: () => 'en',
    f: () => ui.push('language'),
    Pt: () => 'Original',
    i: () => ui.push('status'),
    C: { current: () => ui.push('refresh') },
  };
  vm.runInNewContext(
    p.declaration('xM') + `;(${body})({interval:60000,disableRuleUpdate:true})`,
    environment,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(writes, name === 'old' ? ['lastRunTime'] : []);
  assert.deepEqual(remote, name === 'old' ? ['MT'] : []);
  assert.deepEqual(ui, ['config', 'language', 'status', 'refresh']);
  cases.push({ name, writes, remote, ui, pass: true });
}
const resetPatch = patches.find((row) => row.before === 'uE.clearStrictTicks(),');
assert.equal(resetPatch?.after, '');
assert.equal(changed.includes('uE.clearStrictTicks()'), false);
cases.push({ name: 'isolated reset has no runtime consumers and is not scheduled', pass: true });
const menuPatch = patches.find((row) => row.before === p.declaration('qm'));
assert.ok(menuPatch);
let menuCalls = 0,
  reads = 0;
const input = Object.defineProperty({}, 'targetLanguage', {
  get() {
    reads++;
    throw Error('private');
  },
});
const menu = vm.runInNewContext(menuPatch.after + ';qm', {
  Ee: () => {
    menuCalls++;
    throw Error('private');
  },
});
for (const value of [
  undefined,
  null,
  input,
  { targetLanguage: 'zh-CN', text: 'synthetic-private' },
])
  assert.equal(menu(value), undefined);
assert.equal(menuCalls, 0);
assert.equal(reads, 0);
cases.push({
  name: 'unsupported official menu neither claims success nor touches data or RPC',
  pass: true,
});
const facade = api.createTranslationClientFacade({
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
      throw Error('provider forbidden');
    },
    cancel: async () => true,
  },
  getControlledConfig: async (_url, value) => value,
});
const rpc = (payload) =>
  facade.browser.runtime.sendMessage({ from: 'content:main', to: 'background:main', payload });
try {
  const Gm = vm.runInNewContext(p.declaration('Gm') + ';Gm', {
    Ee: async (_to, payload) => (await rpc(payload)).data,
  });
  const first = await Gm('custom1', { limit: 1, interval: 60000 }),
    second = await Gm('custom1', { limit: 1, interval: 60000 });
  assert.equal(first, 0);
  assert.ok(second > 59000 && second <= 60000);
  cases.push({
    name: 'actual original Gm retains production facade delay',
    first,
    second,
    pass: true,
  });
  for (const method of [
    'updateVideoSubtitleStatus',
    'getIsSupportIsOnToolbar',
    'getIsOnToolbar',
    'updateImageMenu',
    'updateUninstallUrl',
    'synthetic-private',
  ]) {
    await assert.rejects(
      rpc({ method, data: { secret: 'synthetic-private' } }),
      (error) =>
        error.message ===
        `原客户端请求被拒绝：[method:${method === 'synthetic-private' ? 'unknown' : method}]`,
    );
    cases.push({ name: 'method rejection remains closed: ' + method, pass: true });
  }
  for (const key of [
    'RATE_LIMITER_TICKS',
    'immersiveTranslateSyncStoreKey_fakeUserId',
    'immersiveTranslateSyncStoreKey_installedAt',
    'immersiveTranslateSyncStoreKey_userTag',
    'immersiveTranslateStoreKey_report_init_page_daily',
    'synthetic-private',
  ]) {
    const value = Object.defineProperty({}, key, {
      enumerable: true,
      get() {
        reads++;
        throw Error('private');
      },
    });
    await assert.rejects(
      facade.browser.storage.local.set(value),
      (error) =>
        error.message ===
        `原客户端存储写入被拒绝：[storage.set:${key === 'synthetic-private' ? 'unknown' : key}]`,
    );
    cases.push({ name: 'storage rejection reads no value: ' + key, pass: true });
  }
  assert.equal(reads, 0);
  const built = api.buildClientScript(api.readClientAssets(path.dirname(defaultProgramPath())));
  new vm.Script(built.script);
  for (const patch of [cronPatch, resetPatch, menuPatch])
    assert.ok(built.patches.some((row) => row.name === patch.name));
  cases.push({ name: 'actual composed content parses and records all three patches', pass: true });
  process.stdout.write(
    JSON.stringify(
      {
        status: 'PASS limited startup delta',
        cases,
        references,
        assemblySha256: built.sha256,
        native: 0,
        network: 0,
        provider: 0,
        limits: [
          'official context menu still absent P2 capability',
          'pageErrors zero gate not executed here',
          'old case intentionally executes actual original xM with offline storage/scheduler ports',
        ],
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  facade.dispose();
}

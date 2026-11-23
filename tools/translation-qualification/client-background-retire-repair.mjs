import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { prototype, hash } from './client-background-prototype.mjs';
const directory = path.join(
  process.env.LOCALAPPDATA,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
);
const original = prototype(directory, 'content_main.js');
const fn = (name) => original.functions.get(name).getText(original.ast);
const bundle = await build({
  stdin: {
    contents:
      "export {createTranslationClientFacade} from './src/main/translation/client-facade';export {createClientLifecycle} from './src/main/translation/client-lifecycle';export {clientBackgroundPatches} from './src/main/translation/client-background-patch';export {buildClientScript,buildActivatedClientScript} from './src/main/translation/client-script';export {readClientAssets} from './src/main/translation/client-assets';",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const api = module.exports,
  assets = api.readClientAssets(directory),
  prepared = api.buildClientScript(assets);
new vm.Script(prepared.script);
const marker =
  'dispose(){if(!__aibrowseLife.isActive()||__aibrowseDisposing)return;__aibrowseDisposing=true;__aibrowseRetiring=true;try{for(const cleanup of [()=>Uc(),()=>td.clearAllListeners(),()=>XYe(),()=>g$e(),()=>cwe()]){try{cleanup()}catch{}}}finally{__aibrowseSubtitle.dispose();__aibrowseInput.dispose();__aibrowseLife.dispose()}}';
assert.equal(prepared.script.split(marker).length, 2);
assert.ok(prepared.script.includes('beginRetirement(){__aibrowseRetiring=true}'));
assert.equal(
  prepared.script.split('let __aibrowseRetiring=false,__aibrowseDisposing=false;').length,
  2,
);
const patch = api
  .clientBackgroundPatches(original.source, 'content_main.js')
  .find((entry) => entry.name.includes('_retirement-referrer-write_'));
assert.ok(patch);
assert.ok(fn('rX').includes(patch.before));
assert.ok(prepared.script.includes(fn('rX').replace(patch.before, patch.after)));
const records = [];
const scriptSource = api.buildActivatedClientScript(
  assets,
  {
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
  'https://fixture.invalid/',
  { leaseId: 'synthetic-lease', nonce: 'a'.repeat(32) },
).script;
const commandStart =
  scriptSource.indexOf('value:freeze(async(method,mode,expected)=>{') + 'value:freeze('.length;
const commandEnd = scriptSource.indexOf(')});return activate(', commandStart);
assert.ok(commandStart > 0 && commandEnd > commandStart);
const commandSource = scriptSource.slice(commandStart, commandEnd);
for (const mode of [
  'navigation',
  'same-document-disable',
  'prepare-refresh',
  'ordinary-restore',
  'fresh-reactivation',
  'cleanup-exception',
]) {
  const life = api.createClientLifecycle(),
    pending = [],
    writes = [],
    status = [],
    cleanups = [];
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
        throw Error('forbidden');
      },
      cancel: async () => true,
    },
    getControlledConfig: async (_url, config) => config,
  });
  const restoredNode = {
    innerHTML: 'synthetic translation',
    imtRawHtml: 'synthetic original',
    removeAttribute(name) {
      assert.equal(name, 'data-imt-pre');
      cleanups.push('raw-attribute');
    },
  };
  const container = { querySelectorAll: () => [restoredNode] },
    paragraph = { paragraphs: ['pending'] };
  const engine = {
    observeContainers: [container],
    paragraphEntities: { one: { commonAncestorContainer: paragraph } },
  };
  const context = vm.createContext({
    __aibrowseLife: life,
    ze: engine,
    Ri: undefined,
    __aibrowseSubtitle: { dispose: () => cleanups.push('subtitle-dispose') },
    __aibrowseInput: { dispose: () => cleanups.push('input-dispose') },
    td: {
      clearAllListeners: () => {
        cleanups.push('listeners');
        if (mode === 'cleanup-exception') throw Error('synthetic cleanup');
      },
    },
    XYe: () => cleanups.push('input-cleanup'),
    g$e: () => cleanups.push('selection-cleanup'),
    cwe: () => cleanups.push('popup-cleanup'),
    A0: 'Translated',
    MX: (state) => status.push(state),
    ei: 'fixture-event',
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    document: { dispatchEvent: () => status.push('dispatch') },
    dt: () => false,
    nC: true,
    tC: true,
    Lt: () => 'https://fixture.invalid/',
    Ov: 'activeTabTranslatedUrl',
    gm: 'immersiveTranslateCacheKey_',
    tt: {
      storage: {
        local: {
          set: (value) => {
            writes.push(Object.keys(value)[0]);
            const promise = facade.browser.storage.local.set(value);
            pending.push(promise);
            void promise.catch(() => {});
            return promise;
          },
        },
      },
    },
    Ma: () => [],
    kO: function (state) {
      assert.equal(this, engine);
      assert.equal(state, 'original');
      assert.equal(life.isActive(), true);
      cleanups.push('original-mode');
    },
  });
  for (const name of [
    'Ade',
    'sC',
    'Hde',
    '$de',
    'Kde',
    'TO',
    'Ic',
    'qd',
    'iC',
    'qN',
    'Sde',
    'o$',
    'C9',
    'Wde',
    'PQe',
    'K3',
    '$Qe',
    'gce',
    'i1',
    'NL',
    'OL',
    'c5',
  ]) {
    context[name] = () => {
      assert.equal(life.isActive(), true);
      cleanups.push(name);
    };
  }
  const originals = ['L7', 'GV', 'lb', 'rX', 'ro', 'Uc']
    .map(fn)
    .join(';')
    .replace(patch.before, patch.after);
  vm.runInContext(
    'globalThis.host=(()=>{const __aibrowseLife=globalThis.__aibrowseLife;let __aibrowseRetiring=false,__aibrowseDisposing=false;' +
      originals +
      ';const He={local:L7("local")},Te={setValue:GV};return {' +
      marker +
      ',beginRetirement(){__aibrowseRetiring=true},activeStatus:ro,restoreOriginal:Uc,isRetiring:()=>__aibrowseRetiring}})()',
    context,
  );
  assert.equal(context.host.isRetiring(), false);
  // Active code still uses the unchanged rejecting storage facade.
  context.host.activeStatus('Translated');
  assert.equal((await Promise.allSettled(pending))[0].status, 'rejected');
  assert.equal(writes.length, 1);
  pending.length = 0;
  writes.length = 0;
  status.length = 0;
  if (mode === 'prepare-refresh' || mode === 'ordinary-restore') {
    const calls = [];
    facade.browser.runtime.onMessage.addListener((message, _sender, reply) => {
      const method = message.payload.method;
      calls.push(method);
      if (method === 'getPageStatus') reply({ ok: true, data: 'Translated' });
      else if (method === 'restorePage') {
        context.host.restoreOriginal();
        reply({ ok: true });
      } else throw Error('unexpected command');
      return true;
    });
    context.current = {
      authorization: { leaseId: 'synthetic-lease', nonce: 'synthetic-nonce' },
      facade,
      pauseInputs: () => calls.push('pause'),
      beginRetirement: () => {
        calls.push('beginRetirement');
        context.host.beginRetirement();
      },
      retireHover: () => calls.push('retireHover'),
    };
    vm.runInContext('globalThis.command=(' + commandSource + ')', context);
    const reply = await context.command(
      mode === 'prepare-refresh' ? 'prepareRefresh' : 'restorePage',
      undefined,
      context.current.authorization,
    );
    assert.equal(reply.ok, true);
    if (mode === 'prepare-refresh') {
      assert.deepEqual(calls, ['beginRetirement', 'pause', 'getPageStatus', 'restorePage']);
      assert.deepEqual(
        writes,
        [],
        'actual prepareRefresh must mark retiring before original restore',
      );
    } else {
      assert.deepEqual(calls, ['retireHover', 'restorePage']);
      assert.equal(context.host.isRetiring(), false);
      assert.equal(writes.length, 1);
      assert.equal((await Promise.allSettled(pending))[0].status, 'rejected');
      writes.length = 0;
      pending.length = 0;
    }
    assert.equal(restoredNode.innerHTML, 'synthetic original');
    status.length = 0;
  }
  context.host.dispose();
  await Promise.resolve();
  assert.deepEqual(writes, []);
  assert.deepEqual(pending, []);
  assert.deepEqual(status, ['Original', 'dispatch']);
  assert.equal(restoredNode.innerHTML, 'synthetic original');
  assert.equal(Object.hasOwn(restoredNode, 'imtRawHtml'), false);
  assert.equal(paragraph.paragraphs, null);
  assert.equal(context.ze, null);
  assert.equal(context.host.isRetiring(), true);
  assert.equal(life.isActive(), false);
  if (mode !== 'prepare-refresh' && mode !== 'ordinary-restore')
    assert.deepEqual(cleanups.slice(-8), [
      'original-mode',
      'c5',
      'listeners',
      'input-cleanup',
      'selection-cleanup',
      'popup-cleanup',
      'subtitle-dispose',
      'input-dispose',
    ]);
  else
    assert.deepEqual(cleanups.slice(-6), [
      'listeners',
      'input-cleanup',
      'selection-cleanup',
      'popup-cleanup',
      'subtitle-dispose',
      'input-dispose',
    ]);
  const count = cleanups.length;
  context.host.dispose();
  assert.equal(cleanups.length, count);
  if (mode === 'fresh-reactivation') {
    const old = context.host;
    const nextLife = api.createClientLifecycle();
    context.__aibrowseLife = nextLife;
    vm.runInContext(
      'globalThis.host=(()=>{const __aibrowseLife=globalThis.__aibrowseLife;let __aibrowseRetiring=false,__aibrowseDisposing=false;' +
        originals +
        ';const He={local:L7("local")},Te={setValue:GV};return {' +
        marker +
        ',activeStatus:ro,isRetiring:()=>__aibrowseRetiring}})()',
      context,
    );
    assert.equal(old.isRetiring(), true);
    assert.equal(context.host.isRetiring(), false);
    old.dispose();
    assert.equal(nextLife.isActive(), true);
    context.host.activeStatus('Translated');
    assert.equal(writes.length, 1);
    assert.equal((await Promise.allSettled(pending))[0].status, 'rejected');
    nextLife.dispose();
  }
  facade.dispose();
  records.push({
    mode,
    activeWriteRejected: true,
    retirementWrites: 0,
    originalStatusAndRestore: true,
    allCleanup: true,
    idempotent: true,
    initialFlag: false,
  });
}
const report = {
  pass: true,
  sourceSha256: hash(original.source),
  preparedSha256: prepared.sha256,
  patch,
  records,
  boundary: 'original DOM branch exercised with synthetic nodes; no native DOM claim',
  historicalNativeAttribution: 'unknown without original callsite metadata',
};
// Keep vendor program bytes out of the report; only patch digests are retained.
report.patch = {
  name: patch.name,
  beforeSha256: hash(patch.before),
  afterSha256: hash(patch.after),
};
fs.writeFileSync(
  'log/translation-integration-20261107/client-background-retire-repair.json',
  JSON.stringify(report, null, 2) + '\n',
);
process.stdout.write(
  JSON.stringify({
    pass: true,
    cases: records.length,
    originalRestore: true,
    activeWriteRejected: true,
  }) + '\n',
);

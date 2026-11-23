import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { prototype, hash } from './client-background-prototype.mjs';
const original = prototype(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
  ),
  'content_main.js',
);
const fn = (name) => original.functions.get(name).getText(original.ast);
for (const binding of ['Ov="activeTabTranslatedUrl"', 'gm=Ue+"CacheKey_"'])
  assert.ok(original.source.includes(binding));
const scriptSource = fs.readFileSync(
  process.argv[2] || 'src/main/translation/client-script.ts',
  'utf8',
);
const marker =
  'dispose(){if(!__aibrowseLife.isActive())return;try{for(const cleanup of [()=>Uc(),()=>td.clearAllListeners(),()=>XYe(),()=>g$e(),()=>cwe()]){try{cleanup()}catch{}}}finally{__aibrowseSubtitle.dispose();__aibrowseInput.dispose();__aibrowseLife.dispose()}}';
assert.equal(scriptSource.split(marker).length, 2);
const bundle = await build({
  stdin: {
    contents:
      "export {createTranslationClientFacade} from './src/main/translation/client-facade';export {createClientLifecycle} from './src/main/translation/client-lifecycle';",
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
const cases = [];
for (const referrerEnabled of [false, true]) {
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
  const life = module.exports.createClientLifecycle(),
    pending = [],
    writes = [],
    events = [],
    cleanups = [];
  const context = vm.createContext({
    __aibrowseLife: life,
    __aibrowseSubtitle: { dispose: () => cleanups.push('subtitle') },
    __aibrowseInput: { dispose: () => cleanups.push('input') },
    td: { clearAllListeners: () => cleanups.push('listeners') },
    XYe: () => cleanups.push('inputs'),
    g$e: () => cleanups.push('selection'),
    cwe: () => cleanups.push('popup'),
    ze: null,
    Ade: () => cleanups.push('title'),
    sC: () => cleanups.push('subtitle-state'),
    A0: 'Original',
    MX: (status) => events.push(status),
    ei: 'fixture-event',
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    document: { dispatchEvent: () => events.push('dispatch') },
    dt: () => false,
    nC: true,
    tC: referrerEnabled,
    Lt: () => 'https://fixture.invalid/',
    Ov: 'activeTabTranslatedUrl',
    gm: 'immersiveTranslateCacheKey_',
    tt: {
      storage: {
        local: {
          set: (value) => {
            writes.push({ key: Object.keys(value)[0], activeDuringWrite: life.isActive() });
            const promise = facade.browser.storage.local.set(value);
            pending.push(promise);
            void promise.catch(() => {});
            return promise;
          },
        },
      },
    },
  });
  const originals = ['L7', 'GV', 'lb', 'rX', 'ro', 'Uc'].map(fn).join(';');
  vm.runInContext(
    originals + ';const He={local:L7("local")},Te={setValue:GV};globalThis.host={' + marker + '}',
    context,
  );
  vm.runInContext('host.dispose()', context);
  const rejected = await Promise.allSettled(pending);
  assert.equal(life.isActive(), false);
  assert.equal(writes.length, referrerEnabled ? 1 : 0);
  assert.deepEqual(events, ['Original', 'dispatch']);
  assert.deepEqual(cleanups, [
    'title',
    'subtitle-state',
    'listeners',
    'inputs',
    'selection',
    'popup',
    'subtitle',
    'input',
  ]);
  if (referrerEnabled) {
    assert.deepEqual(writes, [
      { key: 'immersiveTranslateCacheKey_activeTabTranslatedUrl', activeDuringWrite: true },
    ]);
    assert.equal(rejected[0].status, 'rejected');
    assert.equal(rejected[0].reason.message, '原客户端存储写入被拒绝：[storage.set:unknown]');
  }
  vm.runInContext('host.dispose()', context);
  assert.equal(writes.length, referrerEnabled ? 1 : 0);
  cases.push({
    referrerEnabled,
    writes,
    rejected: rejected.length,
    inactiveAfterCleanup: !life.isActive(),
    idempotent: true,
  });
  facade.dispose();
}
const report = {
  reproduced: true,
  sourceSha256: hash(original.source),
  clientScriptSha256: hash(scriptSource),
  originalFunctions: Object.fromEntries(
    ['Uc', 'ro', 'rX', 'lb', 'GV', 'L7'].map((name) => [name, hash(fn(name))]),
  ),
  cases,
  diagnosis: 'host disposal invokes original referrer cache write before retiring token',
  historicalNativeAttribution:
    'matching deterministic current-candidate defect; native unknown has no callsite metadata',
};
fs.writeFileSync(
  'log/translation-integration-20261107/client-background-retire-repro.json',
  JSON.stringify(report, null, 2) + '\n',
);
process.stdout.write(
  JSON.stringify({ reproduced: true, cases: cases.length, unknownRejections: 1 }) + '\n',
);

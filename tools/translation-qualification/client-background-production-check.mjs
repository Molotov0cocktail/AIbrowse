import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
const {
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  atob,
  btoa,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  performance,
  AbortController,
  AbortSignal,
  Event,
  EventTarget,
  DOMException,
} = globalThis;
const require = createRequire(import.meta.url);
const bundled = await build({
  stdin: {
    contents: `export {clientBackgroundPatches,patchBackgroundUi} from './src/main/translation/client-background-patch'; export {createClientBackgroundPolicy} from './src/main/translation/client-background-policy'; export {patchClientLifecycle} from './src/main/translation/client-lifecycle-patch'; export {createTranslationClientFacade} from './src/main/translation/client-facade'; export {patchGlossaryFileUi} from './src/main/translation/ui-glossary-file-patch'; export {patchLocalBackupUi} from './src/main/translation/ui-local-backup-patch'; export {patchSideClient} from './src/main/translation/side-client-patch'; export {buildClientScript} from './src/main/translation/client-script';export {readClientAssets} from './src/main/translation/client-assets';`,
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
  require,
  module,
  module.exports,
);
const api = module.exports;
const directory =
  process.argv[2] ||
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
  );
const assets = api.readClientAssets(directory);
let diagnostic = api.patchClientLifecycle(assets['content_main.js']);
for (const patch of api.clientBackgroundPatches(assets['content_main.js'], 'content_main.js')) {
  const before = api.patchClientLifecycle(assets['content_main.js'], patch.before),
    position = diagnostic.indexOf(before);
  process.stdout.write(JSON.stringify({ patch: patch.name, found: position >= 0 }) + '\n');
  if (position >= 0)
    diagnostic =
      diagnostic.slice(0, position) + patch.after + diagnostic.slice(position + before.length);
}
const prepared = api.buildClientScript(assets);
new vm.Script(prepared.script);
const ui = [];
for (const file of ['popup.js', 'options.js', 'side-panel.js']) {
  const original = fs.readFileSync(path.join(directory, file), 'utf8');
  const prior =
    file === 'options.js'
      ? api.patchLocalBackupUi(api.patchGlossaryFileUi(original), original)
      : file === 'side-panel.js'
        ? api.patchSideClient(original)
        : original;
  const patched = api.patchBackgroundUi(prior, original, file);
  new vm.Script(patched.script);
  ui.push({ file, sha256: patched.sha256, patches: patched.patches });
}
let source = assets['content_main.js'];
for (const patch of api.clientBackgroundPatches(source, 'content_main.js'))
  source = source.replace(patch.before, patch.after);
source = source.replace(
  'let e=tt.runtime.getURL("default_config.content.json");V7=await(await fetch(e)).json()',
  `V7=${assets['default_config.content.json']}`,
);
source = source.replace(
  'export{nor as runContentMain};',
  'globalThis.__originalConfig=t0;globalThis.__originalPanel=BL;',
);
const trace = [];
let currentFacade;
let usageReads = 0;
const area = {
  get: async (key) => {
    if (key === 'feature_usage_stats') usageReads++;
    return currentFacade ? currentFacade.browser.storage.local.get(key) : {};
  },
  set: async (value) => {
    trace.push({ kind: 'storage-write', keys: Object.keys(value) });
    throw Error('readonly');
  },
  remove: async () => {
    throw Error('readonly');
  },
};
const event = {
  addListener() {},
  removeListener() {},
  hasListener() {
    return false;
  },
};
const document = {
  documentElement: { lang: 'en' },
  body: {},
  addEventListener() {},
  removeEventListener() {},
  getElementsByTagName() {
    return [];
  },
  querySelector() {
    return null;
  },
  querySelectorAll() {
    return [];
  },
  createElement() {
    return {
      style: {},
      setAttribute() {},
      getAttribute() {
        return null;
      },
      appendChild() {},
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      toDataURL() {
        return 'data:,';
      },
      getContext() {
        return {
          fillStyle: '',
          fillRect() {},
          clearRect() {},
          drawImage() {},
          fillText() {},
          getImageData() {
            return { data: new Uint8ClampedArray(4) };
          },
        };
      },
    };
  },
};
const context = {
  __aibrowseBackground: api.createClientBackgroundPolicy(),
  navigator: {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/150.0.0.0 Safari/537.36',
    language: 'en',
    languages: ['en'],
    platform: 'Win32',
  },
  location: { href: 'https://fixture.invalid/', hostname: 'fixture.invalid', pathname: '/' },
  document,
  console: { debug() {}, info() {}, log() {}, warn() {}, error() {} },
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  atob,
  btoa,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  performance,
  crypto: globalThis.crypto,
  fetch: async () => {
    trace.push({ kind: 'network' });
    throw Error('network forbidden');
  },
  addEventListener() {},
  removeEventListener() {},
};
const browser = {
  runtime: {
    id: 'aibrowse',
    getManifest: () => JSON.parse(assets['manifest.json']),
    getURL: () => {
      throw Error('resource forbidden');
    },
    onMessage: event,
    sendMessage: async () => {
      throw Error('rpc forbidden');
    },
  },
  storage: { local: area, sync: area, session: area, onChanged: event },
  i18n: { getUILanguage: () => 'en', getAcceptLanguages: async () => ['en'] },
};
const timers = new Set();
Object.assign(context, {
  setTimeout: (fn, ...args) => {
    if (timers.size >= 64) throw Error('timer budget');
    const id = setTimeout(fn, ...args);
    timers.add(id);
    return id;
  },
  setInterval: (fn, ...args) => {
    if (timers.size >= 64) throw Error('timer budget');
    const id = setInterval(fn, ...args);
    timers.add(id);
    return id;
  },
  HTMLAnchorElement: class {},
  HTMLElement: class {},
  AbortController,
  AbortSignal,
  Event,
  EventTarget,
  DOMException,
  window: context,
  self: context,
  top: context,
  chrome: browser,
  browser,
  immersiveTranslateBrowserAPI: browser,
});
vm.createContext(context);
vm.runInContext(source, context);
const matrix = [];
const services = ['google', 'bing', 'custom1'];
const hostService = (value) => (value === 'custom1' ? 'aibrowse-model' : value);
for (const service of services)
  for (const inputService of services)
    for (const hoverService of services)
      for (const selectionService of services)
        for (const enable of [false, true]) {
          currentFacade = api.createTranslationClientFacade({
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
                service: hostService(service),
                inputTranslationService: hostService(inputService),
                mouseHoverTranslationService: hostService(hoverService),
                generalRule: {
                  'selectionTranslation.add': { enable, service: hostService(selectionService) },
                },
              },
            },
            manifest: JSON.parse(assets['manifest.json']),
            documentUrl: 'https://fixture.invalid/',
            host: {
              translate: async () => {
                throw Error('provider forbidden');
              },
              cancel: async () => true,
            },
            getControlledConfig: async (_url, value) => value,
          });
          const approved = (await currentFacade.browser.storage.local.get(null))
            .fullLocalUserConfig;
          const result = await context.__originalConfig('https://fixture.invalid/', approved);
          assert.equal(result.translationService, service);
          assert.equal(result.inputTranslationService, inputService);
          assert.equal(result.mouseHoverTranslationService, hoverService);
          assert.equal(result.generalRule.selectionTranslation.enable, enable);
          assert.equal(result.generalRule.selectionTranslation.service, selectionService);
          assert.equal(result.disableRuleUpdate, true);
          assert.equal(result.isFreeModelMode, false);
          matrix.push({
            service,
            inputService,
            hoverService,
            selectionService,
            enable,
            passed: true,
          });
          currentFacade.dispose();
        }
const panelMatrix = [];
for (const entry of [undefined, 'hidden', 'hover', 'pin']) {
  currentFacade = api.createTranslationClientFacade({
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
        pcFloatBall: { enable: true, ...(entry === undefined ? {} : { sidePanelEntry: entry }) },
      },
    },
    manifest: JSON.parse(assets['manifest.json']),
    documentUrl: 'https://fixture.invalid/',
    host: {
      translate: async () => {
        throw Error('provider forbidden');
      },
      cancel: async () => true,
    },
    getControlledConfig: async (_url, value) => value,
  });
  const approved = (await currentFacade.browser.storage.local.get(null)).fullLocalUserConfig;
  const config = await context.__originalConfig('https://fixture.invalid/', approved);
  const beforeReads = usageReads;
  const panel = await context.__originalPanel({ config, rule: {} }, approved);
  assert.equal(approved['pcFloatBall.add'].sidePanelEntry, entry);
  if (entry !== undefined) {
    assert.equal(panel.sidePanelEntry, entry);
    assert.equal(usageReads, beforeReads);
  } else {
    assert.equal(Object.hasOwn(approved['pcFloatBall.add'], 'sidePanelEntry'), false);
    assert.equal(panel.derivedAutoPinSidePanelByUsage, undefined);
  }
  panelMatrix.push({
    entry: entry ?? 'unspecified',
    result: panel.sidePanelEntry ?? 'unspecified',
    usageReads: usageReads - beforeReads,
    rawAddPreserved: true,
  });
  currentFacade.dispose();
}
assert.equal(trace.filter((x) => x.kind === 'network').length, 0);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(trace.filter((x) => x.kind === 'storage-write').length, 0);
for (const timer of timers) {
  clearTimeout(timer);
  clearInterval(timer);
}
fs.writeFileSync(
  'log/translation-integration-20261107/client-background-production.json',
  JSON.stringify(
    {
      parsed: true,
      content: { sha256: prepared.sha256, patches: prepared.patches },
      ui,
      matrix,
      panelMatrix,
      trace,
    },
    null,
    2,
  ) + '\n',
);
process.stdout.write(
  JSON.stringify({ parsed: true, matrix: matrix.length, panelMatrix, trace }) + '\n',
);

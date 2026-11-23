// Execute the pinned original configuration merge with production host preferences.
// DOM ports allow module initialization only; this is not native rendering evidence.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout, clearTimeout, setInterval, clearInterval } from 'node:timers';
import { build } from 'esbuild';
import { defaultProgramPath } from './subtitle-original.mjs';
import { hash } from './client-background-prototype.mjs';
const {
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  atob,
  btoa,
  performance,
  AbortController,
  AbortSignal,
  Event,
  EventTarget,
  DOMException,
} = globalThis;

const bundle = await build({
  stdin: {
    contents: `export {clientBackgroundPatches} from './src/main/translation/client-background-patch'; export {createClientBackgroundPolicy} from './src/main/translation/client-background-policy'; export {createTranslationClientFacade} from './src/main/translation/client-facade'; export {readClientAssets} from './src/main/translation/client-assets';`,
    resolveDir: process.cwd(),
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
  assets = api.readClientAssets(path.dirname(defaultProgramPath()));
let program = assets['content_main.js'];
for (const patch of api.clientBackgroundPatches(program, 'content_main.js')) {
  assert.equal(program.split(patch.before).length, 2);
  program = program.replace(patch.before, patch.after);
}
// Replace only the bundled resource port and export; no configuration algorithms are mocked.
for (const [before, after] of [
  [
    'let e=tt.runtime.getURL("default_config.content.json");V7=await(await fetch(e)).json()',
    `V7=${assets['default_config.content.json']}`,
  ],
  ['export{nor as runContentMain};', 'globalThis.mergeOriginal=t0;globalThis.panelOriginal=BL;'],
]) {
  assert.equal(program.split(before).length, 2);
  program = program.replace(before, after);
}
const trace = [],
  timers = new Set(),
  rows = [];
let facade;
let usageReads = 0;
function deny(kind) {
  trace.push(kind);
  throw Error('offline forbidden: ' + kind);
}
const event = {
  addListener() {},
  removeListener() {},
  hasListener() {
    return false;
  },
};
const storage = {
  get: async (key) => {
    if (key === 'feature_usage_stats') usageReads++;
    return facade ? facade.browser.storage.local.get(key) : {};
  },
  set: async () => deny('storage.set'),
  remove: async () => deny('storage.remove'),
};
const manifest = JSON.parse(assets['manifest.json']);
const browser = {
  runtime: {
    id: 'aibrowse',
    getManifest: () => manifest,
    getURL: () => deny('resource'),
    onMessage: event,
    sendMessage: async () => deny('rpc'),
  },
  storage: { local: storage, sync: storage, session: storage, onChanged: event },
  i18n: { getUILanguage: () => 'en', getAcceptLanguages: async () => ['en'] },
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
  document: {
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
  },
  console: { debug() {}, info() {}, log() {}, warn() {}, error() {} },
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  atob,
  btoa,
  performance,
  crypto: globalThis.crypto,
  AbortController,
  AbortSignal,
  Event,
  EventTarget,
  DOMException,
  HTMLAnchorElement: class {},
  HTMLElement: class {},
  fetch: async () => deny('network'),
  addEventListener() {},
  removeEventListener() {},
  clearTimeout,
  clearInterval,
  setTimeout: (fn, ...args) => {
    if (timers.size >= 64) return deny('timer-budget');
    const id = setTimeout(fn, ...args);
    timers.add(id);
    return id;
  },
  setInterval: (fn, ...args) => {
    if (timers.size >= 64) return deny('timer-budget');
    const id = setInterval(fn, ...args);
    timers.add(id);
    return id;
  },
  chrome: browser,
  browser,
  immersiveTranslateBrowserAPI: browser,
};
Object.assign(context, { window: context, self: context, top: context });
vm.createContext(context);
const services = ['google', 'bing', 'custom1'],
  host = (s) => (s === 'custom1' ? 'aibrowse-model' : s);
try {
  vm.runInContext(program, context, { timeout: 10000 });
  for (const [index, main] of services.entries())
    for (const subtitle of services)
      for (const enable of [false, true]) {
        const input = services[(index + 1) % 3],
          hover = services[(index + 2) % 3],
          selection = subtitle;
        facade = api.createTranslationClientFacade({
          settings: {
            version: 2,
            revision: 4,
            values: {
              sourceLanguage: 'en',
              targetLanguage: 'zh-CN',
              interfaceLanguage: 'en',
              translationMode: 'dual',
              translationPosition: 'after',
              translationTheme: 'none',
              pcFloatBall: { enable: true },
              service: host(main),
              inputTranslationService: host(input),
              mouseHoverTranslationService: host(hover),
              subtitleTranslateService: host(subtitle),
              generalRule: {
                'selectionTranslation.add': { enable, service: host(selection) },
                'subtitleRule.add': { autoEnableSubtitle: enable, disabled: !enable },
              },
            },
          },
          manifest,
          documentUrl: 'https://fixture.invalid/',
          host: { translate: async () => deny('provider'), cancel: async () => true },
          getControlledConfig: async (_url, value) => value,
        });
        const approved = (await facade.browser.storage.local.get(null)).fullLocalUserConfig;
        const result = await context.mergeOriginal('https://fixture.invalid/', approved);
        assert.equal(result.translationService, main);
        assert.equal(result.inputTranslationService, input);
        assert.equal(result.mouseHoverTranslationService, hover);
        assert.equal(result.subtitleTranslateService, subtitle);
        assert.equal(result.generalRule.selectionTranslation.service, selection);
        assert.equal(result.generalRule.selectionTranslation.enable, enable);
        assert.equal(result.generalRule.subtitleRule.autoEnableSubtitle, enable);
        assert.equal(result.generalRule.subtitleRule.disabled, !enable);
        assert.equal(result.disableRuleUpdate, true);
        assert.equal(result.isFreeModelMode, false);
        assert.equal(result.rawUserConfig, approved);
        rows.push({ main, input, hover, subtitle, selection, enable, pass: true });
        facade.dispose();
        facade = undefined;
      }
  const panelRows = [];
  for (const entry of [undefined, 'hidden', 'hover', 'pin']) {
    facade = api.createTranslationClientFacade({
      settings: {
        version: 2,
        revision: 4,
        values: {
          sourceLanguage: 'en',
          targetLanguage: 'zh-CN',
          interfaceLanguage: 'en',
          translationMode: 'dual',
          translationPosition: 'after',
          translationTheme: 'none',
          service: 'google',
          pcFloatBall: { enable: true, ...(entry === undefined ? {} : { sidePanelEntry: entry }) },
        },
      },
      manifest,
      documentUrl: 'https://fixture.invalid/',
      host: { translate: async () => deny('provider'), cancel: async () => true },
      getControlledConfig: async (_url, value) => value,
    });
    const approved = (await facade.browser.storage.local.get(null)).fullLocalUserConfig;
    const config = await context.mergeOriginal('https://fixture.invalid/', approved);
    const priorReads = usageReads;
    const panel = await context.panelOriginal({ config, rule: {} }, approved);
    assert.equal(approved['pcFloatBall.add'].sidePanelEntry, entry);
    if (entry === undefined) {
      assert.equal(Object.hasOwn(approved['pcFloatBall.add'], 'sidePanelEntry'), false);
      assert.equal(panel.derivedAutoPinSidePanelByUsage, undefined);
    } else {
      assert.equal(panel.sidePanelEntry, entry);
      assert.equal(usageReads, priorReads);
    }
    panelRows.push({
      entry: entry ?? 'unspecified',
      actual: panel.sidePanelEntry ?? 'unspecified',
      usageReads: usageReads - priorReads,
      pass: true,
    });
    facade.dispose();
    facade = undefined;
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(trace, []);
  process.stdout.write(
    JSON.stringify(
      {
        status: 'PASS limited actual t0/Fr merge with production facade',
        rows,
        panelRows,
        trace,
        original: hash(assets['content_main.js']),
        transformedForOfflineExecution: hash(program),
        policyHash: hash(fs.readFileSync('src/main/translation/client-background-policy.ts')),
        native: 0,
        network: 0,
        provider: 0,
        limits: [
          'module DOM ports only, no rendering or media evidence',
          'built-in resource fetch replaced with exact pinned local asset',
          'global original config algorithms retained, 18 mixed-purpose/checkbox combinations',
        ],
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  facade?.dispose();
  for (const timer of timers) {
    clearTimeout(timer);
    clearInterval(timer);
  }
}

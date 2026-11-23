// Read pinned program assets only; evaluate original merge functions with bounded in-memory data.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import process from 'node:process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { build } from 'esbuild';
import { defaultProgramPath, sha256, CONTENT_SHA256 } from './subtitle-original.mjs';

const root = path.dirname(defaultProgramPath());
const source = fs.readFileSync(path.join(root, 'content_main.js'), 'utf8');
assert.equal(sha256(source), CONTENT_SHA256);
const defaultsText = fs.readFileSync(path.join(root, 'default_config.content.json'), 'utf8');
assert.equal(
  sha256(defaultsText),
  '2e0cdb10b06198b28f76815647ca71434ce0499524f30414cc166d5b8cb93320',
);
const defaults = JSON.parse(defaultsText);
assert.deepEqual(defaults.rules, []);
const occurrences = [];
function inventory(value, at = 'defaults') {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (key === 'enableSubtitle') occurrences.push({ path: `${at}.${key}`, value: item });
    inventory(item, `${at}.${key}`);
  }
}
inventory(defaults);
assert.deepEqual(occurrences, [{ path: 'defaults.generalRule.enableSubtitle', value: false }]);
const names = ['bm', 'r8e', 'OG', 'Fr', 'NG', 'cy', 'zu', 'i8e', 'o8e', 'Q7', 'mx'];
const ast = ts.createSourceFile('pinned.js', source, 99, true),
  pieces = new Map();
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
    assert.ok(!pieces.has(node.name.text));
    pieces.set(node.name.text, node.getText(ast));
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(pieces.size, names.length);
const realm = vm.createContext({
  I: {
    warn() {
      throw Error('非纯配置');
    },
  },
});
vm.runInContext([...pieces.values()].join('\n'), realm, { timeout: 1000 });
const merge = (base, delta) =>
  JSON.parse(
    JSON.stringify(
      vm.runInContext(`bm(${JSON.stringify(base)},${JSON.stringify(delta)})`, realm, {
        timeout: 1000,
      }),
    ),
  );
const base = {
  condition: defaults.generalRule.condition,
  enableSubtitle: defaults.generalRule.enableSubtitle,
  subtitleRule: defaults.generalRule.subtitleRule,
};
const delta = { 'subtitleRule.add.[1.29.7]': defaults.generalRule['subtitleRule.add.[1.29.7]'] };
const normal = merge(base, delta),
  late = { ...normal, enableSubtitle: true };
assert.equal(normal.enableSubtitle, false);
assert.equal(normal.subtitleRule.autoEnableSubtitle, true);
assert.equal(normal.subtitleRule.disabled, false);
assert.deepEqual(late, merge({ ...base, enableSubtitle: true }, delta));
const condition = {
  condition: {
    enableSubtitle: {
      true: { 'subtitleRule.add': { marker: 'true', attachRule: { appendSelector: '.fixture' } } },
      false: { 'subtitleRule.add': { marker: 'false', disabled: true } },
    },
  },
};
const wrong = { ...merge(normal, condition), enableSubtitle: true };
const correct = merge({ ...normal, enableSubtitle: true }, condition);
assert.equal(wrong.subtitleRule.marker, 'false');
assert.equal(wrong.subtitleRule.disabled, true);
assert.equal(correct.subtitleRule.marker, 'true');
assert.notDeepEqual(wrong, correct);

const output = await build({
  stdin: {
    contents: `export * from './src/main/translation/client-subtitle-capability';export * from './src/main/translation/client-subtitle-settings';export {readClientAssets} from './src/main/translation/client-assets';export {buildActivatedClientScript} from './src/main/translation/client-script';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', output.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const api = module.exports,
  policy = api.createClientSubtitleSettingsPolicy();
const ctx = {
  config: { generalRule: normal, rules: [], rawUserConfig: {} },
  rule: normal,
  state: {},
};
const before = JSON.stringify(ctx);
assert.equal(policy.allowsContext(api.createNativeSubtitleContext(true)(ctx)), true);
assert.equal(JSON.stringify(ctx), before);
assert.equal(
  policy.allowsContext(api.createNativeSubtitleContext(true)({ ...ctx, rule: wrong })),
  false,
);
const assets = api.readClientAssets(root);
const settings = {
  version: 1,
  revision: 0,
  values: {
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: true },
  },
};
const authorization = { leaseId: 'qualification', nonce: 'a'.repeat(32) };
const buildScript = (saved, capability) =>
  api.buildActivatedClientScript(
    assets,
    saved,
    'https://example.test/',
    authorization,
    undefined,
    undefined,
    capability,
  ).script;
function activation(script) {
  const prefix = "return globalThis.__aibrowseTranslationCommand('activate',";
  const start = script.indexOf(prefix) + prefix.length;
  assert.ok(start >= prefix.length);
  return JSON.parse(script.slice(start, script.indexOf(');\nconst define=', start)));
}
const legacy = {
  ...settings,
  values: { ...settings.values, generalRule: { enableSubtitle: true } },
};
assert.equal(activation(buildScript(legacy)).nativeSubtitleCapability, false);
assert.equal(
  activation(buildScript(legacy, { kind: 'native-loaded-hidden-plain-v1' }))
    .nativeSubtitleCapability,
  false,
);
const script = buildScript(settings, api.createNativeSubtitleCapability());
const active = activation(script);
assert.equal(active.nativeSubtitleCapability, true);
assert.equal(active.settings.values.generalRule?.enableSubtitle, undefined);
assert.ok(script.includes('readContext:()=>__aibrowseSubtitleContext(Ke())'));
assert.ok(script.includes('async function _5e(e){return __aibrowseSubtitle.start();'));
assert.equal(JSON.stringify(settings).includes('native-loaded'), false);
process.stdout.write(
  JSON.stringify(
    {
      status: 'PASS限定自动能力和原合并等价',
      programHash: CONTENT_SHA256,
      functionHashes: Object.fromEntries([...pieces].map(([name, code]) => [name, sha256(code)])),
      actualDefaultLateEqualsEarly: true,
      syntheticConditionalLateRejected: true,
      actualProductionBuildMissingAndForgedCapabilityRejected: true,
      actualProductionBuildIssuedCapabilitySeparatedFromSettings: true,
      sourceAndRawUnchanged: true,
      sourceScriptHash: sha256(script),
      native: 0,
      network: 0,
      provider: 0,
    },
    null,
    2,
  ) + '\n',
);

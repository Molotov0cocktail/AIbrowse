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
const ast = ts.createSourceFile('content_main.js', source, 99, true, ts.ScriptKind.JS);
const names = ['oL', 'mb', 'NX', 'aL', 'sL', 'OX', 'dC', 'BX', 'ZNe', 'fee', 'Zd', 'hee', 'JNe'];
const functions = new Map(),
  bindings = new Map();
const expectedBindings = {
  Ue: '"immersiveTranslate"',
  IG: 'Ue+"SyncStoreKey_"',
  e8e: 'Ue+"StoreKey_"',
  RX: '"feature_usage_stats"',
  Ele: '"power-user-stats"',
  HX: '"language_service_available"',
  Ij: '"floatBallGuideShowCount"',
  pve: '"floatBallGuideDismissedAt"',
};
function scan(node) {
  if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
    assert.equal(functions.has(node.name.text), false);
    functions.set(node.name.text, node.getText(ast));
  }
  let name, value;
  if (ts.isVariableDeclaration(node) && node.initializer) {
    name = node.name.getText(ast);
    value = node.initializer.getText(ast);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    name = node.left.getText(ast);
    value = node.right.getText(ast);
  }
  if (Object.hasOwn(expectedBindings, name)) {
    assert.equal(bindings.has(name), false);
    assert.equal(value, expectedBindings[name]);
    bindings.set(name, value);
  }
  ts.forEachChild(node, scan);
}
scan(ast);
assert.equal(bindings.size, Object.keys(expectedBindings).length);
assert.ok(source.includes('He.local.set("lastTranslate",'));
const bundle = await build({
  stdin: {
    contents: "export {createTranslationClientFacade} from './src/main/translation/client-facade';",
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
const errors = [],
  attempts = [];
const context = vm.createContext({
  Date,
  RX: 'feature_usage_stats',
  E0: 7,
  QNe: 7,
  He: {
    local: {
      get: async (_key, fallback) => fallback,
      set: async (key, value) => {
        attempts.push({ key, fieldCount: Object.keys(value).length });
        return facade.browser.storage.local.set({ [key]: value });
      },
    },
  },
  I: { error: (error) => errors.push(error.message) },
});
vm.runInContext(names.map((name) => functions.get(name)).join(';'), context);
await assert.rejects(
  vm.runInContext('dC("subtitle")', context),
  /\[storage.set:feature_usage_stats\]/,
);
await assert.rejects(
  vm.runInContext('BX("text_side",7,true)', context),
  /\[storage.set:feature_usage_stats\]/,
);
const original = { autoPinSidePanelUsageThreshold: 3 };
context.config = original;
const unchanged = await vm.runInContext('ZNe(config,{},"pcFloatBall",true)', context);
assert.equal(unchanged, original);
assert.deepEqual(errors, ['原客户端存储写入被拒绝：[storage.set:feature_usage_stats]']);
assert.equal(attempts.length, 3);
const diagnosticKeys = [
  'feature_usage_stats',
  'power-user-stats',
  'lastTranslate',
  'immersiveTranslateStoreKey_language_service_available',
  'immersiveTranslateSyncStoreKey_floatBallGuideShowCount',
  'immersiveTranslateSyncStoreKey_floatBallGuideDismissedAt',
];
for (const key of diagnosticKeys)
  await assert.rejects(
    facade.browser.storage.local.set({ [key]: 'synthetic-private-value' }),
    (error) => error.message === `原客户端存储写入被拒绝：[storage.set:${key}]`,
  );
await assert.rejects(
  facade.browser.storage.local.set({ 'synthetic-private-key': 'synthetic-private-value' }),
  (error) => error.message === '原客户端存储写入被拒绝：[storage.set:unknown]',
);
facade.dispose();
const report = {
  pass: true,
  sourceSha256: hash(source),
  diagnosticKeys,
  originalFunctionHashes: Object.fromEntries(
    names.map((name) => [name, hash(functions.get(name))]),
  ),
  originalBindingHashes: Object.fromEntries(
    [...bindings].map(([name, text]) => [name, hash(text)]),
  ),
  trace: attempts,
  errorClasses: errors,
  findings: [
    'dC first scene increment writes feature_usage_stats',
    'BX read/prune also writes even empty state',
    'ZNe catches BX write failure and logs generic error; preserves config',
    'finite static keys only; all writes still denied',
  ],
  nativeUnknownAttribution: 'not established by this reproduction',
};
fs.writeFileSync(
  'log/translation-integration-20261107/client-background-storage-repro.json',
  JSON.stringify(report, null, 2) + '\n',
);
process.stdout.write(
  JSON.stringify({
    pass: true,
    attempts: attempts.length,
    diagnostics: diagnosticKeys.length,
    nativeUnknownAttribution: report.nativeUnknownAttribution,
  }) + '\n',
);

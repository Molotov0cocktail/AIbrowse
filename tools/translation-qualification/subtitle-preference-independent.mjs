// Execute only pinned pure original simple-mode functions, against the production policy.
import fs from 'node:fs';
import process from 'node:process';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import { build } from 'esbuild';
import { defaultProgramPath, CONTENT_SHA256, sha256 } from './subtitle-original.mjs';
const source = fs.readFileSync(defaultProgramPath(), 'utf8');
assert.equal(sha256(source), CONTENT_SHA256);
const ast = ts.createSourceFile('original.js', source, 99, true),
  names = ['ad', 'rn', 'wwe', 'Lu'],
  pieces = new Map(),
  assignments = new Map();
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
    assert.ok(!pieces.has(node.name.text));
    pieces.set(node.name.text, node.getText(ast));
  }
  if (
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    ['$g', 'SE'].includes(node.left.text) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    assert.ok(!assignments.has(node.left.text));
    assignments.set(node.left.text, node.getText(ast));
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(pieces.size, 4);
assert.equal(assignments.size, 2);
const realm = vm.createContext({});
vm.runInContext(
  [...pieces.values()].join('\n') +
    '\nlet $g,SE;' +
    assignments.get('$g') +
    ';' +
    assignments.get('SE') +
    ';',
  realm,
  { timeout: 1000 },
);
const output = await build({
  stdin: {
    contents: `export {createClientSubtitleSettingsPolicy} from './src/main/translation/client-subtitle-settings';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
});
const mod = { exports: {} };
new Function('module', 'exports', output.outputFiles[0].text)(mod, mod.exports);
const policy = mod.exports.createClientSubtitleSettingsPolicy();
const configurations = [
  { popupMode: 'simple' },
  { popupMode: 'simple', simpleModeDisabledFeatures: [] },
  { popupMode: 'simple', simpleModeDisabledFeatures: ['subtitle'] },
  { popupMode: 'simple', simpleModeDisabledFeatures: ['input'] },
  { popupMode: 'full', simpleModeDisabledFeatures: ['subtitle'] },
  {
    popupMode: 'full',
    rawUserConfig: { popupMode: 'simple', simpleModeDisabledFeatures: ['subtitle'] },
  },
];
const results = [];
for (const config of configurations) {
  const disabled = vm.runInContext(`rn(${JSON.stringify(config)},'subtitle')`, realm, {
    timeout: 1000,
  });
  const ctx = {
    rule: { enableSubtitle: true, subtitleRule: { autoEnableSubtitle: true, disabled: false } },
    config,
  };
  assert.equal(policy.allowsContext(ctx), !disabled);
  results.push({ config, originalDisabled: disabled, policyAllowed: !disabled });
}
const stored = { generalRule: { enableSubtitle: true }, popupMode: 'simple' },
  before = JSON.stringify(stored);
assert.equal(policy.allowsStored(stored), true);
assert.equal(JSON.stringify(stored), before);
for (const bad of ['subtitle', new Array(1), [1]])
  assert.equal(policy.allowsStored({ ...stored, simpleModeDisabledFeatures: bad }), false);
process.stdout.write(
  JSON.stringify(
    {
      status: 'PASS限定原simple规则与缺省不补写',
      installedContent: CONTENT_SHA256,
      functions: Object.fromEntries([...pieces].map(([name, code]) => [name, sha256(code)])),
      results,
      native: 0,
      network: 0,
      provider: 0,
    },
    null,
    2,
  ) + '\n',
);

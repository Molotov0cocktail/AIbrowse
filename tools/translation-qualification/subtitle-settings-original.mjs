// Fixed original checkbox callbacks and rule merge through the production local UI facade.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';

const root = process.argv[2];
if (!root) throw Error('必须提供固定原客户端程序目录');
const sha = (value) => createHash('sha256').update(value).digest('hex');
function load(file, expected) {
  const bytes = fs.readFileSync(path.join(root, file));
  assert.equal(sha(bytes), expected, file);
  return bytes.toString('utf8');
}
const hashes = {
  options: 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058',
  content: '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  defaults: 'f8f1452d56ab2d035072e2158f14faa88ab83eafa4f21e052ac5c950d86a2cc8',
};
const options = ts.createSourceFile('options.js', load('options.js', hashes.options), 99, true);
const content = ts.createSourceFile(
  'content.js',
  load('content_main.js', hashes.content),
  99,
  true,
);
const defaults = JSON.parse(load('default_config.json', hashes.defaults));
const controls = new Map();
let original;
function collect(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'Y_') original = node;
  ts.forEachChild(node, collect);
}
collect(options);
assert.ok(original);
function callbacks(node) {
  if (ts.isObjectLiteralExpression(node)) {
    const properties = new Map(
      node.properties
        .filter(ts.isPropertyAssignment)
        .map((p) => [p.name.getText(options), p.initializer]),
    );
    const id = properties.get('id');
    if (
      id &&
      ts.isStringLiteral(id) &&
      ['subtitle.autoEnableSubtitle', 'subtitle.disabledSubtitle'].includes(id.text)
    ) {
      assert.ok(!controls.has(id.text));
      controls.set(id.text, {
        callback: properties.get('onChange').getText(options),
        checked: properties.get('checked').getText(options),
      });
    }
  }
  ts.forEachChild(node, callbacks);
}
callbacks(original);
assert.equal(controls.size, 2);
const names = [
  'bm',
  'r8e',
  'OG',
  'Fr',
  'NG',
  'cy',
  'zu',
  'i8e',
  'o8e',
  'Q7',
  'mx',
  'ad',
  'rn',
  'Lu',
  'wwe',
];
const pieces = content.statements
  .filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text))
  .map((node) => node.getText(content));
assert.equal(pieces.length, names.length);
const mergeRealm = vm.createContext({
  I: {
    warn() {
      throw Error('非纯配置');
    },
  },
});
const constants = new Map();
function captureConstants(node) {
  if (
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    ['$g', 'SE'].includes(node.left.text) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    assert.ok(!constants.has(node.left.text));
    constants.set(node.left.text, node.right.getText(content));
  }
  ts.forEachChild(node, captureConstants);
}
captureConstants(content);
assert.equal(constants.size, 2);
vm.runInContext(
  `const $g=${constants.get('$g')},SE=${constants.get('SE')};` + pieces.join('\n'),
  mergeRealm,
);
const clone = (value) => JSON.parse(JSON.stringify(value));
const merge = (base, patch) =>
  vm.runInContext(`bm(${JSON.stringify(base)},${JSON.stringify(patch)})`, mergeRealm);
const base = merge(
  { subtitleRule: defaults.generalRule.subtitleRule },
  { 'subtitleRule.add.[1.29.7]': defaults.generalRule['subtitleRule.add.[1.29.7]'] },
);
assert.equal(base.subtitleRule.autoEnableSubtitle, true);
assert.equal(base.subtitleRule.disabled, false);
assert.equal(defaults.generalRule.enableSubtitle, false);
const output = await build({
  stdin: {
    contents: `export {createTranslationUiFacade} from './src/main/translation/ui-facade';export {createClientSubtitleSettingsPolicy} from './src/main/translation/client-subtitle-settings';`,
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
const policy = module.exports.createClientSubtitleSettingsPolicy();
const modes = [];
for (const config of [
  {},
  { popupMode: 'simple' },
  { popupMode: 'simple', simpleModeDisabledFeatures: [] },
  { popupMode: 'simple', simpleModeDisabledFeatures: ['input'] },
  { popupMode: 'simple', simpleModeDisabledFeatures: ['subtitle'] },
  {
    popupMode: 'full',
    rawUserConfig: { popupMode: 'simple', simpleModeDisabledFeatures: ['subtitle'] },
  },
]) {
  const disabled = vm.runInContext(`rn(${JSON.stringify(config)},'subtitle')`, mergeRealm);
  const allowed = policy.allowsContext({
    config,
    rule: { enableSubtitle: true, subtitleRule: { autoEnableSubtitle: true, disabled: false } },
  });
  assert.equal(allowed, !disabled);
  modes.push({ config, originalDisabled: disabled, privateAllowed: allowed });
}
let saved = {
  version: 2,
  revision: 0,
  values: {
    service: 'google',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: true },
    generalRule: { enableSubtitle: true, mouseHoverHoldKey: 'Alt' },
  },
};
const facade = module.exports.createTranslationUiFacade({
  kind: 'options',
  read: async () => ({
    settings: saved,
    target: { id: 1, title: 'fixture', url: 'https://fixture.test/' },
  }),
  save: async (revision, values) => {
    assert.equal(revision, saved.revision);
    saved = { version: 2, revision: revision + 1, values };
    return saved;
  },
  hasGesture: () => true,
  command: async () => true,
  report() {},
});
const get = async () =>
  (await facade.browser.runtime.sendMessage({ payload: { method: 'getUserConfig' } })).data;
const changes = [];
for (const [id, checked, key] of [
  ['subtitle.autoEnableSubtitle', false, 'autoEnableSubtitle'],
  ['subtitle.disabledSubtitle', true, 'disabled'],
  ['subtitle.autoEnableSubtitle', true, 'autoEnableSubtitle'],
  ['subtitle.disabledSubtitle', false, 'disabled'],
]) {
  const before = await get();
  let patch;
  const realm = vm.createContext({
    i: (updater) => {
      patch = clone(updater(clone(before)));
    },
  });
  const control = controls.get(id);
  vm.runInContext(`(${control.callback})({target:{checked:${checked}}})`, realm);
  assert.equal(patch.generalRule['subtitleRule.add'][key], checked);
  await facade.browser.runtime.sendMessage({ payload: { method: 'setUserConfig', data: patch } });
  const user = await get(),
    effective = merge(base, user.generalRule);
  const readBack = vm.runInNewContext(control.checked, { t: { generalRule: effective } });
  assert.equal(readBack, checked);
  assert.equal(user.generalRule.enableSubtitle, true, '工程能力门不由原 checkbox 改写');
  assert.equal(user.generalRule.mouseHoverHoldKey, 'Alt');
  changes.push({ id, checked, readBack, delta: clone(user.generalRule['subtitleRule.add']) });
}
await facade.browser.runtime.sendMessage({
  payload: { method: 'setUserConfig', data: { generalRule: { mouseHoverHoldKey: 'Ctrl' } } },
});
assert.deepEqual((await get()).generalRule['subtitleRule.add'], {
  autoEnableSubtitle: true,
  disabled: false,
});
const report = {
  pass: true,
  hashes,
  functions: { Y_: sha(original.getText(options)), merge: pieces.map(sha) },
  versionEffectiveDefault: {
    autoEnableSubtitle: base.subtitleRule.autoEnableSubtitle,
    disabled: base.subtitleRule.disabled,
    enableSubtitle: defaults.generalRule.enableSubtitle,
  },
  changes,
  modes,
  native: 0,
  network: 0,
  provider: 0,
  boundary:
    '原 Y_ 两 checkbox 的实际 updater/checked 表达式 + 原 bm/OG/Fr 定向合并 + 生产 UI facade 保存读回；手势port仅离线授权替身，不声称 native UI 或其它字幕选项合格。',
};
console.log(JSON.stringify(report, null, 2));

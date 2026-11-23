// Fixed original settings callbacks, merge and module initialization gates. No network or native UI.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import process from 'node:process';
import console from 'node:console';
import ts from 'typescript';
const root = process.argv[2];
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
function load(file, hash) {
  const bytes = fs.readFileSync(path.join(root, file));
  assert.equal(sha(bytes), hash, file);
  return bytes.toString('utf8');
}
function extract(file, hash, names) {
  const source = load(file, hash),
    ast = ts.createSourceFile(file, source, 99, true, 1);
  const functions = {},
    identities = {};
  function visit(n) {
    if (ts.isFunctionDeclaration(n) && names.includes(n.name?.text)) {
      const name = n.name.text;
      assert(!functions[name]);
      functions[name] = n.getText(ast);
      identities[name] = { start: n.getStart(ast), end: n.end, sha256: sha(functions[name]) };
    }
    const named = ts.isVariableDeclaration(n)
      ? n.name.getText(ast)
      : ts.isBinaryExpression(n) && ts.isIdentifier(n.left)
        ? n.left.text
        : null;
    const initializer = ts.isVariableDeclaration(n)
      ? n.initializer
      : ts.isBinaryExpression(n)
        ? n.right
        : null;
    if (named && names.includes(named) && initializer) {
      assert(!functions[named]);
      functions[named] = `const ${named}=${initializer.getText(ast)};`;
      identities[named] = {
        start: initializer.getStart(ast),
        end: initializer.end,
        sha256: sha(initializer.getText(ast)),
      };
    }
    ts.forEachChild(n, visit);
  }
  visit(ast);
  assert.equal(Object.keys(functions).length, names.length);
  return { functions, identities, sha256: hash };
}
const content = extract(
  'content_main.js',
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  [
    'ad',
    'rn',
    'Lu',
    'wwe',
    'ZH',
    'aK',
    'fLe',
    'hLe',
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
    'k2',
    'Y2',
    'd$e',
  ],
);
const options = extract(
  'options.js',
  'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058',
  ['pOe', 'FOe', 'HFe', 'No', 'Zg', 'Zae', 'Jae', '_Oe', 'z5e', 'H5e', 'Dw', 'LOe', 'Pp', 'kg'],
);
const popup = extract(
  'popup.js',
  'e7d197c2cf52d92a9a68021ae6cc04ae57eafef1514a65abcf7afdf18508d9b3',
  ['pc', 'oT', 'ru', 'XW', 'aT'],
);
const defaultHash = 'f8f1452d56ab2d035072e2158f14faa88ab83eafa4f21e052ac5c950d86a2cc8';
const defaults = JSON.parse(load('default_config.json', defaultHash));
const localeHash = '0e379b6133d3679222b6f5d6104b7cf560a3a77da320fb018404cc4424d4a430';
const locale = JSON.parse(load('locales.json', localeHash))['zh-CN'];
const clone = (value) => JSON.parse(JSON.stringify(value));
let inputRegistrations = 0,
  hoverRegistrations = 0,
  selectionRegistrations = 0;
const frame = {
  document: {
    body: {},
    addEventListener() {
      selectionRegistrations++;
    },
    removeEventListener() {},
  },
};
const sandbox = vm.createContext({
  pLe: [],
  I: {
    warn() {},
    error(error) {
      throw error;
    },
    debug() {},
  },
  XYe() {},
  ig: () => [frame],
  qge() {},
  Ome() {},
  eKe() {
    inputRegistrations++;
  },
  Ype: 0,
  kg: undefined,
  Kpe() {},
  PB() {},
  qw() {},
  ki: async () => ({}),
  Ru: () => true,
  Ke: () => null,
  Qw() {
    hoverRegistrations++;
  },
  Je: () => ({ any: false }),
  Wc: [],
  b$e() {},
  The() {},
  xhe() {},
  T$e() {},
});
vm.runInContext(
  'const $g=["selection","writing","hover","input","subtitle"],SE=$g.filter(x=>x!=="subtitle");' +
    Object.values(content.functions).join('\n'),
  sandbox,
);
const base = {
  popupMode: defaults.popupMode,
  simpleModeDisabledFeatures: undefined,
  enableInputTranslation: defaults.enableInputTranslation,
  enableInputTranslationWithoutTriggerKey: defaults.enableInputTranslationWithoutTriggerKey,
  generalRule: {
    mouseHoverHoldKey: defaults.generalRule.mouseHoverHoldKey,
    mouseHoverPreferenceKey: defaults.generalRule.mouseHoverPreferenceKey,
    selectionTranslation: clone(defaults.generalRule.selectionTranslation),
  },
  shortcuts: clone(defaults.shortcuts),
};
let state = {},
  lastPatch;
const save = (value) => {
  lastPatch = typeof value === 'function' ? value(state) : value;
  state = { ...state, ...clone(lastPatch) };
  return state;
};
const ui = vm.createContext({
  Cf: () => false,
  Ke: () => [state, save],
  He: {},
  K: () => ({ t: (key) => key }),
  c: (type, props) => ({ type, props }),
  Te: 'fragment',
  Ze: 'title',
  rg: 'shortcut-control',
  Ia: (cfg) => cfg.inputTargetLanguage,
  Ht: (code) => code,
  Cl: {},
  $o: () => true,
  Lt() {},
});
vm.runInContext(Object.values(options.functions).join('\n'), ui);
function find(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const result = find(child, predicate);
      if (result) return result;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  return predicate(node) ? node : find(node.props?.children, predicate);
}
const changes = [];
const inputTree = ui.pOe({ config: defaults });
find(inputTree, (n) => n.props?.id === 'enableInputTranslation').props.onChange({
  target: { checked: false },
});
assert.deepEqual(clone(lastPatch), {
  enableInputTranslation: false,
  enableInputTranslationWithoutTriggerKey: false,
});
changes.push({ control: 'enableInputTranslation', patch: clone(lastPatch) });
state = {};
const selectionTree = ui.FOe({ config: defaults });
find(selectionTree, (n) => n.props?.id === 'enableSelectionTranslation').props.onChange({
  target: { checked: true },
});
assert.equal(lastPatch.generalRule['selectionTranslation.add'].enable, true);
changes.push({ control: 'enableSelectionTranslation', patch: clone(lastPatch) });
const selectionPatch = clone(lastPatch);
state = {};
const hoverTree = ui.HFe({ setSettings: save, config: defaults, localConfig: {} });
hoverTree.props.onChange('Ctrl', true);
assert.equal(lastPatch.generalRule.mouseHoverHoldKey, 'Ctrl');
assert.equal(lastPatch.generalRule.mouseHoverPreferenceKey, 'Ctrl');
changes.push({ control: 'mouseHoverHoldKey', patch: clone(lastPatch) });

const modeCases = [];
const merge = (initial, patch) =>
  vm.runInContext(`aK(${JSON.stringify(initial)},${JSON.stringify(patch)})`, sandbox);
for (const mode of ['full', 'simple']) {
  let modePatch;
  await sandbox.ZH(mode, async (callback) => {
    modePatch = callback();
  });
  const cfg = await merge(base, { ...selectionPatch, ...modePatch });
  cfg.rawUserConfig = { ...selectionPatch, ...modePatch };
  assert.equal(
    cfg.generalRule.selectionTranslation.triggerMode,
    defaults.generalRule.selectionTranslation.triggerMode,
  );
  inputRegistrations = hoverRegistrations = selectionRegistrations = 0;
  const ctx = { config: cfg, rule: cfg.generalRule };
  sandbox.k2(ctx);
  await sandbox.Y2(ctx);
  sandbox.d$e(ctx, frame);
  assert.equal(inputRegistrations, mode === 'full' ? 1 : 0);
  assert.equal(hoverRegistrations, mode === 'full' ? 1 : 0);
  assert.equal(selectionRegistrations, mode === 'full' ? 3 : 0);
  assert.equal(sandbox.rn(cfg, 'subtitle'), false);
  modeCases.push({
    mode,
    patch: clone(modePatch),
    inputRegistrations,
    hoverRegistrations,
    selectionRegistrations,
  });
}
const override = { popupMode: 'full', rawUserConfig: { popupMode: 'simple' } };
assert.equal(sandbox.rn(override, 'input'), true);
assert.equal(sandbox.rn({ popupMode: 'simple', simpleModeDisabledFeatures: [] }, 'input'), false);
const narrowed = { popupMode: 'simple', simpleModeDisabledFeatures: ['input', 'input', 'unknown'] };
assert.deepEqual(clone(sandbox.ad(narrowed)), ['input']);
const wrong = await merge(base, {
  generalRule: { selectionTranslation: { enable: true } },
});
assert.equal(wrong.generalRule.selectionTranslation.triggerMode, undefined);
const proper = await merge(base, selectionPatch);
assert.equal(proper.generalRule.selectionTranslation.triggerMode, 'mini');
const pop = vm.createContext({});
vm.runInContext(
  'const Gi=["selection","writing","hover","input","subtitle"],Wh=Gi.filter(x=>x!=="subtitle");' +
    Object.values(popup.functions).join('\n'),
  pop,
);
let popupPatch;
await pop.aT(
  'simple',
  async (callback) => {
    popupPatch = callback();
  },
  ['input', 'unknown', 'hover'],
);
assert.deepEqual(clone(popupPatch), {
  popupMode: 'simple',
  simpleModeDisabledFeatures: ['hover', 'input'],
});
for (const feature of ['input', 'hover', 'selection', 'writing', 'subtitle'])
  assert.equal(
    pop.oT({ popupMode: 'simple' }, feature),
    sandbox.rn({ popupMode: 'simple' }, feature),
  );
const topKeys = [
  'popupMode',
  'enableInputTranslation',
  'enableInputTranslationWithoutTriggerKey',
  'inputTranslationMode',
  'inputTargetLanguage',
  'enableEnToZhInputTargetLang',
  'inputTranslationService',
  'mouseHoverTranslationService',
  'inputStartingTriggerKey',
  'inputTrailingTriggerKey',
  'inputTrailingTriggerKeyRepeatTimes',
  'inputTrailingTriggerKeyTimeout',
  'inputTrailingTriggerKeyTimeout.add_v.[1.24.1]',
];
const labels = {};
const shortcutCases = [];
for (const [input, valid] of [
  ['Alt+A', true],
  [' ctrl + i ', true],
  ['', true],
  ['Ctrl', false],
  ['A', false],
  ['Ctrl+Ctrl+A', false],
  ['Alt+A+B', false],
]) {
  const result = clone(ui.Zae(input));
  assert.equal(result.valid, valid, input);
  shortcutCases.push({ input, result });
}
assert.equal(
  ui.Jae('Alt+A', { type: 'command', id: 'translateInputBox' }, defaults.shortcuts, {}),
  true,
);
const shortcutMerged = await merge(base, { shortcuts: { translateInputBox: 'Ctrl+I' } });
assert.equal(shortcutMerged.shortcuts.translateInputBox, 'Ctrl+I');
assert.equal(shortcutMerged.shortcuts.toggleTranslatePage, 'Alt+A');
for (const key of [
  'enableSelectionTranslationTitle',
  'enableInputTranslationWithoutTriggerKeyTitle',
  'inputTargetLanguage',
  'mouseHoverHoldKey',
  'mouseHoldKeyOff',
  'mouseHoldKeyAuto',
  'selectionTranslationTriggerModeTitle',
  'shortcutSettingsTitle',
]) {
  assert(typeof locale[key] === 'string', key);
  labels[key] = locale[key];
}
const report = {
  status: 'PASS_LIMITED_ORIGINAL_SETTINGS_GATES',
  identities: { content: content.identities, options: options.identities, popup: popup.identities },
  assetHashes: {
    content: content.sha256,
    options: options.sha256,
    popup: popup.sha256,
    defaults: defaultHash,
    locale: localeHash,
  },
  defaults: Object.fromEntries(topKeys.map((key) => [key, defaults[key] ?? null])),
  selectionDefaults: Object.fromEntries(
    ['enable', 'triggerMode', 'triggerModeForIcon', 'enableWhenSameLanguage', 'enableAutoRead'].map(
      (key) => [key, defaults.generalRule.selectionTranslation[key]],
    ),
  ),
  shortcuts: defaults.shortcuts,
  shortcutCases,
  shortcutConflictRejected: true,
  originalEnums: vm.runInContext(
    '({hover:Pp,selectionModifiers:kg,shortcutModifiers:[...Dw],shortcutNamedKeys:[...LOe]})',
    ui,
  ),
  labels,
  originalCallbackPatches: changes,
  popupPatch,
  modeCases,
  negativeControls: {
    nestedReplacementLosesTriggerMode: true,
    rawUserConfigOverridesMergedMode: true,
    unknownFeatureFiltered: true,
  },
  limitations: [
    '原React仅节点/状态替身，执行原onChange；未经过真实preload/Store/IPC。',
    'aK/bm/OG/Fr为真实原合并，base仅目标字段，版本add_v与站点规则未执行；数字默认差量原样报告。',
    'k2/Y2/d$e为真实模块初始化门，输入/hover注册与DOM监听计数为替身；未证明鼠标/键盘正文授权、旧callback复验或native事件。',
    '原独立服务选择和语言控件尚未回放；快捷键执行No/Zae/Jae及merge但未执行整个JF页面事件/浏览器commands API。不把注册成功当已支持翻译。',
    '未接writing/subtitle、移动触控、截图、Pro服务、任意规则/自定义代码。',
  ],
  native: 'NOT RUN',
  externalNetworkRequests: 0,
};
const output = path.resolve(process.argv[3]),
  relative = path.relative(path.resolve('log/translation-integration-20261107'), output);
assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(
  JSON.stringify({ status: report.status, cases: modeCases.length, externalNetworkRequests: 0 }),
);

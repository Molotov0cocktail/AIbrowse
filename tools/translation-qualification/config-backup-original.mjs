// Offline qualification of pinned original configuration behavior, not product acceptance.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import process from 'node:process';
import console from 'node:console';
import { Blob, Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import ts from 'typescript';

const EXPECTED = 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058';
const names = ['Yc', 'uae', 'hNe', 'Z4', 'gBe', 'Kh', 'sw', 'Q4', 'z4'];
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const clone = (value) => JSON.parse(JSON.stringify(value));
const source = fs.readFileSync(path.join(process.argv[2], 'options.js'), 'utf8');
assert.equal(sha(source), EXPECTED, '原options身份不匹配');
const output = path.resolve(process.argv[3]);
const relative = path.relative(path.resolve('log/translation-integration-20261107'), output);
assert(
  relative && !relative.startsWith('..') && !path.isAbsolute(relative),
  '输出必须在既有受控日志目录',
);
const ast = ts.createSourceFile('options.js', source, 99, true, 1);
const functions = {},
  identities = {};
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
    const name = node.name.text;
    assert.equal(functions[name], undefined, '原函数不唯一');
    functions[name] = node.getText(ast);
    identities[name] = { start: node.getStart(ast), end: node.end, sha256: sha(functions[name]) };
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(Object.keys(functions).length, names.length);

const report = {
  status: 'RUNNING',
  asset: {
    file: 'options.js',
    sha256: EXPECTED,
    bytes: Buffer.byteLength(source),
    functions: identities,
  },
  observations: {},
  native: 'NOT RUN',
  externalNetworkRequests: 0,
  realCredentials: false,
  substitutions: [
    'React K/U/c/Te仅产生可检查节点，执行原gBe真实onClick/oninput/FileReader.onload回调；不证明真实浏览器DOM与输入。',
    'document/FileReader/Blob保存为合成内存对象；不调用native dialog或真实下载。',
    'mw返回null，n0/j4一旦调用立即失败；Et为内存设置快照，gw显式延迟提交。原z4/Kh/sw/Q4保持原函数。',
    'ze.local为仅userConfigHistory键的内存存储；Fi/Qr/Ja为内存词库CAS替身，并注入第二库保存失败。',
    'setTimeout记录调度，资格程序手动执行0ms术语回调；不证明真实计时器次序或崩溃恢复。',
    'gv固定原值4、HP固定userConfigHistory；历史样本只含settings，不证明Kh会过滤任意输入中的terms。',
  ],
};
try {
  const notices = [],
    warnings = [],
    timers = [],
    exports = [];
  let history = [],
    input = null,
    commit = null;
  const previousSettings = {
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationTheme: 'none',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  let settings = clone(previousSettings);
  const imported = {
    ...previousSettings,
    targetLanguage: 'ja',
    terms: {
      version: 1,
      data: [
        {
          id: 'custom-one',
          author: 'self',
          name: '合成一',
          glossaries: [{ k: 'one', v: '一', domain: 'fixture' }],
        },
        { id: 'custom-two', author: 'self', name: '合成二', glossaries: [{ k: 'two', v: '二' }] },
      ],
    },
  };
  const libraries = new Map();
  let saveAttempts = 0;
  const body = {
    appendChild(node) {
      node.parentNode = body;
    },
    removeChild(node) {
      node.parentNode = null;
    },
  };
  const context = vm.createContext({
    K: () => ({ t: (key) => key, setLang: async () => {} }),
    U: (initial) => [initial, () => {}],
    c: (type, props) => ({ type, props }),
    Te: 'fragment',
    ZC: 'import-icon',
    JC: 'export-icon',
    document: {
      body,
      createElement(tag) {
        assert.equal(tag, 'input');
        input = { style: {}, setAttribute() {}, click() {} };
        return input;
      },
    },
    FileReader: class {
      readAsText(file) {
        this.result = file.text;
        this.onload();
      }
    },
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
    },
    Lt: (message) => notices.push(message),
    St: (message) => warnings.push(message),
    yx: (message) => warnings.push(message),
    hx: () => {},
    Blob,
    um: { saveAs: async (blob) => exports.push(await blob.text()) },
    H: 'fixture',
    of: () => 'fixed',
    FA: () => false,
    l0: async () => null,
    mw: async () => null,
    n0: () => assert.fail('禁止原同步'),
    j4: () => assert.fail('禁止原网络'),
    Et: async () => clone(settings),
    gw: (next) =>
      new Promise((resolve) => {
        commit = () => {
          settings = clone(next);
          resolve(settings);
        };
      }),
    _: { error: () => {} },
    HP: 'userConfigHistory',
    gv: 4,
    ze: {
      local: {
        get: async (key) => {
          assert.equal(key, 'userConfigHistory');
          return clone(history);
        },
        set: async (key, value) => {
          assert.equal(key, 'userConfigHistory');
          history = clone(value);
        },
      },
    },
    Fi: async (id) => clone(libraries.get(id) ?? null),
    Qr: async () => 'synthetic-hash',
    Ja: async (term) => {
      saveAttempts++;
      if (term.id === 'custom-two') throw new Error('合成保存失败');
      libraries.set(term.id, clone(term));
    },
  });
  vm.runInContext(Object.values(functions).join('\n'), context, { timeout: 1000 });
  const sentinel = 'SYNTHETIC_QUALIFICATION_ONLY';
  const sensitive = {
    ...previousSettings,
    translationServices: { custom1: { APIKEY: sentinel } },
    deletedAlwaysTranslatedUrls: ['https://fixture.invalid/'],
  };
  const projection = context.Yc(sensitive);
  assert.equal(projection.translationServices.custom1.APIKEY, sentinel);
  assert(!Object.hasOwn(projection, 'deletedAlwaysTranslatedUrls'));
  const patch = context.uae(previousSettings, 'custom1', 'APIKEY', sentinel);
  assert.equal(patch.translationServices.custom1.APIKEY, sentinel);
  report.observations.credential = {
    originalYcRetainsKey: true,
    originalUaeWritesKeyToGeneralSettings: true,
  };
  const tree = context.gBe({ settings: sensitive, setSettings: () => {}, showTermsCheckbox: true });
  const buttons = [];
  function walk(node) {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (node.type === 'a') buttons.push(node);
    walk(node.props?.children);
  }
  walk(tree);
  const button = (label) =>
    buttons.find(
      (node) => Array.isArray(node.props.children) && node.props.children.includes(label),
    );
  await button('export').props.onClick({ preventDefault() {} });
  await Promise.resolve();
  assert.equal(exports.length, 1);
  assert.equal(JSON.parse(exports[0]).translationServices.custom1.APIKEY, sentinel);
  report.observations.credential.originalGBeBlobRetainsKey = true;

  button('import').props.onClick({ preventDefault() {} });
  input.oninput({ target: { files: [{ text: JSON.stringify(imported) }] } });
  assert(notices.includes('successImportConfig'));
  assert.equal(settings.targetLanguage, 'zh-CN');
  assert.equal(libraries.size, 0);
  for (let i = 0; i < 20 && !commit; i++) await Promise.resolve();
  assert.equal(typeof commit, 'function');
  assert.deepEqual(history, [previousSettings]);
  assert(!Object.hasOwn(history[0], 'terms'));
  const termsTimer = timers.filter((timer) => timer.delay === 0);
  assert.equal(termsTimer.length, 1);
  await termsTimer[0].callback();
  assert.equal(saveAttempts, 2);
  assert.equal(libraries.size, 1);
  assert(libraries.has('custom-one') && !libraries.has('custom-two'));
  assert(warnings.includes('termsimportFail'));
  assert(notices.includes('importSuccess'));
  assert.equal(settings.targetLanguage, 'zh-CN');
  commit();
  await Promise.resolve();
  assert.equal(settings.targetLanguage, 'ja');
  assert(!Object.hasOwn(settings, 'terms'));
  report.observations.import = {
    successNoticeBeforeSettingsCommit: true,
    termImportScheduledSeparately: true,
    saveAttempts: 2,
    savedLibrariesAfterFailure: 1,
    settingsEventuallyCommittedDespitePartialTerms: true,
    originalZ4HistoryContainsPreviousSettingsOnly: true,
  };
  const merged = context.Z4(
    [
      { k: 'same', v: 'old-en', tl: 'en' },
      { k: 'same', v: 'old-ja', tl: 'ja' },
    ],
    [{ k: 'same', v: 'new-fr', tl: 'fr' }],
  );
  assert.equal(merged.length, 2);
  assert(merged.every((entry) => entry.tl === 'fr' && entry.v === 'new-fr'));
  report.observations.merge = {
    matchIgnoresTargetLanguage: true,
    oldDistinctLanguageEntriesReplaced: 2,
  };
  history = [];
  for (let index = 0; index < 12; index++)
    await context.Kh({
      ...previousSettings,
      updatedAt: `2026-01-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
    });
  assert.equal(history.length, 10);
  assert.equal(history[0].updatedAt, '2026-01-12T00:00:00.000Z');
  assert.equal(history.at(-1).updatedAt, '2026-01-03T00:00:00.000Z');
  await context.Kh(clone(history[0]));
  assert.equal(history.length, 10);
  await context.Kh({ updatedAt: '2026-02-01T00:00:00.000Z' });
  assert.equal(history[0].updatedAt, '2026-01-12T00:00:00.000Z');
  assert(history.every((item) => !Object.hasOwn(item, 'terms')));
  report.observations.history = {
    submitted: 12,
    retained: 10,
    duplicateTimestampIgnored: true,
    fourOrFewerFieldsIgnored: true,
    settingsOnlyAtOriginalZ4Callsite: true,
  };
  report.status = 'PASS_REPRODUCED_ORIGINAL_DEFECTS_NOT_PRODUCT_ACCEPTANCE';
} catch (error) {
  report.status = 'QUALIFICATION_FAILED';
  report.failure = error instanceof assert.AssertionError ? '断言失败' : '回放执行失败';
  process.exitCode = 1;
} finally {
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(
    JSON.stringify({
      status: report.status,
      output: path.basename(output),
      externalNetworkRequests: 0,
    }),
  );
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import os from 'node:os';
import vm from 'node:vm';
import { setImmediate } from 'node:timers';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';

const directory = process.env.AIBROWSE_INPUT_TRACE_ASSETS;
assert(directory, '必须提供固定原程序目录');
const original = fs.readFileSync(path.join(directory, 'options.js'), 'utf8');
const compile = async (entry) => {
  const output = await build({
    entryPoints: [entry],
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
  return module.exports;
};
const { patchGlossaryFileUi } = await compile('src/main/translation/ui-glossary-file-patch.ts');
const { patchLocalBackupUi } = await compile('src/main/translation/ui-local-backup-patch.ts');
const patched = patchLocalBackupUi(patchGlossaryFileUi(original), original);
const ast = ts.createSourceFile('options.js', patched, 99, true, 1);
const functionCode = {};
function visit(node) {
  if (
    ts.isFunctionDeclaration(node) &&
    ['gBe', 'mBe', 'N_', 'dw', 'pBe', 'fBe'].includes(node.name?.text)
  ) {
    assert(!functionCode[node.name.text]);
    functionCode[node.name.text] = node.getText(ast);
  }
  ts.forEachChild(node, visit);
}
visit(ast);
test('固定原CSV+备份串行适配可编译；原布局/词库搜索分页仍保留', () => {
  assert.doesNotThrow(() => new vm.Script(patched));
  assert.equal(Object.keys(functionCode).length, 6);
  assert.match(functionCode.gBe, /includeTermsCheckbox/);
  assert.doesNotMatch(functionCode.gBe, /FileReader|new Blob|Q4\(|z4\(|t0\(/);
  assert.match(functionCode.N_, /terms\.map/);
  assert.match(functionCode.N_, /pagination\.next/);
  assert.doesNotMatch(functionCode.N_, /dBe\(a,l,d\)/);
  assert.throws(() => patchLocalBackupUi(patched, original), /重复/);
  assert.throws(() => patchLocalBackupUi(patched, original + ' '), /身份/);
});
test('实际原gBe按钮等待host提交才成功；伪点击不发起导入', async () => {
  const calls = [],
    notices = [],
    states = [];
  let resolve;
  const run = (...args) => {
    calls.push(args[0]);
    return new Promise((done) => {
      resolve = done;
    });
  };
  const fn = vm.runInNewContext('(' + functionCode.gBe + ')', {
    K: () => ({ t: (key) => key, setLang: async () => {} }),
    U: (value) => [value, (next) => states.push(next)],
    me: (value) => ({ current: value }),
    $: () => {},
    c: (tag, props) => ({ tag, props }),
    Te: 'fragment',
    ZC: 'import-icon',
    JC: 'export-icon',
    __aibrowseLocalNotice: 'notice',
    __aibrowseLocal: { run },
    Et: async () => ({}),
    Tt: async () => ({}),
    Lt: (value) => notices.push(value),
    St: (value) => notices.push(value),
    confirm: () => true,
  });
  const tree = fn({ settings: {}, setSettings: () => {}, showTermsCheckbox: true });
  const buttons = tree.props.children.at(-1).props.children;
  await buttons[0].props.onClick({ preventDefault() {}, isTrusted: false });
  assert.equal(calls.length, 0);
  const pending = buttons[0].props.onClick({ preventDefault() {}, isTrusted: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), {
    action: 'prepareImport',
    includeTerms: true,
  });
  assert.equal(notices.length, 0);
  resolve('committed');
  await pending;
  assert.deepEqual(notices, ['successImportConfig']);
});
test('实际原dw关闭resolve取消；选择只接受可信点击，原遥测不执行', async () => {
  let modal;
  const fn = vm.runInNewContext('(' + functionCode.dw + ')', {
    re: (value) => value,
    Voe: (values) => values.length,
    zoe: () => '',
    BRe: [],
    Yt: (value) => {
      modal = value;
    },
    c: (tag, props) => ({ tag, props }),
    Vi: 'title',
    H: 'fixture',
    e4: (value) => value,
    Hoe: (value) => value,
    VP: [],
    joe: {},
  });
  const diff = {
    local: [{ key: '设置', type: 'change', value: '原' }],
    remote: [{ key: '设置', type: 'change', value: '导入' }],
  };
  const pending = fn({}, {}, diff);
  modal.onClose();
  assert.equal(await pending, 'cancelled');
  const next = fn({}, {}, diff);
  let closed = 0;
  const node = modal.render({ close: () => closed++ });
  const choice = node.props.children[1].props.children[2].props.children[0];
  choice.props.onClick({ isTrusted: false });
  assert.equal(closed, 0);
  choice.props.onClick({ isTrusted: true });
  assert.equal(await next, 'remoteOverrideLocal');
  assert.equal(closed, 1);
});

test('原N_同窗口导入后通过只读通知重新读取历史，不写任何设置', async () => {
  const effects = [],
    listeners = new Set();
  let loads = 0;
  const render = vm.runInNewContext('(' + functionCode.N_ + ')', {
    K: () => ({ t: (key) => key }),
    U: (value) => [value, () => {}],
    me: (value) => ({ current: value }),
    $: (effect) => effects.push(effect),
    c: (tag, props) => ({ tag, props }),
    qo: 'modal',
    Tse: {},
    Vy: () => '',
    St: () => assert.fail(),
    __aibrowseLocalNotice: 'notice',
    __aibrowseLocal: {
      history: async () => {
        loads++;
        return [];
      },
      call: async () => ({}),
    },
    browser: {
      storage: {
        onChanged: {
          addListener: (fn) => listeners.add(fn),
          removeListener: (fn) => listeners.delete(fn),
        },
      },
    },
  });
  render();
  const cleanup = effects[0]();
  await Promise.resolve();
  assert.equal(loads, 1);
  assert.equal(listeners.size, 1, '原术语历史需要消费本机已提交事件');
  for (const listener of listeners) listener({ fullLocalUserConfig: { newValue: {} } }, 'local');
  await Promise.resolve();
  assert.equal(loads, 2);
  cleanup();
  assert.equal(listeners.size, 0);
});
test('原mBe刷新列表后仍保留同一不变历史ID的已展开安全详情', async () => {
  const states = [[{ historyId: 'history-a', createdAt: 1 }], {}, {}, null],
    effects = [];
  let cursor = 0;
  const render = vm.runInNewContext('(' + functionCode.mBe + ')', {
    K: () => ({ t: (key) => key }),
    U: () => {
      const at = cursor++;
      return [
        states[at],
        (value) => {
          states[at] = typeof value === 'function' ? value(states[at]) : value;
        },
      ];
    },
    me: (value) => ({ current: value }),
    Me: (value) => value,
    $: (effect) => effects.push(effect),
    c: (tag, props) => ({ tag, props }),
    pBe: 'history-list',
    N_: 'terms-history',
    __aibrowseLocalRecent: 'recent',
    __aibrowseLocalNotice: 'notice',
    Vy: () => '',
    St: () => assert.fail(),
    __aibrowseLocal: {
      history: async () => [{ historyId: 'history-a', createdAt: 1 }],
      call: async (request) =>
        request.action === 'current'
          ? { settings: { targetLanguage: 'ja' } }
          : { settings: { targetLanguage: 'zh-CN' } },
    },
  });
  const find = (tree) =>
    tree && typeof tree === 'object'
      ? tree.tag === 'history-list'
        ? tree
        : Object.values(tree)
            .flatMap((value) => (Array.isArray(value) ? value : [value]))
            .map(find)
            .find(Boolean)
      : null;
  const tree = render({ settings: {}, setSettings: () => assert.fail() });
  await find(tree).props.onToggleDetail('history-a');
  assert.equal(states[0][0].preview.targetLanguage, 'zh-CN');
  effects[1]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    states[0][0].preview?.targetLanguage,
    'zh-CN',
    '列表只更新metadata不能把已展开详情变成空对象',
  );
});

test('实际原gBe→兼容facade→冻结计划→真实Store整批提交与恢复前副本', async () => {
  const { TranslationAtomicStateStore } = await compile(
    'src/main/translation/atomic-state-store.ts',
  );
  const { LocalBackupService } = await compile('src/main/translation/local-backup-service.ts');
  const { createLocalBackupUi } = await compile('src/main/translation/ui-local-backup.ts');
  const { createTranslationUiFacade } = await compile('src/main/translation/ui-facade.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-backup-original-'));
  const initial = {
    service: 'google',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: true },
  };
  const atomic = new TranslationAtomicStateStore(path.join(root, 'translation'), initial);
  const key = {};
  const file = path.join(root, 'import.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      translationService: 'bing',
      targetLanguage: 'ja',
      terms: {
        version: 1,
        data: [
          {
            id: 'custom-a',
            author: 'self',
            name: '合成一',
            glossaries: [{ k: 'one', v: '一', tl: 'zh-CN' }],
          },
          {
            id: 'custom-b',
            author: 'self',
            name: '合成二',
            glossaries: [{ k: 'two', v: '二', tl: 'zh-CN' }],
          },
        ],
      },
    }),
  );
  const service = new LocalBackupService({
    atomic,
    initialSettings: initial,
    chooseImport: async (owner) => {
      assert.equal(owner, key);
      return file;
    },
    chooseExport: async () => null,
  });
  try {
    const notices = [];
    let setterWrites = 0;
    const facade = createTranslationUiFacade({
      kind: 'options',
      read: async () => ({
        settings: atomic.readSettings(),
        target: { id: 1, url: 'https://fixture.test', title: '合成' },
      }),
      save: async () => assert.fail(),
      command: async () => assert.fail(),
      hasGesture: () => true,
      report: () => assert.fail(),
      localBackup: (request) =>
        service.handle(JSON.parse(JSON.stringify(request)), { key, isCurrent: () => true }),
    });
    const helper = createLocalBackupUi(
      (message) => facade.browser.runtime.sendMessage(message),
      async (diff) => {
        assert.equal(diff.remote[1].value.length, 2);
        return 'remoteOverrideLocal';
      },
    );
    const fn = vm.runInNewContext('(' + functionCode.gBe + ')', {
      K: () => ({ t: (key) => key, setLang: async () => {} }),
      U: (value) => [value, () => {}],
      me: (value) => ({ current: value }),
      $: () => {},
      c: (tag, props) => ({ tag, props }),
      Te: 'fragment',
      ZC: 'import-icon',
      JC: 'export-icon',
      __aibrowseLocalNotice: 'notice',
      __aibrowseLocal: helper,
      Et: async () => initial,
      Tt: async () => ({}),
      Lt: (value) => notices.push(value),
      St: (value) => assert.fail(value),
      confirm: () => true,
    });
    const tree = fn({
      settings: initial,
      setSettings: () => {
        setterWrites++;
      },
      showTermsCheckbox: true,
    });
    await tree.props.children
      .at(-1)
      .props.children[0].props.onClick({ preventDefault() {}, isTrusted: true });
    const pair = atomic.readPair();
    assert.equal(pair.generation, 2);
    assert.equal(pair.settings.values.targetLanguage, 'ja');
    assert.equal(pair.settings.values.service, 'bing');
    assert.equal(pair.glossary.terms.length, 2);
    assert.equal(atomic.listHistory('settings').total, 1);
    assert.deepEqual(notices, ['successImportConfig']);
    assert.equal(setterWrites, 0, '原setSettings属于持久化写路径，已提交备份后不得再次调用');
  } finally {
    service.dispose();
    const resolved = fs.realpathSync(root);
    assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
    assert(path.basename(resolved).startsWith('aibrowse-backup-original-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

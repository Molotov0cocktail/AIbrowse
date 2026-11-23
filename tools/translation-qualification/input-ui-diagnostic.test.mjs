import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import os from 'node:os';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const {
  ORIGINAL_SHA,
  locateInput,
  expressions,
  safeValues,
  attachInputTrace,
  waitForCondition,
  readAtomicSettings,
  inputClickReadiness,
  waitForInputClickBarrier,
  sendControlClick,
  installFocusedEditableObservation,
  installControlObservation,
} = require('./input-ui-diagnostic.cjs');
const hash = (source) => createHash('sha256').update(source).digest('hex');
function harnessFunction(name, bindings) {
  const ts = require('typescript'),
    code = fs.readFileSync('tools/translation-qualification/input-ui-harness.cjs', 'utf8'),
    ast = ts.createSourceFile('harness.js', code, 99, true, 1),
    fn = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert(fn, name);
  return vm.runInNewContext('(' + fn.getText(ast) + ')', bindings);
}
test('实际fill对已聚焦且loading挡鼠标的精确输入框直接真实键盘编辑，不重点击', async () => {
  let content = 'Hold old synthetic sentence.',
    clicks = 0;
  const sends = [],
    report = {};
  const wc = {
    debugger: { isAttached: () => false },
    isFocused: () => true,
    executeJavaScript: async (script) => {
      if (script === 'document.readyState') return 'complete';
      if (script.includes('installFocusedEditableObservation')) return;
      if (script.includes('.read()'))
        return { eligible: true, registeredSame: true, hitKind: 'input-loading', value: content };
      if (script.includes('delete globalThis')) return true;
      if (script.includes('selectionStart'))
        return {
          start: content.length,
          end: content.length,
          length: content.length,
          selectedChars: 0,
        };
      throw Error('unexpected read');
    },
    sendInputEvent: (event) => sends.push(event),
    insertText: async (text) => {
      content = text;
    },
  };
  const fill = harnessFunction('fill', {
    require,
    report,
    randomUUID: () => 'focused-fixture',
    persist() {},
    click: async () => {
      clicks++;
      throw Error('原loading层遮挡鼠标');
    },
    value: async () => content,
    until: (label, read) => waitForCondition(label, read, 100, 1),
  });
  try {
    await fill(wc, '#value', 'New synthetic sentence.');
    assert.equal(clicks, 0);
    assert.equal(content, 'New synthetic sentence.');
    assert.deepEqual(
      sends.map((event) => event.keyCode),
      ['A', 'A', 'End', 'End'],
    );
    assert.equal(report.focusReuse[0].reused, true);
    assert.equal(report.focusReuse[0].before.hitKind, 'input-loading');
  } finally {
    process.stdout.write(
      JSON.stringify({ focusedEditClicks: clicks, nativeKeys: sends.length }) + '\n',
    );
  }
});
function editableObservationFixture() {
  class Input {
    type = 'text';
    disabled = false;
    readOnly = false;
    isConnected = true;
    value = 'Hold old synthetic sentence.';
    selectionStart = 28;
    selectionEnd = 28;
    parentElement = {};
    inert = false;
    tagName = 'INPUT';
    textContent = '';
    getBoundingClientRect() {
      return { x: 58, y: 164, width: 528, height: 43 };
    }
    closest() {
      return this.inert ? {} : null;
    }
    contains(node) {
      return node === this;
    }
    matches() {
      return false;
    }
    scrollIntoView() {}
  }
  class Textarea extends Input {}
  const element = new Input(),
    style = { display: 'block', visibility: 'visible', pointerEvents: 'auto', opacity: '1' },
    loading = {
      className: 'fixture-input',
      classList: { length: 1 },
      parentElement: element.parentElement,
      firstElementChild: { className: 'fixture-input-loading' },
      children: [{}],
      closest() {
        return this;
      },
      tagName: 'DIV',
    };
  let current = element,
    hit = loading,
    focus = true;
  const document = {
    querySelector: () => current,
    querySelectorAll: () => [current],
    activeElement: element,
    hasFocus: () => focus,
    elementFromPoint: () => hit,
  };
  const bindings = {
    document,
    HTMLInputElement: Input,
    HTMLTextAreaElement: Textarea,
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle: () => style,
    window: { addEventListener() {}, removeEventListener() {} },
  };
  return {
    element,
    loading,
    style,
    document,
    bindings,
    replace() {
      current = new Input();
      document.activeElement = current;
    },
    setHit(value) {
      hit = value;
    },
    setFocus(value) {
      focus = value;
    },
    install(selector = '#value') {
      return vm.runInNewContext(
        '(' + installFocusedEditableObservation.toString() + ')',
        bindings,
      )(selector);
    },
  };
}
test('复用焦点必须精确身份、可见可编辑且真实焦点保持；模态和其它遮挡不能绕过', () => {
  const f = editableObservationFixture(),
    probe = f.install();
  assert.equal(probe.read().eligible, true);
  assert.equal(probe.read().hitKind, 'input-loading');
  assert.equal(probe.read().value, f.element.value);
  f.setHit(f.element);
  assert.equal(probe.read().eligible, true);
  for (const mutate of [
    (v) => v.replace(),
    (v) => {
      v.element.disabled = true;
    },
    (v) => {
      v.element.readOnly = true;
    },
    (v) => {
      v.element.type = 'password';
    },
    (v) => {
      v.element.isConnected = false;
    },
    (v) => {
      v.element.inert = true;
    },
    (v) => {
      v.style.visibility = 'hidden';
    },
    (v) => {
      v.style.opacity = '0';
    },
    (v) => {
      v.style.display = 'none';
    },
    (v) => {
      v.document.activeElement = {};
    },
    (v) => v.setFocus(false),
    (v) => v.setHit({ closest: () => null }),
    (v) => {
      v.loading.parentElement = {};
    },
    (v) => {
      v.loading.children.push({});
    },
  ]) {
    const negative = editableObservationFixture(),
      observation = negative.install();
    mutate(negative);
    assert.equal(observation.read().eligible, false);
  }
  assert.equal(f.install('#password').read().eligible, false);
  assert.equal(f.install('#password').read().value, null);
});
test('click定位失败保留实际hit与loading布尔，不用空point丢掉遮挡证据', () => {
  const f = editableObservationFixture();
  const observer = vm.runInNewContext('(' + installControlObservation.toString() + ')', f.bindings)(
    'token',
    '#value',
    null,
    '',
  );
  const blocked = observer.locate();
  assert.equal(blocked.point, null);
  assert.equal(blocked.state.hitLoading, true);
  assert.equal(blocked.state.hitTag, 'DIV');
  assert.equal(blocked.state.same, true);
  f.setHit(f.element);
  assert.deepEqual(JSON.parse(JSON.stringify(observer.locate().point)), { x: 322, y: 186 });
  assert.equal(observer.dispose().removed, 11);
});
test('复用焦点在屏障后失去资格时仍回到真实click，不直接键盘编辑', async () => {
  let reads = 0,
    clicks = 0,
    keys = 0;
  const wc = {
    debugger: { isAttached: () => false },
    isFocused: () => true,
    executeJavaScript: async (script) => {
      if (script.includes('.read()')) return { eligible: ++reads === 1 };
      if (script === 'document.readyState') return 'complete';
    },
    sendInputEvent() {
      keys++;
    },
  };
  const fill = harnessFunction('fill', {
    require,
    report: {},
    randomUUID: () => 'negative',
    persist() {},
    click: async () => {
      clicks++;
      throw Error('真实点击保持失败');
    },
  });
  await assert.rejects(fill(wc, '#value', 'synthetic'), /真实点击保持失败/);
  assert.equal(clicks, 1);
  assert.equal(keys, 0);
});
test(
  '固定原nKe覆盖父容器；实际Bme和transport对已撤销操作抑制错误模态，活动请求错误仍可见',
  { skip: !process.env.AIBROWSE_INPUT_TRACE_ASSETS },
  async (context) => {
    const source = fs.readFileSync(
      path.join(process.env.AIBROWSE_INPUT_TRACE_ASSETS, 'content_main.js'),
      'utf8',
    );
    assert.equal(hash(source), ORIGINAL_SHA);
    const output = await build({
      stdin: {
        contents: `export {patchClientInput} from './src/main/translation/client-input-patch';
      export {createClientInputTransport} from './src/main/translation/client-input-transport';
      export {createFixedClientProtocol} from './src/main/translation/client-protocol';
      export {createTranslationInputProtocol} from './src/shared/types/translation-input';
      export {parseTranslationTermReferences} from './src/shared/translation-glossary';`,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', output.outputFiles[0].text)(
      require,
      module,
      module.exports,
    );
    const api = module.exports,
      ts = require('typescript'),
      candidate = api.patchClientInput(source),
      ast = ts.createSourceFile('pinned.js', candidate, 99, true, 1),
      functions = {},
      variables = {};
    function walk(node) {
      if (ts.isFunctionDeclaration(node) && ['Bme', 'nKe'].includes(node.name?.text))
        functions[node.name.text] = node.getText(ast);
      if (ts.isVariableDeclaration(node) && node.name?.text === 'hme')
        variables.hme = node.initializer.getText(ast);
      ts.forEachChild(node, walk);
    }
    walk(ast);
    const css = vm.runInNewContext(variables.hme, { V: 'fixture', Ue: 'fixture' });
    const rule = css.slice(css.indexOf('{') + 1, css.indexOf('}'));
    for (const property of [
      'position: absolute',
      'top: 0',
      'right: 0',
      'left: 0',
      'bottom: 0',
      'z-index: 2147483647',
    ])
      assert(rule.includes(property));
    assert(!rule.includes('pointer-events'));
    const parent = {
      parentElement: null,
      style: {},
      appended: [],
      appendChild(node) {
        this.appended.push(node);
      },
    };
    const original = {
      V: 'fixture',
      Ri: null,
      Qp: null,
      tKe() {},
      getComputedStyle: () => ({ position: 'static' }),
    };
    vm.runInNewContext(functions.nKe, original);
    original.nKe({ parentElement: parent, ownerDocument: { createElement: () => ({}) } });
    assert.equal(parent.appended[0], original.Qp);
    assert.equal(original.Qp.className, 'fixture-input');
    assert.equal(original.Qp.innerHTML, '<div class="fixture-input-loading"/>');
    assert.equal(parent.style.position, 'relative');
    const observed = [];
    for (const cancel of [true, false]) {
      let active = true,
        resolveReply,
        entered;
      const pending = new Promise((resolve) => {
        resolveReply = resolve;
      });
      const fetching = new Promise((resolve) => {
        entered = resolve;
      });
      const transport = api.createClientInputTransport({
        host: {
          beginInput: async () => ({
            operationId: 'input_1',
            generation: 1,
            service: 'aibrowse-model',
            targetLanguages: ['pt'],
          }),
          cancelInput: async () => true,
          translate: () => {
            entered();
            return pending;
          },
        },
        protocol: api.createFixedClientProtocol(api.parseTranslationTermReferences),
        inputProtocol: api.createTranslationInputProtocol(),
        isActive: () => true,
        acquire: () => ({ requestId: 'client_1', release() {} }),
      });
      await transport.begin({
        operationId: 'input_1',
        purpose: 'input',
        requestedTargetLanguage: 'pt',
      });
      const modals = [],
        counts = { loading: 0, cleanup: 0 };
      class PortError extends Error {
        uiConfig() {
          return { action: 'none', message: this.message };
        }
      }
      const fixture = {
        qo: 0,
        co: true,
        ui: () => false,
        Kt: async () => ({ config: {}, inputTranslationService: 'aibrowse-model' }),
        Lt: () => 'https://fixture.invalid/',
        __aibrowseInput: {
          prepare: async () => {},
          check: () => active,
          fallback: () => 'pt',
          owned: (_e, value) => value,
        },
        __aibrowseInputDetect: async () => 'en',
        Rn() {},
        Av: 0,
        $s() {},
        ye: PortError,
        nKe() {
          counts.loading++;
        },
        Yp() {
          counts.cleanup++;
        },
        Ze: (type, value) => modals.push({ type, value }),
        yl: async () => {
          try {
            return await transport.fetch({
              operationId: 'input_1',
              generation: 1,
              request: {
                url: 'https://aibrowse-translation.invalid/text',
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  source_lang: 'en',
                  target_lang: 'pt',
                  text_list: ['synthetic'],
                }),
              },
            });
          } catch (error) {
            throw new PortError(error.message);
          }
        },
      };
      vm.runInNewContext(functions.Bme, fixture);
      const outcome = fixture.Bme({
        translateContent: 'synthetic',
        targetLang: 'pt',
        activeEle: {},
      });
      await fetching;
      if (cancel) {
        active = false;
        await transport.cancel({ operationId: 'input_1', generation: 1 });
      }
      resolveReply({ ok: false, code: cancel ? 'cancelled' : 'timeout' });
      assert.equal(await outcome, undefined);
      assert.equal(modals.length, cancel ? 0 : 1);
      assert.deepEqual(counts, { loading: 1, cleanup: 1 });
      if (!cancel) assert.equal(modals[0].value.message, '输入翻译授权或请求已失效');
      observed.push({
        guardCurrent: active,
        modals: modals.length,
        loadingCleanup: counts.cleanup,
      });
      transport.dispose();
    }
    context.diagnostic(
      JSON.stringify({
        originalSha256: hash(source),
        nKeSha256: hash(functions.nKe),
        hmeSha256: hash(css),
        BmeSha256: hash(functions.Bme),
        observed,
        boundary:
          'actual nKe/Bme/transport; DOM geometry and guard current predicate are explicit ports; no native or network',
      }),
    );
  },
);
test('设置观测读取active manifest选择的当前块，旧client只保留为迁移原件且不写文件', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-settings-read-'));
  try {
    const uuid = '12345678-1234-4234-8234-123456789abc',
      directory = path.join(root, 'atomic-state-v1'),
      blocks = path.join(directory, 'blocks');
    fs.mkdirSync(blocks, { recursive: true });
    const old = JSON.stringify({ version: 2, revision: 1, values: {} });
    fs.writeFileSync(path.join(root, 'client.json'), old);
    const state = { version: 2, revision: 3, values: { confirmSupportMouse: true } };
    const bytes = JSON.stringify({ version: 1, kind: 'settings', genesis: false, state }),
      digest = hash(bytes),
      name = 'settings-' + uuid + '-' + digest + '.json';
    fs.writeFileSync(path.join(blocks, name), bytes);
    const marker = { version: 1, phase: 'active', storeId: uuid };
    const manifest = {
      version: 1,
      storeId: uuid,
      generation: 3,
      settings: { name, sha256: digest },
      glossary: { name: 'glossary-' + uuid + '-' + digest + '.json', sha256: digest },
      operation: { id: '2:' + uuid, intent: digest },
    };
    const write = (markerValue = marker, manifestValue = manifest, blockValue = bytes) => {
      fs.writeFileSync(path.join(root, 'atomic-state-v1.marker.json'), JSON.stringify(markerValue));
      fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifestValue));
      fs.writeFileSync(path.join(blocks, name), blockValue);
    };
    write();
    const result = readAtomicSettings(root);
    assert.equal(result.settings.revision, 3);
    assert.equal(result.settings.values.confirmSupportMouse, true);
    assert.equal(result.origin, 'atomic-state-v1');
    assert.equal(fs.readFileSync(path.join(root, 'client.json'), 'utf8'), old);
    assert.equal(JSON.parse(old).revision, 1, '旧观测路径会卡在迁移前revision');
    for (const [mark, index, block] of [
      [{ ...marker, phase: 'prepared' }, manifest, bytes],
      [{ ...marker, storeId: 'wrong' }, manifest, bytes],
      [marker, { ...manifest, storeId: 'wrong' }, bytes],
      [marker, { ...manifest, settings: { name: '../client.json', sha256: digest } }, bytes],
      [marker, { ...manifest, settings: { name, sha256: 'a'.repeat(64) } }, bytes],
      [marker, { ...manifest, generation: 4 }, bytes],
      [marker, manifest, bytes + ' '],
      [marker, manifest, Buffer.from([255])],
    ]) {
      write(mark, index, block);
      assert.throws(() => readAtomicSettings(root));
    }
    fs.unlinkSync(path.join(root, 'atomic-state-v1.marker.json'));
    const names = fs.readdirSync(root);
    assert.throws(() => readAtomicSettings(root));
    assert.deepEqual(fs.readdirSync(root), names, '只读观测不能首建/迁移或fallback旧client');
    assert.equal(fs.readFileSync(path.join(root, 'client.json'), 'utf8'), old);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('hover-settings-read-'));
    fs.rmSync(root, { recursive: true });
  }
});

test('v2设置观测接受64回执和历史固定引用，但只读取当前settings块且不写入', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-settings-v2-'));
  try {
    const uuid = '12345678-1234-4234-8234-123456789abc',
      store = path.join(root, 'atomic-state-v1'),
      blocks = path.join(store, 'blocks');
    fs.mkdirSync(blocks, { recursive: true });
    const state = { version: 2, revision: 3, values: { confirmSupportMouse: true } },
      bytes = JSON.stringify({ version: 1, kind: 'settings', genesis: false, state }),
      digest = hash(bytes),
      ref = (kind) => ({ name: kind + '-' + uuid + '-' + digest + '.json', sha256: digest }),
      kinds = [
        'backup-import',
        'settings-reset',
        'settings-restore',
        'glossary-restore',
        'history-delete',
      ];
    const manifest = {
      version: 2,
      storeId: uuid,
      generation: 65,
      settings: ref('settings'),
      glossary: ref('glossary'),
      operation: { id: '64:' + uuid, intent: digest },
      settingsHistory: ref('settingsHistory'),
      termHistory: ref('termHistory'),
      receipts: Array.from({ length: 64 }, (_, index) => ({
        id: 64 - index + ':' + uuid,
        intent: digest,
        generation: 65 - index,
        kind: kinds[index % kinds.length],
      })),
    };
    const markerFile = path.join(root, 'atomic-state-v1.marker.json'),
      manifestFile = path.join(store, 'manifest.json'),
      blockFile = path.join(blocks, manifest.settings.name);
    fs.writeFileSync(markerFile, JSON.stringify({ version: 1, phase: 'active', storeId: uuid }));
    fs.writeFileSync(blockFile, bytes);
    const write = (value, extra = '') =>
      fs.writeFileSync(manifestFile, JSON.stringify(value) + extra);
    write(manifest);
    assert(fs.statSync(manifestFile).size > 4096);
    const files = [markerFile, manifestFile, blockFile],
      identities = files.map((file) => ({
        file,
        hash: hash(fs.readFileSync(file)),
        stat: fs.statSync(file).mtimeMs,
      }));
    const result = readAtomicSettings(root);
    assert.equal(result.manifestVersion, 2);
    assert.equal(result.generation, 65);
    assert.deepEqual(result.settings, state);
    assert.deepEqual(
      fs.readdirSync(blocks),
      [manifest.settings.name],
      '没有读取或首建glossary/历史正文块',
    );
    assert.deepEqual(
      files.map((file) => ({
        file,
        hash: hash(fs.readFileSync(file)),
        stat: fs.statSync(file).mtimeMs,
      })),
      identities,
    );
    write(manifest, ' '.repeat(65536 - Buffer.byteLength(JSON.stringify(manifest))));
    assert.equal(readAtomicSettings(root).generation, 65);
    write(manifest, ' '.repeat(65537 - Buffer.byteLength(JSON.stringify(manifest))));
    assert.throws(() => readAtomicSettings(root), /文件身份/);
    for (const change of [
      (m) => {
        m.version = 3;
      },
      (m) => {
        delete m.settingsHistory;
      },
      (m) => {
        m.extra = true;
      },
      (m) => {
        m.settingsHistory = m.glossary;
      },
      (m) => {
        m.termHistory = { ...m.termHistory, name: '../escape.json' };
      },
      (m) => {
        m.settingsHistory.name = m.settingsHistory.name.replace('4234', '5234');
      },
      (m) => {
        m.termHistory.sha256 = 'a'.repeat(64);
      },
      (m) => {
        m.settingsHistory.name += '\n';
      },
      (m) => {
        m.settingsHistory.extra = true;
      },
      (m) => {
        m.receipts = {};
      },
      (m) => {
        m.receipts.push(m.receipts[0]);
      },
      (m) => {
        m.receipts[0] = null;
      },
      (m) => {
        m.receipts[0].extra = true;
      },
      (m) => {
        delete m.receipts[0].intent;
      },
      (m) => {
        m.receipts[0].kind = 'ordinary';
      },
      (m) => {
        m.receipts[0].kind = 'unknown';
      },
      (m) => {
        m.receipts[0].id = '063:' + uuid;
      },
      (m) => {
        m.receipts[0].id += '\n';
      },
      (m) => {
        m.receipts[0].id = '64:' + uuid.replace('4234', '5234');
      },
      (m) => {
        m.receipts[0].generation = 1;
      },
      (m) => {
        m.receipts[0].generation = 65.5;
      },
      (m) => {
        m.receipts[0].generation = Number.MAX_SAFE_INTEGER + 1;
      },
      (m) => {
        m.receipts[0] = { ...m.receipts[0], generation: 66, id: '65:' + uuid };
      },
      (m) => {
        m.receipts[0].generation = 64;
      },
      (m) => {
        m.receipts[0].intent = 'not-a-sha';
      },
      (m) => {
        m.receipts[1].intent += '\n';
      },
      (m) => {
        m.receipts[0].intent = 'a'.repeat(64);
      },
      (m) => {
        m.receipts[1] = { ...m.receipts[0] };
      },
      (m) => {
        [m.receipts[0], m.receipts[1]] = [m.receipts[1], m.receipts[0]];
      },
    ]) {
      const bad = globalThis.structuredClone(manifest);
      change(bad);
      write(bad);
      assert.throws(() => readAtomicSettings(root));
    }
    write({ ...manifest, generation: 1, operation: null, receipts: [] });
    assert.equal(readAtomicSettings(root).generation, 1);
    assert.deepEqual(fs.readdirSync(blocks), [manifest.settings.name]);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('hover-settings-v2-'));
    fs.rmSync(root, { recursive: true });
  }
});
test('等待器对永不返回的读操作也在本场期限拒绝，不由全局进程超时兜底', async () => {
  await assert.rejects(
    waitForCondition('未绘制页面', () => new Promise(() => {}), 15),
    /未绘制页面超时/,
  );
});
test('等待器只在当前条件为真时返回，保留读错误且终止后不重读', async () => {
  let reads = 0;
  assert.equal(
    await waitForCondition('条件', () => (++reads === 2 ? 'ready' : null), 200, 1),
    'ready',
  );
  assert.equal(reads, 2);
  const expected = Error('受控读失败');
  await assert.rejects(
    waitForCondition(
      '错误',
      () => {
        throw expected;
      },
      200,
    ),
    (error) => error === expected,
  );
});
const source = `
function fKe(e){return dme({configEnabled:e.rule.inputConfig?.enableTargetLanguageBar!==false,isMobileDevice:Je().any,isTouchDevice:Ai(e.localConfig)})}
async function L2(e){let A=true,r=e.ctx,o=e.activeEle,w;const R=async()=>true;let U={text:''};if(!await R(U.text,{prepareInitial:true})){mu();return}return A?HO(e):mu()}
function HO(e,t={}){let n=t.keepUndo?Cg:null;VYe(e)}
function VYe(e){zO();jO()}
function mu(){jO();zO()}
function createClientInputGuard(options){
function revoke(ticket){if(ticket.cancelled)return;ticket.cancelled=true}
const valueGuard=Object.freeze({remember(owner){const ticket=checked(owner);if(!receipt)receipt={ticket}},bindBar(owner,host,controls){const value=receipts.get(owner);if(!value)return;value.host=host},canExpand(event,owner){const value=receipts.get(owner);return !!value}});
return Object.freeze({...valueGuard,remember(owner){routeOwner(owner).remember(owner)},bindBar(owner,host,controls){routeOwner(owner).bindBar(owner,host,controls)},canExpand(event,owner){return routeOwner(owner).canExpand(event,owner)}})
}`;

test('AST定位在前缀变化下仍唯一；只暂停固定原函数与guard范围', () => {
  for (const text of [source, '// prefix\n' + source]) {
    const points = locateInput(text);
    assert.deepEqual(Object.keys(points), [
      'gate',
      'after-write',
      'write-failed',
      'HO',
      'VYe',
      'remember',
      'bindBar',
      'revoke',
      'mu',
      'canExpand',
    ]);
    assert.match(text.slice(points.gate.start, points.gate.end), /^return dme/);
    assert.match(text.slice(points['after-write'].start, points['after-write'].end), /^return A\?/);
    assert.equal(text.slice(points['write-failed'].start, points['write-failed'].end), 'mu()');
    assert.match(text.slice(points.remember.start, points.remember.end), /^if\(!receipt\)/);
  }
});
test('valueGuard诊断只绑定直接冻结对象方法，不任取包装器或嵌套同名成员', () => {
  const text = source.replace(
    'const valueGuard=',
    'function unrelated(){const valueGuard={remember(){return 1}};return valueGuard}\nconst valueGuard=',
  );
  const points = locateInput(text);
  assert.match(text.slice(points.remember.start, points.remember.end), /^if\(!receipt\)/);
  for (const bad of [
    source.replace('const valueGuard=Object.freeze', 'const differentGuard=Object.freeze'),
    source.replace('...valueGuard', '...otherGuard'),
    source.replace(
      'if(!receipt)receipt={ticket}}',
      'if(!receipt)receipt={ticket}},remember(){return 1}',
    ),
    source.replace('const valueGuard=Object.freeze', 'const valueGuard=otherFreeze'),
  ])
    assert.throws(() => locateInput(bad));
});
test('缺失/重复原接点、guard和语法损坏均拒绝装配', () => {
  for (const text of [
    source.replace('function fKe', 'function other'),
    source + '\nfunction fKe(){}',
    source.replace('function createClientInputGuard', 'function otherGuard'),
    source + '{',
  ])
    assert.throws(() => locateInput(text));
});
test('观测器只返回布尔/小计数，不保存原值、异常描述或任意字符串', () => {
  const ticket = {
    cancelled: false,
    editing: false,
    element: {
      isConnected: true,
      value: 'SECRET',
      selectionStart: 2,
      selectionEnd: 8,
      selectionDirection: 'forward',
    },
    state: { value: 'SECRET', start: 2, end: 8, direction: 'forward' },
  };
  const doc = { activeElement: ticket.element };
  ticket.element.ownerDocument = doc;
  const value = vm.runInNewContext(expressions('revoke').base, {
    ticket,
    receipt: { ticket, armed: true, stale: false },
    disposed: false,
    doc,
  });
  const clean = safeValues(value);
  assert.equal(clean.valueSame, true);
  assert.equal(clean.documentFocusSame, true);
  assert.equal(clean.hasReceipt, true);
  assert.equal(clean.currentReceiptForTicket, true);
  assert.equal(clean.receiptArmed, true);
  assert.equal(clean.currentReceiptStale, false);
  const stale = vm.runInNewContext(expressions('revoke').base, {
    ticket,
    receipt: { ticket, armed: false, stale: true },
    disposed: false,
    doc,
  });
  assert.equal(stale.receiptStale, false, '初始ticket没有receipt，旧字段不能证明全局收据有效');
  assert.equal(stale.currentReceiptStale, true);
  assert(!JSON.stringify(clean).includes('SECRET'));
  assert.deepEqual(
    safeValues({ text: 'SECRET', large: 10000, nested: { text: 'SECRET' }, ok: true, count: 2 }),
    { ok: true, count: 2 },
  );
  assert(!expressions('gate').base.includes('Ai('));
  assert(expressions('gate').predicates.includes('Ai('));
});

function fixture(change = {}) {
  const debug = new EventEmitter(),
    calls = [],
    breakpoints = new Map();
  let id = 0;
  const report = {
    inputTraceOriginalSha256: ORIGINAL_SHA,
    nativeScripts: [{ phase: 'install', world: 2417, sourceSha256: hash(source) }],
  };
  debug.sendCommand = async (method, args) => {
    calls.push({ method, args });
    if (method === 'Debugger.enable')
      void Promise.resolve().then(() => {
        debug.emit('message', {}, 'Debugger.scriptParsed', {
          scriptId: 'wrong-world',
          executionContextAuxData: { isDefault: true },
        });
        debug.emit('message', {}, 'Debugger.scriptParsed', {
          scriptId: 'wrong-hash',
          executionContextAuxData: { isDefault: false },
        });
        debug.emit('message', {}, 'Debugger.scriptParsed', {
          scriptId: '10',
          executionContextId: 2417,
          executionContextAuxData: { isDefault: false },
        });
      });
    if (method === 'Debugger.getScriptSource')
      return { scriptSource: args.scriptId === 'wrong-hash' ? 'not the installed script' : source };
    if (method === 'Debugger.getPossibleBreakpoints') return { locations: [args.start] };
    if (method === 'Debugger.setBreakpoint') {
      if (change.installError && id === 2) throw Error('SECRET install');
      const breakpointId = 'b' + ++id;
      breakpoints.set(breakpointId, args.location);
      return { breakpointId, actualLocation: args.location };
    }
    if (method === 'Debugger.evaluateOnCallFrame') {
      assert.equal(args.throwOnSideEffect, true);
      assert.equal(args.silent, true);
      assert.equal(args.returnByValue, true);
      if (change.evaluateError) throw Error('SECRET evaluate');
      if (args.expression.includes('Ai('))
        return { exceptionDetails: { text: 'SECRET blocked side effect' } };
      return {
        result: {
          value: {
            configEnabled: true,
            dual: false,
            confirmMouseSet: false,
            SECRET: 'secret text',
          },
        },
      };
    }
    if (method === 'Debugger.removeBreakpoint') {
      if (change.removeError) throw Error('SECRET remove');
      breakpoints.delete(args.breakpointId);
    }
    if (method === 'Debugger.disable') breakpoints.clear();
    return {};
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const pause = async (kind) => {
    const point = report.inputTrace.points.find((item) => item.kind === kind);
    const pair = [...breakpoints].find(
      ([, location]) =>
        location.lineNumber === point.actual.lineNumber &&
        location.columnNumber === point.actual.columnNumber,
    );
    assert(pair, 'fixture breakpoint missing');
    debug.emit('message', {}, 'Debugger.paused', {
      hitBreakpoints: [pair[0]],
      callFrames: [
        { callFrameId: 'frame', functionName: kind, location: { scriptId: '10' } },
        {
          callFrameId: 'caller',
          functionName: 'SECRET website body',
          location: { scriptId: 'foreign' },
        },
      ],
    });
    await flush();
  };
  return { debug, calls, report, breakpoints, flush, pause };
}
test('只绑定实际install摘要及world，sideeffect读取拒绝仍保留基础值并resume', async () => {
  const f = fixture(),
    dispose = await attachInputTrace({ debugger: f.debug }, f.report, () => {});
  await f.pause('gate');
  await dispose();
  await dispose();
  assert.equal(f.report.inputTrace.sourceSha256, hash(source));
  assert.equal(f.report.inputTrace.pauses[0].base.values.configEnabled, true);
  assert.equal(f.report.inputTrace.pauses[0].predicates.exception, true);
  assert.equal(f.report.inputTrace.resumed, 1);
  assert(!JSON.stringify(f.report).includes('SECRET'));
  assert.equal(f.debug.listenerCount('message'), 0);
  assert.equal(f.breakpoints.size, 0);
  assert(
    !f.calls.some(
      (call) => call.method === 'Debugger.getScriptSource' && call.args.scriptId === 'wrong-world',
    ),
  );
  assert(
    f.calls.every((call) =>
      [
        'Debugger.enable',
        'Debugger.getScriptSource',
        'Debugger.getPossibleBreakpoints',
        'Debugger.setBreakpoint',
        'Debugger.evaluateOnCallFrame',
        'Debugger.removeBreakpoint',
        'Debugger.resume',
      ].includes(call.method),
    ),
  );
});
test('最多14次暂停并移除所有断点，未知暂停交原owner处理', async () => {
  const f = fixture(),
    dispose = await attachInputTrace({ debugger: f.debug }, f.report, () => {});
  f.debug.emit('message', {}, 'Debugger.paused', { hitBreakpoints: ['foreign'], callFrames: [] });
  await f.flush();
  assert.equal(f.report.inputTrace.resumed, 0);
  for (const kind of [
    'mu',
    'gate',
    'revoke',
    'remember',
    'bindBar',
    'HO',
    'VYe',
    'after-write',
    'revoke',
    'mu',
    'write-failed',
    'canExpand',
    'canExpand',
    'mu',
  ])
    await f.pause(kind);
  assert.equal(f.report.inputTrace.pauses.length, 14);
  assert.equal(f.report.inputTrace.resumed, 14);
  await dispose();
  assert.equal(f.breakpoints.size, 0);
});
test('evaluate和移除断点失败也finally恢复，不持久化错误正文', async () => {
  const f = fixture({ evaluateError: true, removeError: true }),
    dispose = await attachInputTrace({ debugger: f.debug }, f.report, () => {});
  await f.pause('gate');
  await dispose();
  assert.equal(f.report.inputTrace.resumed, 1);
  assert.equal(f.report.inputTrace.pauses[0].base.commandFailed, true);
  assert(f.report.inputTrace.errors.some((value) => value.stage === 'removeBreakpoint'));
  assert.equal(f.report.inputTrace.domainDisabledAfterRemoveFailure, true);
  assert.equal(f.breakpoints.size, 0);
  assert(!JSON.stringify(f.report).includes('SECRET'));
  assert.equal(f.debug.listenerCount('message'), 0);
});
test('装配中途失败清理已注册断点，不留监听器', async () => {
  const f = fixture({ installError: true });
  await assert.rejects(() => attachInputTrace({ debugger: f.debug }, f.report, () => {}));
  assert.equal(f.breakpoints.size, 0);
  assert.equal(f.debug.listenerCount('message'), 0);
});
test('未核验原资产或未绑定install世界时不启用Debugger', async () => {
  const f = fixture();
  for (const bad of [
    { ...f.report, inputTraceOriginalSha256: '0'.repeat(64) },
    { ...f.report, nativeScripts: [{ phase: 'install', world: 0, sourceSha256: hash(source) }] },
  ])
    await assert.rejects(() => attachInputTrace({ debugger: f.debug }, bad, () => {}));
  assert.equal(f.calls.length, 0);
});

test('实际click必须等down触发的真实resumed后再发up，resume命令完成不足以投递', async () => {
  const ts = require('typescript'),
    code = fs.readFileSync('tools/translation-qualification/input-ui-harness.cjs', 'utf8'),
    ast = ts.createSourceFile('harness.js', code, 99, true, 1),
    fn = ast.statements.find(
      (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'click',
    );
  assert(fn);
  const f = fixture(),
    wc = new EventEmitter(),
    sends = [],
    dropped = [];
  let paused = false,
    token = '',
    readResume;
  const priorSend = f.debug.sendCommand;
  f.debug.sendCommand = async (method, args) => {
    const result = await priorSend(method, args);
    if (method === 'Debugger.resume')
      setImmediate(() =>
        setImmediate(() => {
          paused = false;
          f.debug.emit('message', {}, 'Debugger.resumed', {});
          readResume?.();
        }),
      );
    return result;
  };
  f.debug.isAttached = () => true;
  wc.debugger = f.debug;
  wc.focus = () => {};
  wc.isFocused = () => true;
  wc.isDestroyed = () => false;
  wc.getZoomFactor = () => 1;
  wc.executeJavaScript = async (script) => {
    if (script === 'document.readyState') {
      if (paused)
        await new Promise((resolve) => {
          readResume = resolve;
        });
      return 'complete';
    }
    if (script.includes('installControlObservation')) {
      token = /qualification-click:[^"']+:/.exec(script)[0];
      return;
    }
    if (script.includes('.locate()'))
      return { point: { x: 100, y: 150 }, state: { hitCurrent: true } };
    if (script.includes('.dispose()')) return { state: {}, cleanup: { removed: 11 } };
    if (script.includes('.snapshot('))
      return { same: true, currentConnected: true, hitCurrent: true };
    assert.fail('unexpected fixture operation');
  };
  const deliver = (type) =>
    wc.emit('console-message', {
      message:
        token + JSON.stringify({ type, expected: true, trusted: true, clientX: 100, clientY: 150 }),
    });
  wc.sendInputEvent = (event) => {
    sends.push(event.type);
    if (paused) {
      dropped.push(event.type);
      return;
    }
    deliver(event.type.toLowerCase());
    if (event.type === 'mouseDown') {
      paused = true;
      const point = f.report.inputTrace.points.find((point) => point.kind === 'revoke');
      const [id] = [...f.breakpoints].find(
        ([, location]) =>
          location.lineNumber === point.actual.lineNumber &&
          location.columnNumber === point.actual.columnNumber,
      );
      f.debug.emit('message', {}, 'Debugger.paused', {
        hitBreakpoints: [id],
        callFrames: [
          { callFrameId: 'frame', functionName: 'revoke', location: { scriptId: '10' } },
        ],
      });
    }
    if (event.type === 'mouseUp') deliver('click');
  };
  const dispose = await attachInputTrace(wc, f.report, () => {});
  f.report.clicks = [];
  const owner = {
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => true,
    focus() {},
    getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
  };
  const click = vm.runInNewContext('(' + fn.getText(ast) + ')', {
    require,
    assert,
    report: f.report,
    randomUUID: () => 'fixture',
    BrowserWindow: { fromWebContents: () => owner },
    win: owner,
    persist() {},
    nativeSurface: () => ({ focused: true }),
    until: (label, read, limit = 15000) => waitForCondition(label, read, Math.min(limit, 180), 1),
  });
  try {
    await click(wc, '目标chip');
    assert.deepEqual(sends, ['mouseMove', 'mouseDown', 'mouseUp']);
    assert.deepEqual(dropped, []);
    assert.equal(f.report.clicks[0].actual.trusted, true);
    assert.equal(paused, false);
    const steps = f.report.clicks[0].sends;
    assert(steps.every((step) => step.before.ready && step.after.ready));
    assert.equal(steps[2].before.debuggerResumes, 1);
    assert(steps[2].atMs >= f.report.inputDebugger.lastResumeAtMs);
  } finally {
    process.stdout.write(JSON.stringify({ clickSends: sends, droppedWhilePaused: dropped }) + '\n');
    await dispose();
    assert.equal(wc.listenerCount('console-message'), 0);
  }
});

test('点击屏障拒绝未接管debugger和resume命令后仍暂停状态，恢复后才可继续', async () => {
  let reads = 0;
  const page = {
    debugger: { isAttached: () => true },
    executeJavaScript: async () => {
      reads++;
      return 'complete';
    },
  };
  assert.equal(inputClickReadiness(page).ready, false);
  await assert.rejects(waitForInputClickBarrier(page, '未接管', 25), /超时/);
  assert.equal(reads, 0);
  const f = fixture();
  page.debugger = f.debug;
  const dispose = await attachInputTrace(page, f.report, () => {});
  try {
    assert.equal((await waitForInputClickBarrier(page, '初始', 50)).ready, true);
    await f.pause('revoke');
    assert.equal(f.report.inputTrace.resumed, 1);
    assert.equal(f.report.inputDebugger.active, true);
    assert.equal(f.report.inputDebugger.resumes, 0);
    await assert.rejects(waitForInputClickBarrier(page, '未实际恢复', 25), /超时/);
    assert.equal(reads, 1);
    f.debug.emit('message', {}, 'Debugger.resumed', {});
    assert.equal((await waitForInputClickBarrier(page, '实际恢复', 50)).ready, true);
    assert.equal(f.report.inputDebugger.history.length, 2);
    assert.equal(reads, 2);
  } finally {
    await dispose();
  }
  assert.equal(f.debug.listenerCount('message'), 0);
});

test('点击只发送一次；首事件缺失或错误命中时不继续down/up，不用重试掩盖失败', async () => {
  for (const observed of [
    null,
    { trusted: false, expected: true },
    { trusted: true, expected: false },
  ]) {
    const attempt = { events: [] },
      sends = [],
      page = {
        debugger: { isAttached: () => false },
        executeJavaScript: async () => 'complete',
        isDestroyed: () => false,
        sendInputEvent: (event) => {
          sends.push(event.type);
          if (observed)
            attempt.events.push({ type: 'mousemove', clientX: 100, clientY: 150, ...observed });
        },
      };
    await assert.rejects(
      sendControlClick(page, { x: 100, y: 150 }, attempt, () => {}, 25),
      /可信事件送达超时/,
    );
    assert.deepEqual(sends, ['mouseMove']);
    assert.equal(attempt.sends.length, 1);
  }
});

test('原click关闭自身popup后允许清理；销毁没有可信click不能冒称完成', async () => {
  for (const trustedClick of [true, false]) {
    const attempt = { events: [], actual: null };
    let closing = false,
      destroyed = false;
    const page = {
      debugger: { isAttached: () => false },
      isDestroyed: () => destroyed,
      executeJavaScript: async () => {
        if (closing) {
          destroyed = true;
          throw Error('view destroyed');
        }
        return 'complete';
      },
      sendInputEvent: (event) => {
        attempt.events.push({
          type: event.type.toLowerCase(),
          clientX: 100,
          clientY: 150,
          trusted: true,
          expected: true,
        });
        if (event.type === 'mouseUp') {
          closing = true;
          if (trustedClick) attempt.actual = { trusted: true, expected: true };
        }
      },
    };
    const promise = sendControlClick(page, { x: 100, y: 150 }, attempt, () => {}, 25);
    if (trustedClick) {
      await promise;
      assert.equal(attempt.sends.at(-1).after.destroyedAfterClick, true);
    } else await assert.rejects(promise, /view destroyed/);
  }
});

test(
  '最终buildClientScript全部串行patch后的实际脚本可定位；不执行脚本或Provider',
  { skip: !process.env.AIBROWSE_INPUT_TRACE_ASSETS },
  async (context) => {
    const root = process.env.AIBROWSE_INPUT_TRACE_ASSETS;
    const output = await build({
      entryPoints: ['src/main/translation/client-script.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', output.outputFiles[0].text)(
      require,
      module,
      module.exports,
    );
    const assets = Object.fromEntries(
      ['content_main.js', 'manifest.json', 'default_config.content.json'].map((name) => [
        name,
        fs.readFileSync(path.join(root, name), 'utf8'),
      ]),
    );
    assert.equal(hash(assets['content_main.js']), ORIGINAL_SHA);
    const candidate = module.exports.buildClientScript(assets);
    const points = locateInput(candidate.script);
    assert.equal(Object.keys(points).length, 10);
    for (const point of Object.values(points))
      assert(point.start >= 0 && point.end > point.start && point.end <= candidate.script.length);
    const activated = module.exports.buildActivatedClientScript(
      assets,
      {
        version: 2,
        revision: 1,
        values: {
          service: 'aibrowse-model',
          sourceLanguage: 'auto',
          targetLanguage: 'zh-CN',
          interfaceLanguage: 'zh-CN',
          translationMode: 'dual',
          translationPosition: 'after',
          translationTheme: 'none',
          pcFloatBall: { enable: false },
        },
      },
      'https://fixture.invalid/',
      { leaseId: 'synthetic-diagnostic', nonce: 'a'.repeat(32) },
    );
    assert.equal(Object.keys(locateInput(activated.script)).length, 10);
    context.diagnostic(
      JSON.stringify({
        originalSha256: ORIGINAL_SHA,
        preparedSha256: candidate.sha256,
        syntheticActivatedSha256: activated.sha256,
        points: 10,
        native: 'NOT RUN',
        providerCalls: 0,
      }),
    );
  },
);

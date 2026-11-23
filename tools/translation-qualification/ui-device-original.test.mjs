// Fixed installed options call chain and production gate/store; no native UI or Provider.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { test, after } from 'node:test';
import ts from 'typescript';
import { build } from 'esbuild';
const { queueMicrotask, structuredClone, setTimeout, clearTimeout } = globalThis;

const assetRoot = process.env.AIBROWSE_UI_DEVICE_ASSETS;
if (!assetRoot) throw Error('必须提供固定原UI资产目录');
function extract(file, hash, names) {
  const source = fs.readFileSync(path.join(assetRoot, file), 'utf8');
  assert.equal(createHash('sha256').update(source).digest('hex'), hash);
  const ast = ts.createSourceFile(file, source, 99, true, 1),
    found = new Map();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
      assert(!found.has(node.name.text));
      found.set(node.name.text, node.getText(ast));
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(found.size, names.length);
  return [...found.values()].join('\n');
}
const options = extract(
  'options.js',
  'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058',
  ['iFe', 'Kd', 'Ca', 'Oo', 'Oi', 'ai', '$o', 'Ap', 'QU', 'kM'],
);
const content = extract(
  'content_main.js',
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  ['Ru', 'NE', 'Ai'],
);
const output = await build({
  stdin: {
    contents: `export {createTranslationUiFacade} from './src/main/translation/ui-facade';export {createUiDeviceSettingsGate} from './src/main/translation/ui-device-settings';export {TranslationClientSettingsStore} from './src/main/translation/client-settings';`,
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
  createRequire(import.meta.url),
  module,
  module.exports,
);
const { createTranslationUiFacade, createUiDeviceSettingsGate, TranslationClientSettingsStore } =
  module.exports;
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-device-original-'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));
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
let counter = 0;
async function fixture() {
  const eventState = new WeakMap(),
    checked = new WeakMap(),
    listeners = new Map();
  class NativeEvent {
    constructor(type) {
      eventState.set(this, { type, target: null, trusted: false, phase: 0 });
      Object.defineProperty(this, 'isTrusted', {
        get() {
          if (!eventState.has(this)) throw TypeError('事件品牌不符');
          return eventState.get(this).trusted;
        },
      });
    }
    get type() {
      return eventState.get(this).type;
    }
    get target() {
      return eventState.get(this).target;
    }
    get eventPhase() {
      return eventState.get(this).phase;
    }
  }
  let input;
  const document = { documentElement: {}, getElementById: () => input };
  class NativeInput {
    ownerDocument = document;
    type = 'checkbox';
    name = 'switch';
    isConnected = true;
    disabled = false;
    constructor() {
      checked.set(this, false);
    }
    get checked() {
      return checked.get(this);
    }
    set checked(value) {
      checked.set(this, value);
    }
    getAttribute() {
      return 'switch';
    }
  }
  input = new NativeInput();
  let entryId = 'initial';
  const observers = [];
  class NativeEntry {
    get id() {
      return entryId;
    }
    get key() {
      return entryId;
    }
  }
  const entry = new NativeEntry();
  class NativeNavigation {
    get currentEntry() {
      return entry;
    }
    addEventListener(name, fn) {
      owner.addEventListener('navigation:' + name, fn);
    }
    removeEventListener(name, fn) {
      owner.removeEventListener('navigation:' + name, fn);
    }
  }
  class NativeObserver {
    records = [];
    constructor() {
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.records = [];
    }
    takeRecords() {
      return this.records.splice(0);
    }
  }
  const owner = {
    document,
    Event: NativeEvent,
    HTMLInputElement: NativeInput,
    location: { href: 'aibrowse-translation-ui://client/options.html#advanced' },
    queueMicrotask,
    Navigation: NativeNavigation,
    NavigationHistoryEntry: NativeEntry,
    navigation: new NativeNavigation(),
    MutationObserver: NativeObserver,
    setTimeout,
    clearTimeout,
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    removeEventListener(name, fn) {
      listeners.get(name)?.delete(fn);
    },
  };
  const emit = (type, event = {}) => {
    for (const fn of listeners.get(type) ?? []) fn(event);
  };
  const gate = createUiDeviceSettingsGate(owner),
    calls = [],
    writes = [],
    originalWrites = [];
  const observer = observers[0];
  const file = path.join(directory, String(++counter) + '.json');
  const store = new TranslationClientSettingsStore(file, initial);
  let gesture = true,
    saved = 0,
    hook = null,
    effectDone = false,
    expired = false;
  const create = () =>
    createTranslationUiFacade({
      kind: 'options',
      hasGesture: () => gesture,
      report() {},
      command: async () => {
        throw Error('不应调用命令');
      },
      read: async () => ({
        settings: store.read(),
        target: { id: 3, url: 'https://fixture.test', title: 'fixture' },
      }),
      save: async (revision, values) => {
        const result = store.save(revision, values);
        saved++;
        return result;
      },
      consumeDeviceSetting(value) {
        calls.push({ value, expired });
        return gate.consume(value);
      },
    });
  const facade = create();
  const browser = {
    storage: {
      local: {
        // ContextBridge copies ordinary values between the original page and isolated preload.
        get: async (key) => structuredClone(await facade.browser.storage.local.get(key)),
        set: (value) => {
          const work = facade.browser.storage.local.set(structuredClone(value));
          writes.push(work);
          void work.catch(() => {});
          return work;
        },
      },
    },
  };
  const context = vm.createContext({
    document,
    navigator: { maxTouchPoints: 10 },
    matchMedia: () => ({ matches: true }),
    Je: browser,
    GA: undefined,
    RE: undefined,
    nv: 'localConfig',
    Jy() {},
    U: () => [
      hook,
      (value) => {
        hook = value;
      },
    ],
    $: (effect) => {
      if (!effectDone) {
        effectDone = true;
        effect();
      }
    },
    Me: (fn) => fn,
    K: () => ({ t: (key) => key }),
    Ze: 'description',
    c: (tag, props) => ({ tag, props }),
    observeOriginalWrite: (work) => {
      originalWrites.push(work);
      void work.catch(() => {});
    },
  });
  vm.runInContext(`${options}\n${content}\nconst ze={local:kM('local')};`, context);
  // Kd deliberately does not await Ca. Observe the unchanged function's returned promise as a native error sink would.
  vm.runInContext(
    'const originalCa=Ca;Ca=function(e){const work=originalCa(e);observeOriginalWrite(work);return work}',
    context,
  );
  vm.runInContext('iFe()', context);
  for (let turn = 0; turn < 12 && hook === null; turn++) await Promise.resolve();
  assert(hook);
  const tree = vm.runInContext('iFe()', context),
    control = tree.props.children[1].props.children;
  assert.equal(control.tag, 'input');
  assert.equal(control.props.id, 'confirmSupportMouse');
  assert.equal(control.props.checked, false);
  assert.equal(saved, 0);
  return {
    store,
    file,
    calls,
    owner,
    gate,
    context,
    create,
    input,
    control,
    saved: () => saved,
    setGesture: (value) => {
      gesture = value;
    },
    capture(value, trusted = true, clickTrusted = trusted) {
      input.checked = value;
      const click = new NativeEvent('click');
      eventState.set(click, { type: 'click', target: input, trusted: clickTrusted, phase: 1 });
      emit('click', click);
      eventState.get(click).phase = 0;
      const event = new NativeEvent('change');
      eventState.set(event, { type: 'change', target: input, trusted, phase: 1 });
      emit('change', event);
      queueMicrotask(() => {
        expired = true;
      });
      return event;
    },
    handler: (event) => {
      control.props.onChange(event);
      if (eventState.has(event)) eventState.get(event).phase = 0;
    },
    endDispatch: (event) => {
      eventState.get(event).phase = 0;
    },
    historyABA: () => {
      entryId = 'after-aba';
    },
    nodeABA: () => {
      observer.records.push({ type: 'childList', target: document, removedNodes: [input] });
    },
    write: () => {
      assert.equal(originalWrites.length, writes.length);
      return originalWrites.at(-1);
    },
    retire: () => emit('hashchange'),
    close: () => {
      gate.dispose();
      assert([...listeners.values()].every((set) => set.size === 0));
    },
  };
}
test('固定原混合设备默认保持触控，不写入override；Ru/Ai与设备值如实保留', async () => {
  const f = await fixture();
  assert.equal(f.saved(), 0);
  assert.equal(vm.runInContext('Ru({})', f.context), false);
  assert.equal(vm.runInContext('Ai({})', f.context), true);
  assert.equal(vm.runInContext('navigator.maxTouchPoints', f.context), 10);
  assert.equal(vm.runInContext('matchMedia("(pointer:fine)").matches', f.context), true);
  assert(!Object.hasOwn(f.store.read().values, 'confirmSupportMouse'));
  f.close();
});
for (const value of [true, false])
  test(`实际iFe→Kd→Ca→Oo→kM同步消费${value}回执并CAS重读`, async () => {
    const f = await fixture();
    f.handler(f.capture(value));
    await f.write();
    assert.deepEqual(f.calls, [{ value, expired: false }]);
    assert.equal(f.saved(), 1);
    assert.equal(f.store.read().values.confirmSupportMouse, value);
    const projection = await f.create().browser.storage.local.get('localConfig');
    assert.deepEqual(projection, { localConfig: { confirmSupportMouse: value } });
    f.context.approved = projection.localConfig;
    assert.equal(vm.runInContext('Ru(approved)', f.context), value);
    assert.equal(vm.runInContext('Ai(approved)', f.context), !value);
    const reopened = new TranslationClientSettingsStore(f.file, initial);
    assert.equal(reopened.read().values.confirmSupportMouse, value);
    assert(!Object.hasOwn(reopened.read().values, 'tempTranslationUrlMatches'));
    f.close();
  });
for (const kind of [
  'synthetic',
  'forged',
  'after-dispatch',
  'programmatic-click',
  'wrong-value',
  'detached',
  'route-aba',
  'no-gesture',
  'disposed',
])
  test(`实际原调用链拒绝${kind}且零保存`, async () => {
    const f = await fixture();
    let event = f.capture(
      true,
      kind !== 'synthetic' && kind !== 'forged',
      !['synthetic', 'forged', 'programmatic-click'].includes(kind),
    );
    if (kind === 'forged') event = { target: f.input, isTrusted: true };
    if (kind === 'after-dispatch') f.endDispatch(event);
    if (kind === 'wrong-value') f.input.checked = false;
    if (kind === 'detached') f.input.isConnected = false;
    if (kind === 'route-aba') f.retire();
    if (kind === 'no-gesture') f.setGesture(false);
    if (kind === 'disposed') f.close();
    f.handler(event);
    await assert.rejects(f.write());
    assert.equal(f.saved(), 0);
    assert.equal(f.store.read().revision, 0);
    assert(!fs.existsSync(f.file));
    f.close();
  });
test('实际原调用链claim后读取await期间退役不进入Store', async () => {
  const f = await fixture();
  f.handler(f.capture(true));
  f.retire();
  await assert.rejects(f.write(), /device-retired/);
  assert.equal(f.saved(), 0);
  f.close();
});
test('实际原handler可在capture微任务checkpoint后消费同一派发回执', async () => {
  const f = await fixture();
  const event = f.capture(true);
  await Promise.resolve();
  f.handler(event);
  await f.write();
  assert.equal(f.saved(), 1);
  assert.deepEqual(f.calls, [{ value: true, expired: true }]);
  f.close();
});
for (const kind of ['history', 'node'])
  test(`原链claim后${kind}同值ABA拒绝保存`, async () => {
    const f = await fixture();
    f.handler(f.capture(true));
    if (kind === 'history') f.historyABA();
    else f.nodeABA();
    await assert.rejects(f.write(), /device-retired/);
    assert.equal(f.saved(), 0);
    f.close();
  });

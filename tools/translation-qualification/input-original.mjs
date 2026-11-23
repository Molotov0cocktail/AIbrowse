// Replay pinned original input functions with explicit, synthetic editing and service ports.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import process from 'node:process';
import console from 'node:console';
import ts from 'typescript';

export { fixture, source, functions };

const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const source = fs.readFileSync(path.join(process.argv[2], 'content_main.js'), 'utf8');
const sourceHash = '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e';
assert.equal(hash(source), sourceHash);
const names = [
  'Cme',
  'Aw',
  'L2',
  'Bme',
  'D2',
  'Mme',
  'Eme',
  'kme',
  'Dme',
  'Lme',
  'Ime',
  'I2',
  'lKe',
  'JO',
  'Rme',
  'dKe',
  'Fn',
  'fg',
  'cHe',
  'dHe',
  'gHe',
  '$se',
  '$O',
  'zc',
  'mme',
  'tB',
  'eKe',
  'cKe',
  'fw',
  'bme',
  'Ome',
  'p2',
  'M2',
  'O$e',
];
const transportNames = ['yl', 'Pze', 'Dze', 'it'];
const ast = ts.createSourceFile('content_main.js', source, 99, true, 1);
const functions = {},
  identities = {};
function visit(node) {
  if (ts.isFunctionDeclaration(node) && [...names, ...transportNames].includes(node.name?.text)) {
    const name = node.name.text;
    assert(!functions[name]);
    functions[name] = node.getText(ast);
    identities[name] = { start: node.getStart(ast), end: node.end, sha256: hash(functions[name]) };
  }
  if (
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    node.left.text === 'Bt' &&
    ts.isClassExpression(node.right)
  ) {
    const method = node.right.members.find(
      (member) => ts.isMethodDeclaration(member) && member.name.getText(ast) === 'request',
    );
    assert(method && !functions['Bt.request']);
    functions['Bt.request'] = method.getText(ast);
    identities['Bt.request'] = {
      start: method.getStart(ast),
      end: method.end,
      sha256: hash(functions['Bt.request']),
    };
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(Object.keys(functions).length, names.length + transportNames.length + 1);

function fixture({
  kind = 'input',
  selection = false,
  initial = 'abcdef',
  trigger = 'shortcut',
  guarded,
} = {}) {
  const calls = { translation: 0, read: 0, exec: 0, focus: 0, event: 0, errors: 0 };
  const callbacks = new Map();
  const documentCallbacks = new Map();
  let resolveTranslation, notifyTranslation, delayHook;
  const started = new Promise((resolve) => {
    notifyTranslation = resolve;
  });
  const translated = new Promise((resolve) => {
    resolveTranslation = resolve;
  });
  class SyntheticEvent {
    constructor(type, options = {}) {
      this.type = type;
      Object.assign(this, options);
      this.defaultPrevented = false;
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
  }
  class SyntheticInputEvent extends SyntheticEvent {}
  class SyntheticDataTransfer {
    setData() {}
    clearData() {}
  }
  const document = {
    addEventListener(type, callback) {
      documentCallbacks.set(type, callback);
    },
    removeEventListener(type, callback) {
      if (documentCallbacks.get(type) === callback) documentCallbacks.delete(type);
    },
    activeElement: null,
    execCommand(command, _ui, text = '') {
      calls.exec++;
      const target = this.activeElement;
      if (!target) return false;
      if (target.isContentEditable) {
        if (command === 'delete') target.textContent = '';
        else target.textContent = text;
        target.innerHTML = target.textContent;
      } else {
        const begin = target.selectionStart ?? 0,
          end = target.selectionEnd ?? 0;
        const insert = command === 'delete' ? '' : text;
        target.value = target.value.slice(0, begin) + insert + target.value.slice(end);
        target.selectionStart = target.selectionEnd = begin + insert.length;
      }
      return true;
    },
    createRange() {
      return {
        startContainer: node,
        endContainer: node,
        selectNodeContents(target) {
          this.startContainer = this.endContainer = target;
        },
        cloneRange() {
          return this;
        },
        deleteContents() {
          this.startContainer.textContent = '';
        },
      };
    },
    createEvent() {
      return { initTextEvent() {} };
    },
  };
  class SyntheticEditable {
    constructor(tagName = 'INPUT') {
      Object.assign(this, {
        tagName,
        type: kind === 'password' || kind === 'email' ? kind : 'text',
        value: initial,
        innerHTML: '',
        isConnected: true,
        selectionStart: 0,
        selectionEnd: 0,
        ownerDocument: document,
        rows: 2,
        isContentEditable: false,
      });
    }
    focus() {
      calls.focus++;
      document.activeElement = this;
    }
    select() {
      this.focus();
      this.selectionStart = 0;
      this.selectionEnd = this.value.length;
    }
    setSelectionRange(begin, end) {
      this.selectionStart = begin;
      this.selectionEnd = end;
    }
    dispatchEvent() {
      calls.event++;
      return true;
    }
    getAttribute() {
      return null;
    }
    contains(candidate) {
      return this === candidate;
    }
  }
  class SyntheticInput extends SyntheticEditable {}
  class SyntheticTextArea extends SyntheticEditable {
    constructor() {
      super('TEXTAREA');
    }
  }
  if (guarded) {
    for (const prototype of [SyntheticInput.prototype, SyntheticTextArea.prototype]) {
      for (const [name, storage] of [
        ['value', '_value'],
        ['selectionStart', '_start'],
        ['selectionEnd', '_end'],
        ['selectionDirection', '_direction'],
      ]) {
        Object.defineProperty(prototype, name, {
          get() {
            return this[storage] ?? (name === 'selectionDirection' ? 'none' : undefined);
          },
          set(value) {
            this[storage] = value;
          },
          configurable: true,
        });
      }
    }
  }
  const node = kind === 'textarea' ? new SyntheticTextArea() : new SyntheticInput();
  if (kind === 'editable') {
    delete node.value;
    Object.assign(node, {
      tagName: 'DIV',
      isContentEditable: true,
      textContent: initial,
      innerHTML: `<b>${initial}</b>`,
    });
  }
  const other = new SyntheticInput();
  other.value = 'other';
  document.activeElement = node;
  node.selectionStart = selection ? 1 : 0;
  node.selectionEnd = selection ? 3 : 0;
  let range = selection ? document.createRange() : null;
  const selectionObject = {
    get rangeCount() {
      return range ? 1 : 0;
    },
    get isCollapsed() {
      return !range;
    },
    toString: () => (selection ? 'bc' : ''),
    getRangeAt: () => range,
    removeAllRanges() {
      range = null;
    },
    addRange(value) {
      range = value;
    },
  };
  const window = {
    document,
    getSelection: () => selectionObject,
    addEventListener: (type, callback) => callbacks.set(type, callback),
    removeEventListener() {},
  };
  const ctx = {
    config: {
      enableInputTranslation: true,
      enableInputTranslationWithoutTriggerKey: true,
      inputTranslationMode: 'translation',
      inputTargetLanguage: 'en',
    },
    rule: { inputConfig: {} },
    inputTranslationService: 'google',
  };
  const sandbox = {
    window,
    document,
    location: { href: 'https://fixture.invalid/initial' },
    getSelection: window.getSelection,
    HTMLInputElement: SyntheticInput,
    HTMLElement: SyntheticEditable,
    HTMLTextAreaElement: SyntheticTextArea,
    Event: SyntheticEvent,
    InputEvent: SyntheticInputEvent,
    ClipboardEvent: SyntheticEvent,
    DataTransfer: SyntheticDataTransfer,
    Node: SyntheticInput,
    Date,
    Map,
    Set,
    I: {
      debug() {},
      error() {
        calls.errors++;
      },
    },
    qo: 0,
    co: false,
    f1: undefined,
    C2: false,
    p1: 0,
    qO: '',
    pme: 0,
    Us: 0,
    WO: undefined,
    QO: undefined,
    YO: undefined,
    ZO: new Map(),
    ww: 0,
    wg: 0,
    XO: new Set(),
    A2: null,
    fme: false,
    ui: () => false,
    Ag: (doc) => doc.activeElement,
    eB: () => ({}),
    Sw: (value) => value,
    _ge: async ({ text }) => ({
      code: 'en',
      startContent: '',
      endContent: text,
      source: 'default',
    }),
    E2: async () => true,
    Yp() {},
    fKe: () => false,
    UO() {},
    x2() {},
    mu() {},
    Kt: async () => ctx,
    Lt: () => sandbox.location.href,
    Tt: async () => 'zh-CN',
    __aibrowseInputDetect: async () => 'zh-CN',
    tu: () => 'en',
    nKe() {},
    Rn() {},
    Av: 'fixture',
    $s: () => undefined,
    gKe() {},
    yl: async (paragraph) => {
      calls.translation++;
      calls.masked = paragraph.text === '••••';
      notifyTranslation();
      return translated;
    },
    ye: class extends Error {},
    Na: async (ms) => {
      delayHook?.(ms);
    },
    GO: () => {
      calls.read++;
      return false;
    },
    Wp() {},
    mKe: () => true,
    Ht: async () => ctx.config,
    yw: () => false,
    K5() {},
  };
  vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  if (guarded) {
    sandbox.inputTransport = guarded.transport;
    if (guarded.lifeFactory)
      vm.runInContext(`var __aibrowseLife=(${guarded.lifeFactory})();`, sandbox);
    vm.runInContext(
      `var __aibrowseInput=(${guarded.factory})({document,life:{isActive:()=>qo===0,own(){}},isTrustedInput:e=>e?.isTrusted===true,transport:inputTransport??{begin:async x=>({...x,generation:1,service:'google',targetLanguages:['en']}),fetch:async()=>{throw Error('fixture transport unused')},cancel:async()=>true}});`,
      sandbox,
    );
  }
  vm.runInContext(
    `${names.map((name) => (guarded?.functions ?? functions)[name]).join('\n')}\nvar Pme=[kme.bind(null,['plain'])];`,
    sandbox,
  );
  return {
    sandbox,
    node,
    other,
    document,
    ctx,
    calls,
    callbacks,
    documentCallbacks,
    SyntheticInputEvent,
    start: () => {
      const operationCtx = guarded
        ? sandbox.__aibrowseInput.begin({ isTrusted: true }, ctx, node)?.ctx
        : ctx;
      if (!operationCtx) return Promise.resolve();
      return trigger === 'dot'
        ? sandbox.Ome({
            ctx: operationCtx,
            selfWindow: window,
            activeEle: node,
            text: initial,
            rawText: initial,
            targetLang: 'en',
          })
        : trigger === 'automatic'
          ? sandbox.M2(null, operationCtx, window, {})
          : selection
            ? sandbox.Aw(operationCtx, window, 'bc', 'shortcutKey')
            : sandbox.Cme(operationCtx, window);
    },
    started,
    finish: () => resolveTranslation({ text: 'translated' }),
    delay: (callback) => {
      delayHook = callback;
    },
  };
}

const results = [];
async function run(name, options, mutate, verify) {
  const f = fixture(options);
  const pending = f.start();
  // A failed original path must fail promptly instead of hanging before the transport seam.
  await Promise.race([
    f.started,
    pending.then(() => {
      throw new Error('transport seam not reached');
    }),
  ]);
  mutate?.(f);
  f.finish();
  f.result = await pending;
  verify(f);
  assert.equal(f.calls.errors, 0);
  results.push({
    name,
    verified: true,
    translationCalls: f.calls.translation,
    execCommands: f.calls.exec,
    focusCalls: f.calls.focus,
  });
}
const replaced = (f) => assert.equal(f.node.value, 'translated');
await run('original-shortcut-input-success', {}, null, replaced);
await run('original-shortcut-textarea-success', { kind: 'textarea' }, null, replaced);
await run(
  'RED-original-overwrites-midflight-user-edit',
  {},
  (f) => {
    f.node.value = 'new user input';
  },
  replaced,
);
await run(
  'RED-original-refocuses-after-user-focus-change',
  {},
  (f) => {
    f.document.activeElement = f.other;
  },
  (f) => {
    replaced(f);
    assert.equal(f.document.activeElement, f.node);
    assert.equal(f.other.value, 'other');
  },
);
await run(
  'RED-original-writes-disconnected-node-model',
  {},
  (f) => {
    f.node.isConnected = false;
  },
  replaced,
);
await run(
  'RED-same-world-location-change-does-not-revoke',
  {},
  (f) => {
    f.sandbox.location.href = 'https://fixture.invalid/next';
  },
  replaced,
);
await run(
  'original-generation-revocation-prevents-write',
  {},
  (f) => {
    f.sandbox.qo++;
  },
  (f) => {
    assert.equal(f.node.value, 'abcdef');
    assert.equal(f.calls.exec, 0);
    assert.equal(f.calls.focus, 0);
  },
);
await run(
  'RED-composing-event-after-request-does-not-revoke-write',
  {},
  (f) => {
    f.sandbox.eKe(f.ctx, f.sandbox.window);
    f.callbacks.get('input')(
      new f.SyntheticInputEvent('input', {
        isTrusted: true,
        isComposing: true,
        inputType: 'insertCompositionText',
        target: f.node,
      }),
    );
  },
  replaced,
);
await run(
  'RED-automatic-M2-overwrites-midflight-user-edit',
  { trigger: 'automatic' },
  (f) => {
    f.node.value = 'new user input';
  },
  replaced,
);
await run(
  'original-dot-Ome-rejects-midflight-user-edit',
  { trigger: 'dot' },
  (f) => {
    f.node.value = 'new user input';
  },
  (f) => {
    assert.equal(f.node.value, 'new user input');
    assert.equal(f.result.status, 'stale');
    assert.equal(f.calls.exec, 0);
  },
);
await run(
  'RED-dot-Ome-check-does-not-cover-D2-delayed-write',
  { trigger: 'dot' },
  (f) => {
    let changed = false;
    f.delay(() => {
      if (!changed) {
        changed = true;
        f.node.value = 'new user input';
      }
    });
  },
  replaced,
);
await run(
  'RED-Dme-post-exec-await-overwrites-later-user-edit',
  {},
  (f) => {
    f.delay((ms) => {
      if (ms === 20) f.node.value = 'new user input';
    });
  },
  replaced,
);
await run(
  'RED-Dme-post-exec-await-writes-after-generation-revocation',
  {},
  (f) => {
    f.delay((ms) => {
      if (ms === 20) {
        f.sandbox.qo++;
        f.node.value = 'new user input';
      }
    });
  },
  replaced,
);
for (const kind of ['password', 'email'])
  await run(`RED-${kind}-masked-read-still-overwritten`, { kind }, null, (f) => {
    replaced(f);
    assert.equal(f.calls.masked, true);
  });
await run('original-selected-substring-success', { selection: true }, null, (f) =>
  assert.equal(f.node.value, 'atranslateddef'),
);
await run(
  'RED-selected-substring-indices-reused-after-user-edit',
  { selection: true },
  (f) => {
    f.node.value = '0123456789';
  },
  (f) => assert.equal(f.node.value, '0translated3456789'),
);
await run(
  'RED-contenteditable-original-write-no-structure-recheck-model',
  { kind: 'editable' },
  (f) => {
    f.node.innerHTML = '<i>user changed structure</i>';
    f.node.textContent = 'user changed structure';
  },
  (f) => {
    assert.equal(f.node.textContent, 'translated');
    assert.equal(f.node.innerHTML, 'translated');
  },
);

// This revocation lands between D2's two initial waits: selection already happened.
const early = fixture();
let waits = 0;
early.document.activeElement = early.other;
early.delay(() => {
  if (++waits === 2) early.sandbox.qo++;
});
assert.equal(
  await early.sandbox.D2(early.ctx, early.sandbox.window, early.node, 'translated'),
  false,
);
assert.equal(early.document.activeElement, early.node);
assert.equal(early.calls.exec, 0);
results.push({ name: 'RED-D2-revocation-can-follow-focus-side-effect', verified: true });

const shortcut = fixture();
const shortcutAction = { type: 'command', command: 'translateInputBox' };
assert.equal(shortcut.sandbox.O$e({ isComposing: true }, shortcutAction), false);
assert.equal(shortcut.sandbox.O$e({ repeat: true }, shortcutAction), false);
assert.equal(shortcut.sandbox.O$e({ isTrusted: false }, shortcutAction), true);
results.push({ name: 'shortcut-O$e-rejects-IME-repeat-but-is-not-a-trust-gate', verified: true });

for (const [name, properties] of [
  ['synthetic-input-rejected-before-read', { isTrusted: false }],
  ['trusted-composing-input-rejected-before-read', { isTrusted: true, isComposing: true }],
  [
    'composition-text-input-rejected-before-read',
    { isTrusted: true, inputType: 'insertCompositionText' },
  ],
  ['delete-input-rejected-before-read', { isTrusted: true, inputType: 'deleteContentBackward' }],
  ['trusted-ordinary-input-reaches-eligibility-gate', { isTrusted: true, inputType: 'insertText' }],
]) {
  const f = fixture();
  f.sandbox.eKe(f.ctx, f.sandbox.window);
  const event = new f.SyntheticInputEvent('input', { target: f.node, ...properties });
  f.callbacks.get('input')(event);
  assert.equal(f.calls.translation, 0);
  assert.equal(f.calls.read, name.startsWith('trusted-ordinary') ? 1 : 0);
  results.push({ name, verified: true });
}
// The exact original constructor hand-off drops private context fields and caches translators.
let observedContext, observedMessage;
class TransportFixture {
  constructor(_service, _general, options) {
    this.translationOptions = options;
  }
  async init() {}
  withDefaultRequestCredentials(request) {
    return request;
  }
  attachUsageSceneHeader() {}
  addTimestampToUrl(url) {
    return url;
  }
}
const transport = {
  A5: {},
  vp: { google: { class: TransportFixture } },
  bi: hash,
  kze: () => 'fixture-service-fingerprint',
  Dh: (value) => value,
  Cr: async (batch, ctx) => {
    observedContext = ctx;
    return { sentences: [{ ...batch.sentences[0], text: 'translated' }] };
  },
  Ee: async (address, message) => {
    observedMessage = { address, message };
    return { accepted: true };
  },
  k0: async () => {},
};
vm.createContext(transport, { codeGeneration: { strings: false, wasm: false } });
vm.runInContext(
  `${transportNames.map((name) => functions[name]).join('\n')}\nvar originalRequest=({${functions['Bt.request']}}).request;`,
  transport,
);
const ticket1 = Object.freeze({ fixtureId: 1 }),
  ticket2 = Object.freeze({ fixtureId: 2 });
const inputContext = {
  usageScene: 'input',
  translationService: 'google',
  __inputTicket: ticket1,
  rule: {},
  config: { interfaceLanguage: 'en', translationGeneralConfig: {} },
};
await transport.yl({ id: 0, text: 'fixture', from: 'zh-CN', to: 'en' }, inputContext);
assert.equal(observedContext, inputContext);
results.push({ name: 'original-yl-preserves-context-to-Cr', verified: true });
const hashInput = (ctx) =>
  transport.Dze({
    ctx,
    sourceLanguage: 'zh-CN',
    toLanguage: 'en',
    translationService: 'google',
    isProUser: false,
  });
const firstHash = await hashInput(inputContext);
const secondContext = { ...inputContext, __inputTicket: ticket2 };
assert.equal(firstHash, await hashInput(secondContext));
assert.notEqual(firstHash, await hashInput({ ...inputContext, usageScene: 'web_page' }));
results.push({ name: 'original-Dze-separates-purpose-but-not-private-ticket', verified: true });
const createTranslator = (ctx) =>
  transport.Pze({
    ctx,
    isProUser: false,
    userToken: null,
    configHash: firstHash,
    sentences: [{ id: 0, text: 'fixture' }],
    serviceConfig: {},
    translationService: 'google',
  });
const translator = await createTranslator(inputContext);
assert.equal(translator.translationOptions.usageScene, 'input');
assert.equal(Object.hasOwn(translator.translationOptions, '__inputTicket'), false);
assert.equal(await createTranslator(secondContext), translator);
results.push({
  name: 'RED-Pze-drops-ticket-and-reuses-input-translator-across-operations',
  verified: true,
});
await transport.originalRequest.call(translator, {
  url: 'https://fixture.invalid/translate',
  body: 'fixture',
  signal: {},
});
assert.equal(observedMessage.address, 'background');
assert.equal(observedMessage.message.method, 'fetch');
assert.deepEqual(Object.keys(observedMessage.message.data).sort(), ['body', 'url']);
results.push({ name: 'RED-Bt-request-to-it-fetch-has-no-purpose-or-ticket', verified: true });

console.log(
  JSON.stringify(
    {
      sourceHash,
      identities,
      boundary: {
        extractedOriginal: [...names, ...transportNames, 'Bt.request'],
        actualChains: [
          'Cme -> tB -> L2 -> Bme -> yl port -> D2 -> kme -> Dme',
          'Aw -> tB -> L2 -> Bme -> original inner numeric-range writer',
          'M2 -> L2 -> Bme -> D2',
          'Ome -> L2 -> Bme -> p2 -> D2',
          'eKe registered input handler trust/composition/deletion branches',
          'O$e shortcut eligibility',
          'yl -> Cr port; Dze -> Pze -> fixture translator -> original Bt.request -> it -> Ee port',
        ],
        synthetic: [
          'input/textarea value+selection and contenteditable range editing model; not Chromium DOM',
          'window/document/Event/DataTransfer; no native isTrusted creation or real IME',
          'eB trigger config, Sw tail grammar, _ge target-language choice, E2 consent allowed',
          'ui enabled; Ag activeElement; Kt context; Tt fixed language; yl deferred synthetic response',
          'UI bar/loading, telemetry, logging and delay timers; M2 Ht config/yw uncanceled/K5 no-op',
          'no HTTP, credentials, clipboard or persistence',
          'Pze translator constructor/init fixture; Dze fingerprint/hash and Bt credential/header/timestamp helpers are ports',
        ],
        notRun: [
          'real navigation destroys old execution world',
          'real execCommand undo/input event behavior',
          'rich/lexical/framework-controlled editor reconciliation',
          'real keyboard/button event authorization',
          'beforeinput preventDefault fallback, target-language retarget/undo, real automatic trigger timing',
        ],
        redMeaning:
          'Assertions reproduce original missing checks; RED cases are not product safety passes.',
      },
      results,
    },
    null,
    2,
  ),
);

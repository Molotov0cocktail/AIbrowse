// Actual pinned input algorithms; DOM editing and service callbacks remain explicit stand-ins.
import fs from 'node:fs';
import process from 'node:process';
import assert from 'node:assert/strict';
import console from 'node:console';
import ts from 'typescript';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers';
import { build } from 'esbuild';
import { fixture, source, functions } from './input-original.mjs';
const load = async (file) => {
  const output = await build({
    entryPoints: [file],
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
const { createClientInputGuard } = await load('src/main/translation/client-input-guard.ts');
const { patchClientInput } = await load('src/main/translation/client-input-patch.ts');
const { patchClientLifecycle } = await load('src/main/translation/client-lifecycle-patch.ts');
const { createClientLifecycle } = await load('src/main/translation/client-lifecycle.ts');
const lifecycle = process.argv.includes('--lifecycle');
const patched = lifecycle
  ? patchClientInput(patchClientLifecycle(source), source)
  : patchClientInput(source);
const ast = ts.createSourceFile('patched.js', patched, 99, true, 1);
assert.equal(ast.parseDiagnostics.length, 0);
const patchedFunctions = {};
function visit(node) {
  if (
    ts.isFunctionDeclaration(node) &&
    (Object.hasOwn(functions, node.name?.text) ||
      ['_$e', 'R$e', 'mw', 'pw', 'HO', 'T2', 'YYe', 'tu'].includes(node.name?.text))
  )
    patchedFunctions[node.name.text] = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
function controlCallback(name, marker) {
  const tree = ts.createSourceFile('control.js', patchedFunctions[name], 99, true, 1);
  const found = [];
  function scan(node) {
    if (ts.isArrowFunction(node) && node.getText(tree).includes(marker))
      found.push(node.getText(tree));
    ts.forEachChild(node, scan);
  }
  scan(tree);
  assert.equal(found.length, 1);
  return found[0];
}
const undoClick = controlCallback('HO', 'let w=Cg.onUndo');
const targetClick = controlCallback('T2', '__aibrowseInput.control(a,e.ctx)');
const requestAnchor = 'async request(t){if(this.translationOptions.usageScene==="input")';
const requestStart = patched.indexOf(requestAnchor);
assert(requestStart > 0);
const requestEnd = patched.indexOf(
  'withDefaultRequestCredentials(',
  requestStart + requestAnchor.length,
);
// Extract through the original following method boundary, not the call inside request.
const requestClose = patched.indexOf('}withDefaultRequestCredentials(', requestEnd);
const patchedRequest = patched.slice(requestStart, requestClose + 1);
const guarded = {
  factory: createClientInputGuard.toString(),
  functions: patchedFunctions,
  ...(lifecycle ? { lifeFactory: createClientLifecycle.toString() } : {}),
};
const results = [];
{
  let preference = 'ja';
  const context = vm.createContext({ __aibrowseReadInputTarget: () => preference });
  vm.runInContext(patchedFunctions.tu, context);
  const oldConfig = { inputTargetLanguage: 'en', rawUserConfig: { inputTargetLanguage: 'en' } };
  assert.equal(context.tu(oldConfig), 'ja');
  preference = 'zh-CN';
  assert.equal(context.tu(oldConfig), 'zh-CN');
  preference = undefined;
  assert.equal(context.tu(oldConfig), 'en');
  results.push({
    name: 'original-tu-private-committed-default-overrides-old-context-only',
    pass: true,
    requests: 0,
  });
}
for (const [name, parameters, change, expected] of [
  ['normal-input', {}, null, 'translated'],
  ['normal-textarea', { kind: 'textarea' }, null, 'translated'],
  ['normal-selection', { selection: true }, null, 'atranslateddef'],
  [
    'late-user-edit',
    {},
    (f) => {
      f.node.value = 'user edit';
    },
    'user edit',
  ],
  [
    'late-selection-edit',
    { selection: true },
    (f) => {
      f.node.value = 'user edit';
    },
    'user edit',
  ],
  [
    'late-focus',
    {},
    (f) => {
      f.document.activeElement = f.other;
    },
    'abcdef',
  ],
  [
    'late-document-retire',
    {},
    (f) => {
      f.sandbox.qo++;
    },
    'abcdef',
  ],
  [
    'automatic-late-edit',
    { trigger: 'automatic' },
    (f) => {
      f.node.value = 'user edit';
    },
    'user edit',
  ],
  [
    'dot-late-edit',
    { trigger: 'dot' },
    (f) => {
      f.node.value = 'user edit';
    },
    'user edit',
  ],
]) {
  const f = fixture({ ...parameters, guarded });
  const pending = f.start();
  await Promise.race([
    f.started,
    pending.then(() => {
      throw Error(name + ': original translator not reached');
    }),
  ]);
  change?.(f);
  f.finish();
  await pending.catch(() => {});
  assert.equal(f.node.value, expected, name);
  if (change) assert.equal(f.calls.exec, 0, name);
  results.push({ name, pass: true, requests: f.calls.translation, edits: f.calls.exec });
}
for (const kind of ['password', 'email', 'editable']) {
  const f = fixture({ kind, guarded });
  await f.start();
  assert.equal(f.calls.translation, 0);
  assert.equal(f.calls.exec, 0);
  results.push({ name: kind + '-not-admitted', pass: true, requests: 0, edits: 0 });
}
{
  const f = fixture({ guarded });
  let undo;
  vm.runInContext(patchedFunctions.mw + ';' + patchedFunctions.pw, f.sandbox);
  f.sandbox.fKe = () => true;
  f.sandbox.HO = () => {};
  f.sandbox.VO = () => {};
  f.sandbox.Kge = (callbacks) => {
    undo = callbacks.onUndo;
  };
  const pending = f.start();
  await f.started;
  f.finish();
  await pending;
  assert.equal(f.node.value, 'translated');
  assert.equal(typeof undo, 'function');
  if (process.argv.includes('--owned-control-red')) f.document.activeElement = f.other;
  await undo();
  assert.equal(f.node.value, 'abcdef');
  results.push({
    name: 'original-L2-Undo-D2-restores-private-snapshot',
    pass: true,
    requests: f.calls.translation,
    edits: f.calls.exec,
  });
}
for (const change of ['undo', 'retarget', 'edited', 'synthetic', 'late-old']) {
  const f = fixture({ guarded });
  let bar, undo;
  vm.runInContext(patchedFunctions.mw + ';' + patchedFunctions.pw, f.sandbox);
  Object.assign(f.sandbox, {
    fKe: () => true,
    HO: (value) => {
      bar = value;
    },
    VO() {},
    Kge: (value) => {
      undo = value.onUndo;
    },
    Ht: async () => ({ inputTargetLanguage: 'en' }),
    mn: async () => {},
    sme() {},
  });
  const pending = f.start();
  await f.started;
  f.finish();
  await pending;
  const guard = f.sandbox.__aibrowseInput;
  guard.bindBar(bar.ctx, f.other, [f.other]);
  f.documentCallbacks.get('pointerdown')({ type: 'pointerdown', isTrusted: true, target: f.other });
  f.documentCallbacks.get('focusout')({ type: 'focusout', isTrusted: true, target: f.node });
  f.document.activeElement = f.other;
  if (change === 'edited') f.node.value = 'external edit';
  const owner = guard.control(
    { type: 'click', isTrusted: change !== 'synthetic', target: f.other },
    bar.ctx,
  );
  if (change === 'edited' || change === 'synthetic') {
    assert.equal(owner, null);
    assert.equal(f.calls.translation, 1);
  } else if (change === 'undo') {
    await undo(owner);
    assert.equal(f.node.value, 'abcdef');
    assert.equal(f.calls.translation, 1);
  } else if (change === 'late-old') {
    const next = guard.control({ type: 'click', isTrusted: true, target: f.other }, bar.ctx);
    assert(next);
    await bar.onTargetLanguageChange('fr', owner);
    assert.equal(f.calls.translation, 1);
    await bar.onTargetLanguageChange('de', next);
    assert.equal(f.calls.translation, 2);
  } else {
    await bar.onTargetLanguageChange('fr', owner);
    assert.equal(f.calls.translation, 2);
    assert.equal(f.node.value, 'translated');
  }
  results.push({
    name: 'original-L2-owned-control-' + change,
    pass: true,
    requests: f.calls.translation,
  });
}
for (const mode of ['success', 'failed', 'late-edited']) {
  let commitCalls = 0,
    commitInput,
    releaseCommit,
    signalCommit;
  const committing = new Promise((resolve) => {
    signalCommit = resolve;
  });
  const f = fixture({
    guarded: {
      ...guarded,
      transport: {
        begin: async (input) => ({
          operationId: input.operationId,
          generation: 1,
          service: 'google',
          targetLanguages: [input.requestedTargetLanguage, 'en'],
        }),
        fetch: async () => {
          throw Error('explicit original yl port is used');
        },
        cancel: async () => true,
        commitTarget: async (input) => {
          commitCalls++;
          commitInput = input;
          signalCommit();
          if (mode === 'failed') throw Error('synthetic persistence failure');
          if (mode === 'late-edited')
            await new Promise((resolve) => {
              releaseCommit = resolve;
            });
          return { ...input, baseRevision: 1, previousRevision: 1, revision: 2 };
        },
      },
    },
  });
  let bar,
    cacheInvalidations = 0,
    generalStorage = 0;
  vm.runInContext(patchedFunctions.mw + ';' + patchedFunctions.pw, f.sandbox);
  Object.assign(f.sandbox, {
    fKe: () => true,
    HO: (value) => {
      bar = value;
    },
    VO() {},
    Kge() {},
    sme() {},
    Ht: async () => {
      generalStorage++;
      return { inputTargetLanguage: 'en' };
    },
    mn: async () => {
      generalStorage++;
    },
    ia: () => {
      cacheInvalidations++;
    },
  });
  f.ctx.config.inputTargetLanguage = 'en';
  const initial = f.start();
  await f.started;
  f.finish();
  await initial;
  const guard = f.sandbox.__aibrowseInput;
  guard.bindBar(bar.ctx, f.other, [f.other]);
  f.documentCallbacks.get('pointerdown')({ type: 'pointerdown', isTrusted: true, target: f.other });
  f.documentCallbacks.get('focusout')({ type: 'focusout', isTrusted: true, target: f.node });
  f.document.activeElement = f.other;
  const owner = guard.control({ type: 'click', isTrusted: true, target: f.other }, bar.ctx);
  assert(owner);
  const retarget = bar.onTargetLanguageChange('fr', owner);
  await committing;
  if (mode === 'late-edited') {
    f.node.value = 'new user text';
    releaseCommit();
  }
  await retarget;
  assert.equal(commitCalls, 1);
  assert.equal(commitInput.operationId, 'input_2');
  assert.equal(commitInput.generation, 1);
  assert.equal(commitInput.targetLanguage, 'fr');
  assert.equal(generalStorage, 0);
  assert.equal(cacheInvalidations, mode === 'success' ? 1 : 0);
  assert.equal(f.ctx.config.inputTargetLanguage, mode === 'success' ? 'fr' : 'en');
  assert.equal(f.node.value, mode === 'late-edited' ? 'new user text' : 'translated');
  results.push({
    name: 'original-L2-target-preference-' + mode,
    pass: true,
    requests: f.calls.translation,
    commitCalls,
    generalStorage,
    cacheInvalidations,
  });
}
for (const action of ['undo', 'retarget', 'synthetic', 'late-new-target']) {
  const f = fixture({ guarded });
  let bar, undo, timer;
  vm.runInContext(patchedFunctions.mw + ';' + patchedFunctions.pw, f.sandbox);
  Object.assign(f.sandbox, {
    fKe: () => true,
    HO: (value) => {
      bar = value;
    },
    VO() {},
    Kge: (value) => {
      undo = value.onUndo;
    },
    Ht: async () => ({ inputTargetLanguage: 'en' }),
    mn: async () => {},
    sme() {},
  });
  const pending = f.start();
  await f.started;
  f.finish();
  await pending;
  const guard = f.sandbox.__aibrowseInput;
  guard.bindBar(bar.ctx, f.other, [f.other]);
  f.documentCallbacks.get('pointerdown')({ type: 'pointerdown', isTrusted: true, target: f.other });
  f.documentCallbacks.get('focusout')({ type: 'focusout', isTrusted: true, target: f.node });
  f.document.activeElement = f.other;
  const payload = {
    type: 'click',
    isTrusted: action !== 'synthetic',
    target: f.other,
    stopPropagation() {},
  };
  Object.assign(f.sandbox, {
    i: bar.ctx,
    Cg: { onUndo: undo },
    gu: false,
    OO() {},
    BYe() {
      f.sandbox.Cg = null;
    },
    e: { ctx: bar.ctx, menu: { classList: { remove() {} } }, menuSearchInput: { value: '' } },
    r: 'fr',
    v2: 'en',
    T2() {},
    dw: bar.onTargetLanguageChange,
    FO() {
      timer = undefined;
    },
    fr: null,
    RYe: 100,
    Wl: async () => {},
    setTimeout: (callback) => {
      timer = callback;
      return 1;
    },
  });
  vm.runInContext(
    `${patchedFunctions.YYe};var actualUndoClick=${undoClick};var actualTargetClick=${targetClick};`,
    f.sandbox,
  );
  if (action === 'undo') {
    f.sandbox.actualUndoClick(payload);
    for (let i = 0; i < 100 && f.node.value !== 'abcdef'; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.node.value, 'abcdef');
    assert.equal(f.calls.translation, 1);
  } else {
    f.sandbox.actualTargetClick(payload);
    if (action === 'synthetic') {
      assert.equal(timer, undefined);
      assert.equal(f.calls.translation, 1);
    } else if (action === 'late-new-target') {
      const old = timer;
      f.sandbox.r = 'de';
      f.sandbox.actualTargetClick({ ...payload });
      const next = timer;
      await old();
      assert.equal(f.calls.translation, 1);
      await next();
      assert.equal(f.calls.translation, 2);
    } else {
      assert.equal(typeof timer, 'function');
      await timer();
      assert.equal(f.calls.translation, 2);
    }
  }
  results.push({
    name: 'actual-HO-T2-YYe-L2-' + action,
    pass: true,
    requests: f.calls.translation,
  });
}
for (const trusted of [false, true]) {
  const f = fixture({ guarded });
  f.sandbox._he = () => ({ fixture: { type: 'command', command: 'translateInputBox' } });
  f.sandbox.khe = () => true;
  f.sandbox.B$e = () => {
    throw Error('input shortcut must not use public message');
  };
  vm.runInContext(patchedFunctions._$e + ';' + patchedFunctions.R$e, f.sandbox);
  f.sandbox._$e(f.ctx);
  f.documentCallbacks.get('keydown')({
    isTrusted: trusted,
    isComposing: false,
    repeat: false,
    preventDefault() {},
  });
  if (trusted) {
    await f.started;
    f.documentCallbacks.get('keydown')({
      isTrusted: true,
      isComposing: false,
      repeat: false,
      preventDefault() {},
    });
    f.finish();
    for (let i = 0; i < 100 && f.node.value !== 'translated'; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.node.value, 'translated');
    assert.equal(f.calls.translation, 1, 'busy shortcut must preserve the first operation');
  } else assert.equal(f.calls.translation, 0);
  results.push({
    name: 'original-shortcut-Cme-' + (trusted ? 'positive-and-busy-noop' : 'synthetic-negative'),
    pass: true,
    requests: f.calls.translation,
  });
}
for (const phase of ['focus', 'beforeinput', 'post-exec-await', 'select-reentry']) {
  const f = fixture({ guarded, selection: phase === 'beforeinput' });
  if (phase === 'focus')
    f.node.focus = () => {
      f.node.value = 'reentered';
    };
  if (phase === 'beforeinput')
    f.node.dispatchEvent = (event) => {
      if (event.type === 'beforeinput') f.node.value = 'reentered';
      return true;
    };
  if (phase === 'select-reentry')
    f.node.select = () => {
      f.node.selectionStart = 1;
      f.node.selectionEnd = 2;
    };
  if (phase === 'post-exec-await')
    f.delay((ms) => {
      if (ms === 20) f.node.value = 'reentered';
    });
  const pending = f.start();
  await f.started;
  f.finish();
  await pending.catch(() => {});
  assert.equal(f.node.value, phase === 'select-reentry' ? 'abcdef' : 'reentered', phase);
  assert.equal(f.calls.exec, phase === 'post-exec-await' ? 1 : 0, phase);
  results.push({ name: phase, pass: true, requests: f.calls.translation, edits: f.calls.exec });
}
{
  const calls = [];
  const f = fixture({
    guarded: {
      ...guarded,
      transport: {
        begin: async (x) => ({ ...x, generation: 1, service: 'google', targetLanguages: ['en'] }),
        fetch: async (x) => {
          calls.push(x);
          return 'response';
        },
        cancel: async () => true,
      },
    },
  });
  f.sandbox.A5 = {};
  f.sandbox.vp = {
    google: {
      class: class {
        constructor(_a, _b, options) {
          this.translationOptions = options;
        }
        async init() {}
      },
    },
  };
  vm.runInContext(
    patchedFunctions.Pze + ';var request=({' + patchedRequest + '}).request;',
    f.sandbox,
  );
  const guard = f.sandbox.__aibrowseInput;
  const make = (ctx) =>
    f.sandbox.Pze({
      ctx,
      isProUser: false,
      userToken: null,
      configHash: 'same',
      sentences: [],
      serviceConfig: {},
      translationService: 'google',
    });
  const first = guard.begin({ isTrusted: true }, f.ctx, f.node).ctx;
  first.usageScene = 'input';
  const old = await make(first);
  await guard.prepare(first, 'en');
  assert.equal(await f.sandbox.request.call(old, { fixed: true }), 'response');
  const second = guard.begin({ isTrusted: true }, f.ctx, f.node).ctx;
  second.usageScene = 'input';
  const next = await make(second);
  assert.notEqual(old, next);
  await guard.prepare(second, 'en');
  await assert.rejects(() => f.sandbox.request.call(old, { late: true }));
  assert.equal(await f.sandbox.request.call(next, { fixed: true }), 'response');
  assert.deepEqual(
    calls.map((x) => x.operationId),
    ['input_1', 'input_2'],
  );
  results.push({
    name: 'original-Pze-Bt-distinct-private-ticket-and-late-old-rejected',
    pass: true,
    requests: calls.length,
  });
}
fs.writeFileSync(
  process.argv[4],
  JSON.stringify(
    {
      status: 'PASS_LIMITED_ORIGINAL_INPUT_GUARD',
      sourceSha: createHash('sha256').update(source).digest('hex'),
      candidateSha: createHash('sha256').update(patched).digest('hex'),
      guardSha: createHash('sha256')
        .update(fs.readFileSync('src/main/translation/client-input-guard.ts'))
        .digest('hex'),
      controlCallbackSha: Object.fromEntries(
        Object.entries({ undoClick, targetClick }).map(([name, text]) => [
          name,
          createHash('sha256').update(text).digest('hex'),
        ]),
      ),
      results,
      native: 'NOT RUN',
      externalRequests: 0,
      limitations: [
        'DOM/execCommand and trusted-event brands are synthetic; contentEditable writes are not qualified.',
      ],
    },
    null,
    2,
  ) + '\n',
);
console.log(JSON.stringify({ pass: true, cases: results.length, native: 'NOT RUN' }));

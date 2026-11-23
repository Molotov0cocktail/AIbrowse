import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { URL } from 'node:url';
import ts from 'typescript';
import {
  evaluateSideTextUi,
  evaluateSideTextInputPartial,
  SIDE_TEXT_CHECKS,
  SIDE_TEXT_INPUT_PARTIAL_CHECKS,
} from './side-text-ui-result.mjs';

test('CDP 不可信 compositionend 不能被判为完整输入法通过', () => {
  const report = {
    scenario: 'input',
    completed: true,
    willQuit: true,
    error: null,
    checks: Object.fromEntries(
      [
        'ordinaryEntry',
        'providerConfigured',
        'originalSide',
        'nativeOwnedView',
        'boundsAndNoOverlap',
        'singleInstance',
        'closedDestroyed',
        'noNativeExtension',
        ...SIDE_TEXT_CHECKS.input,
      ].map((key) => [key, true]),
    ),
    events: [
      { type: 'input', trusted: true },
      { type: 'compositionstart', trusted: true },
      { type: 'keydown', key: 'Enter', trusted: true, composing: true },
      { type: 'compositionend', trusted: false },
      { type: 'keydown', key: 'Enter', trusted: true, composing: false },
    ],
    imeFocus: { after: true },
    imeEnd: { source: 'CDP Input.insertText', trusted: false, physicalOsIme: false },
    imeValue: '合成输入',
    textCompletions: [
      ['enter', 'A green bicycle waits near the library.'],
      ['ime', '合成输入'],
    ].map(([kind, text], index) => ({
      kind,
      input: text,
      rendered: '合成译文 zh-CN ' + text,
      call: {
        service: 'aibrowse-model',
        targetLanguage: 'zh-CN',
        generation: index + 1,
        paragraphs: [{ id: 'p0', text }],
      },
    })),
    clicks: [{ actual: { trusted: true, expected: true } }],
    network: { denied: 0 },
    freeCalls: [],
  };
  assert.equal(
    evaluateSideTextUi(
      report,
      { exitCode: 0, forced: false },
      true,
      { requests: 3, providerCalls: 2, rejected: 0 },
      'input',
    ),
    false,
  );
});
const execution = { exitCode: 0, forced: false },
  accounting = { requests: 3, providerCalls: 1, rejected: 0 };
for (const scenario of Object.keys(SIDE_TEXT_CHECKS).filter((name) => name !== 'input'))
  test('扩展场景拒绝缺门/伪事件/超预算 ' + scenario, () => {
    const report = {
      scenario,
      completed: true,
      willQuit: true,
      error: null,
      checks: Object.fromEntries(
        [
          'ordinaryEntry',
          'providerConfigured',
          'originalSide',
          'nativeOwnedView',
          'boundsAndNoOverlap',
          'singleInstance',
          'closedDestroyed',
          'noNativeExtension',
          ...SIDE_TEXT_CHECKS[scenario],
        ].map((x) => [x, true]),
      ),
      events: [
        { type: 'input', trusted: true },
        { type: 'compositionstart', trusted: true },
        { type: 'keydown', trusted: true, key: 'Enter', composing: true },
        { type: 'compositionend', trusted: false },
        { type: 'keydown', trusted: true, key: 'Enter', composing: false },
      ],
      imeFocus: { before: false, after: true },
      imeEnd: { source: 'CDP Input.insertText', trusted: false, physicalOsIme: false },
      clicks: [{ actual: { trusted: true, expected: true } }],
      network: { denied: 0 },
      freeCalls: [],
      imeValue: '合成输入',
      textCompletions: [
        {
          kind: scenario === 'paste' ? 'paste' : 'enter',
          input: 'A green bicycle waits near the library.',
          rendered: '合成译文 zh-CN A green bicycle waits near the library.',
          call: {
            service: 'aibrowse-model',
            targetLanguage: 'zh-CN',
            generation: 1,
            paragraphs: [{ id: 'p0', text: 'A green bicycle waits near the library.' }],
          },
        },
      ],
    };
    assert(evaluateSideTextUi(report, execution, true, accounting, scenario));
    if (scenario === 'paste') {
      assert(
        !evaluateSideTextUi(
          { ...report, textCompletions: [] },
          execution,
          true,
          accounting,
          scenario,
        ),
      );
      assert(
        !evaluateSideTextUi(
          {
            ...report,
            textCompletions: [{ ...report.textCompletions[0], rendered: '错误合成结果' }],
          },
          execution,
          true,
          accounting,
          scenario,
        ),
      );
      assert(
        !evaluateSideTextUi(
          {
            ...report,
            textCompletions: [
              {
                ...report.textCompletions[0],
                call: {
                  ...report.textCompletions[0].call,
                  paragraphs: [{ id: 'p0', text: '其它输入' }],
                },
              },
            ],
          },
          execution,
          true,
          accounting,
          scenario,
        ),
      );
    }
    for (const key of SIDE_TEXT_CHECKS[scenario])
      assert(
        !evaluateSideTextUi(
          { ...report, checks: { ...report.checks, [key]: false } },
          execution,
          true,
          accounting,
          scenario,
        ),
      );
    assert(
      !evaluateSideTextUi(
        { ...report, events: [{ type: 'input', trusted: false }] },
        execution,
        true,
        accounting,
        scenario,
      ),
    );
    assert(
      !evaluateSideTextUi(report, execution, true, { ...accounting, providerCalls: 21 }, scenario),
    );
    assert(!evaluateSideTextUi(report, execution, false, accounting, scenario));
  });

function partialFixture() {
  const node = { node: 1, current: true, connected: true };
  return {
    scenario: 'input',
    completed: true,
    willQuit: true,
    error: null,
    checks: Object.fromEntries(
      [
        'ordinaryEntry',
        'providerConfigured',
        'originalSide',
        'nativeOwnedView',
        'boundsAndNoOverlap',
        'singleInstance',
        'closedDestroyed',
        'noNativeExtension',
        ...SIDE_TEXT_INPUT_PARTIAL_CHECKS,
      ].map((key) => [key, true]),
    ),
    events: [
      { ...node, type: 'input', trusted: true, length: 39 },
      { ...node, type: 'keydown', key: 'Enter', trusted: true, composing: false },
      { ...node, type: 'compositionstart', trusted: true },
      { ...node, type: 'input', trusted: true, composing: true, length: 2 },
      { ...node, type: 'keydown', key: 'Enter', trusted: true, composing: true },
      { ...node, type: 'input', trusted: true, composing: true, length: 4 },
    ],
    imeFocus: { after: true },
    imeValue: '合成输入',
    imeEvidence: {
      kind: 'CDP_COMPOSITION_PARTIAL',
      physicalOsIme: false,
      fullInput: 'NOT_PROVEN',
      endDelivery: 'NOT_OBSERVED',
      boundedObservationMs: 500,
      eventStart: 2,
      eventEnd: 6,
      callsBefore: 1,
      callsAfterConfirm: 1,
      callsAfterCommit: 1,
    },
    textCompletions: [
      {
        kind: 'enter',
        input: 'A green bicycle waits near the library.',
        rendered: '合成译文 zh-CN A green bicycle waits near the library.',
        call: {
          service: 'aibrowse-model',
          targetLanguage: 'zh-CN',
          generation: 1,
          paragraphs: [{ id: 'p0', text: 'A green bicycle waits near the library.' }],
        },
      },
    ],
    clicks: [{ actual: { trusted: true, expected: true } }],
    network: { denied: 0 },
    freeCalls: [],
  };
}
test('CDP 部分证据独立判定且不升级完整输入门', () => {
  const report = partialFixture();
  assert.equal(evaluateSideTextInputPartial(report, execution, true, accounting), true);
  assert.equal(evaluateSideTextUi(report, execution, true, accounting, 'input'), false);
  for (const mutate of [
    (r) => {
      r.imeEvidence.physicalOsIme = true;
    },
    (r) => {
      r.imeEvidence.fullInput = 'PASS';
    },
    (r) => {
      r.imeEvidence.endDelivery = 'REJECTED_NATIVE';
    },
    (r) => {
      r.imeEvidence.boundedObservationMs = 0;
    },
    (r) => {
      r.imeEvidence.callsAfterConfirm++;
    },
    (r) => {
      r.imeEvidence.callsAfterCommit++;
    },
    (r) => {
      r.imeEvidence.eventEnd--;
    },
    (r) => {
      r.imeEvidence.eventStart = 4;
    },
    (r) => {
      r.events[4].composing = false;
    },
    (r) => {
      r.events[4].trusted = false;
    },
    (r) => {
      [r.events[2], r.events[4]] = [r.events[4], r.events[2]];
    },
    (r) => {
      [r.events[4], r.events[5]] = [r.events[5], r.events[4]];
    },
    (r) => {
      r.events[5].node = 2;
    },
    (r) => {
      r.events[5].current = false;
    },
    (r) => {
      r.events[5].connected = false;
    },
    (r) => {
      r.events[5].length = 2;
    },
    (r) => {
      r.imeValue = '合成';
    },
    (r) => {
      r.imeFocus.after = false;
    },
    (r) => {
      r.textCompletions = [];
    },
    (r) => {
      r.completed = false;
    },
    (r) => {
      r.error = '历史采集失败';
    },
    ...SIDE_TEXT_INPUT_PARTIAL_CHECKS.map((key) => (r) => {
      r.checks[key] = false;
    }),
  ]) {
    const changed = globalThis.structuredClone(report);
    mutate(changed);
    assert.equal(
      evaluateSideTextInputPartial(changed, execution, true, accounting),
      false,
      String(mutate),
    );
  }
  for (const trusted of [true, false]) {
    const changed = globalThis.structuredClone(report);
    changed.events.push({ type: 'compositionend', trusted });
    changed.imeEvidence.eventEnd++;
    assert.equal(evaluateSideTextInputPartial(changed, execution, true, accounting), false);
  }
  assert.equal(evaluateSideTextInputPartial(report, execution, false, accounting), false);
  assert.equal(
    evaluateSideTextInputPartial(report, { exitCode: 1, forced: false }, true, accounting),
    false,
  );
});

const sha = (source) => createHash('sha256').update(source).digest('hex');
function readFunctions(source, names, kind = ts.ScriptKind.TS) {
  const ast = ts.createSourceFile('qualified-source', source, ts.ScriptTarget.Latest, true, kind);
  const functions = {};
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
      assert.equal(functions[node.name.text], undefined);
      functions[node.name.text] = node.getText(ast).replace(/^export /, '');
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.deepEqual(Object.keys(functions).sort(), [...names].sort());
  return functions;
}
const preloadSource = fs.readFileSync('src/preload/translation-ui.ts', 'utf8');
const policySource = fs.readFileSync('src/main/translation/ui-glossary-policy.ts', 'utf8');
const patchSource = fs.readFileSync('src/main/translation/side-client-patch.ts', 'utf8');
const originalSource = fs.readFileSync(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/side-panel.js',
  ),
  'utf8',
);
assert.equal(
  sha(originalSource),
  '8dda902b668dc3f0635159ef1dae626a5a9ef15135f2136a85b80a5258df66da',
);
const original = readFunctions(originalSource, ['wX', 'CX'], ts.ScriptKind.JS);
const patchModule = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(patchSource, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText,
  { module: patchModule, exports: patchModule.exports, require: createRequire(import.meta.url) },
);
const patched = readFunctions(
  patchModule.exports.patchSideClient(originalSource),
  ['wX', 'CX'],
  ts.ScriptKind.JS,
);
const preloadAst = ts.createSourceFile('preload.ts', preloadSource, ts.ScriptTarget.Latest, true);
const mainBlock = preloadAst.statements.find(
  (node) =>
    ts.isIfStatement(node) &&
    node.thenStatement.getText(preloadAst).includes('const blockTextInput ='),
)?.thenStatement;
assert(mainBlock && ts.isBlock(mainBlock));
const first = mainBlock.statements.findIndex((node) =>
  node.getText(preloadAst).startsWith('const sideInput ='),
);
const last = mainBlock.statements.findIndex((node) =>
  node.getText(preloadAst).includes('window.addEventListener(type, blockTextInput, true)'),
);
assert(first >= 0 && last > first);
const preloadFragment = ts.transpileModule(
  [
    ...Object.values(readFunctions(preloadSource, ['translationUiKind', 'allowsSideTextInput'])),
    ...Object.values(readFunctions(policySource, ['isTermsRoute', 'allowsTermsTextInput'])),
    ...mainBlock.statements.slice(first, last + 1).map((node) => node.getText(preloadAst)),
  ].join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;
const collector = readFunctions(
  fs.readFileSync('tools/translation-qualification/side-text-ui-harness.cjs', 'utf8'),
  ['observeSideTextInput'],
  ts.ScriptKind.JS,
).observeSideTextInput;

async function mountComposition({ guard = true, fixed = true } = {}) {
  // Event brands, DOM propagation and hooks are explicit models; no browser event is synthesized.
  class Element {}
  class Input extends Element {}
  class Textarea extends Element {
    tagName = 'TEXTAREA';
    value = '合成输入';
    isConnected = true;
    inMain = true;
    listeners = new Map();
    closest(selector) {
      return selector === '.translate-main' && this.inMain ? {} : null;
    }
    addEventListener(type, handler) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), handler]);
    }
    removeEventListener(type, handler) {
      this.listeners.set(
        type,
        (this.listeners.get(type) ?? []).filter((value) => value !== handler),
      );
    }
  }
  const windowListeners = new Map(),
    refs = [],
    effects = [],
    observed = [],
    submitted = [],
    gestures = [];
  const textarea = new Textarea();
  const document = {
    activeElement: textarea,
    current: textarea,
    querySelector() {
      return this.current;
    },
  };
  let blocked = 0;
  const window = {
    location: { href: 'aibrowse-translation-ui://client/side-panel.html' },
    addEventListener(type, handler, capture) {
      assert.equal(capture, true);
      windowListeners.set(type, [...(windowListeners.get(type) ?? []), handler]);
    },
  };
  const context = vm.createContext({
    URL,
    window,
    document,
    HTMLElement: Element,
    HTMLInputElement: Input,
    HTMLTextAreaElement: Textarea,
    kind: 'side-panel',
    port: { gesture: (trusted) => gestures.push(trusted) },
    report: () => blocked++,
    console: {
      log(message) {
        assert(message.startsWith('side-text-event:'));
        observed.push(JSON.parse(message.slice('side-text-event:'.length)));
      },
    },
    Ie: () => ({ t: (key) => key }),
    AJ: () => ({ isRemoveNewLine: false, setRemoveNewLine() {} }),
    he: (current) => {
      const ref = { current };
      refs.push(ref);
      return ref;
    },
    $: (value) => [value, () => {}],
    je: (callback) => callback,
    ao: (callback) => callback,
    le: (effect) => effects.push(effect),
    f: (type, props) => ({ type, props }),
    ka: 'ka',
    vX: 'vX',
    PAe: 'PAe',
    _v: '_v',
    rq: 'rq',
    eq: 'eq',
    d7: () => ['en', 'zh-CN'],
    V1: (_services, languages) => languages,
    ge() {},
    ze: { local: { set: async () => true } },
    Ft: async () => 'auto',
  });
  if (guard) vm.runInContext(preloadFragment, context);
  vm.runInContext(collector + '\nobserveSideTextInput();', context);
  vm.runInContext(Object.values(fixed ? patched : original).join('\n'), context);
  context.wX({
    ctx: {
      config: { interfaceLanguage: 'zh-CN', targetLanguage: 'zh-CN' },
      targetLanguage: 'zh-CN',
    },
    selectServices: [],
    groupServiceItems: [],
    serviceItems: [],
    resultsRef: { current: [] },
    onTranslate: (...args) => submitted.push(args),
    onClearResults() {},
    assistantItems: [],
    glossaryItems: [],
  });
  refs[0].current = ['zh-CN'];
  refs[1].current = ['google'];
  refs[4].current = textarea;
  const effect = effects.find((value) =>
    String(value).includes('addEventListener("compositionstart"'),
  );
  assert(effect);
  const cleanup = effect();
  await Promise.resolve();
  function dispatch(type, fields = {}, target = textarea) {
    let stopped = false;
    const event = {
      type,
      target,
      isTrusted: true,
      isComposing: false,
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      shiftKey: false,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        stopped = true;
      },
      ...fields,
    };
    for (const handler of [
      ...(windowListeners.get(type) ?? []),
      ...(target.listeners.get(type) ?? []),
    ]) {
      if (stopped) break;
      handler(event);
    }
    return { stopped, prevented: event.defaultPrevented };
  }
  return {
    dispatch,
    observed,
    submitted,
    gestures,
    textarea,
    Textarea,
    document,
    window,
    blocked: () => blocked,
    cleanup: () => {
      cleanup();
      assert([...textarea.listeners.values()].every((handlers) => handlers.length === 0));
    },
  };
}

test('实际 preload 先拦不可信 end；后加窗口和原 wX 均收不到，组合态不释放', async (t) => {
  const model = await mountComposition();
  model.dispatch('compositionstart');
  model.dispatch('keydown', { isComposing: true });
  assert.equal(model.submitted.length, 0);
  const end = model.dispatch('compositionend', { isTrusted: false });
  assert.deepEqual(end, { stopped: true, prevented: true });
  assert.equal(model.blocked(), 1);
  assert.equal(model.observed.filter((event) => event.type === 'compositionend').length, 0);
  model.dispatch('keydown');
  assert.equal(model.submitted.length, 0);
  // A separately modeled trusted end reaches the actual original closure and permits the next Enter.
  assert.deepEqual(model.dispatch('compositionend'), { stopped: false, prevented: false });
  model.dispatch('keydown');
  assert.equal(model.submitted.length, 1);
  assert.equal(model.submitted[0][3], '合成输入');
  model.cleanup();
  t.diagnostic(
    JSON.stringify({
      evidence: '实际原函数与实际preload组合；DOM/事件品牌/hooks为模型',
      originalAssetSha256: sha(originalSource),
      originalWxSha256: sha(original.wX),
      patchedWxSha256: sha(patched.wX),
      preloadSha256: sha(preloadSource),
      preloadFragmentSha256: sha(preloadFragment),
      patchSha256: sha(patchSource),
      physicalOsIme: 'NOT_PROVEN',
      networkCalls: 0,
      providerCalls: 0,
    }),
  );
});
test('实际 trusted end → Shift Enter 不提交 → 后继 Enter 恰好提交一次原值', async () => {
  const model = await mountComposition();
  model.dispatch('compositionstart');
  model.dispatch('keydown', { isComposing: true });
  assert.equal(model.submitted.length, 0);
  model.dispatch('compositionend');
  model.dispatch('keydown', { shiftKey: true });
  assert.equal(model.submitted.length, 0);
  assert.deepEqual(model.dispatch('keydown'), { stopped: false, prevented: true });
  assert.equal(model.submitted.length, 1);
  assert.equal(model.submitted[0][3], '合成输入');
  assert.equal(model.blocked(), 0);
  model.cleanup();
});
test('无 preload 对照会接收不可信 end；原未修复 wX 会在组合 Enter 提交', async () => {
  const withoutPreload = await mountComposition({ guard: false });
  withoutPreload.dispatch('compositionstart');
  withoutPreload.dispatch('compositionend', { isTrusted: false });
  assert(
    withoutPreload.observed.some(
      (event) => event.type === 'compositionend' && event.trusted === false,
    ),
  );
  withoutPreload.dispatch('keydown');
  assert.equal(withoutPreload.submitted.length, 1);
  withoutPreload.cleanup();
  const old = await mountComposition({ fixed: false });
  old.dispatch('compositionstart');
  old.dispatch('keydown', { isComposing: true });
  assert.equal(old.submitted.length, 1);
  old.cleanup();
});
test('collector 不丢非可信 input 且跟随 textarea 替换，不把旧节点当当前节点', async () => {
  const model = await mountComposition();
  model.dispatch('input', { isTrusted: false });
  const first = model.observed.at(-1);
  assert.equal(first.trusted, false);
  assert.equal(first.node, 1);
  const replacement = new model.Textarea();
  model.document.current = replacement;
  model.document.activeElement = replacement;
  model.textarea.isConnected = false;
  model.dispatch('input', {}, replacement);
  assert.equal(model.observed.at(-1).node, 2);
  assert.equal(model.observed.at(-1).current, true);
  model.dispatch('input');
  assert.equal(model.observed.at(-1).node, 1);
  assert.equal(model.observed.at(-1).current, false);
  assert.equal(model.observed.at(-1).connected, false);
  model.cleanup();
});

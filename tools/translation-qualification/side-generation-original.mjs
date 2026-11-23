// Execute pinned original functions without native UI, network, Provider, or user data.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';

const raw = fs.readFileSync(path.join(process.argv[2], 'side-panel.js'), 'utf8');
const compiled = await build({
  entryPoints: ['src/main/translation/side-client-patch.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
});
const module = { exports: {} };
vm.runInNewContext(compiled.outputFiles[0].text, {
  module,
  exports: module.exports,
  require: createRequire(import.meta.url),
});
const patched = module.exports.patchSideClient(raw);
assert.throws(() => module.exports.patchSideClient(raw + ' '), /身份/);
function extract(source) {
  const ast = ts.createSourceFile('side.js', source, 99, true, 1);
  const functions = {};
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node)) functions[node.name.text] = node.getText(ast);
    if (
      ts.isBinaryExpression(node) &&
      ts.isIdentifier(node.left) &&
      node.left.text === 'wt' &&
      ts.isClassExpression(node.right)
    )
      functions.wt = node.right.getText(ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return functions;
}
const original = extract(raw),
  fixed = extract(patched);
const events = [],
  begins = [],
  lifecycle = [];
let speechCancels = 0;
let settleLateFetch;
const context = vm.createContext({
  addEventListener: (name, handler) => lifecycle.push({ name, handler }),
  speechSynthesis: { cancel: () => speechCancels++ },
  Ee: async (_address, payload) => {
    events.push(payload);
    if (payload.method === 'sideTextBegin') return new Promise((resolve) => begins.push(resolve));
    if (payload.method === 'sideTextFetch') {
      if (payload.data.request.marker === 'late-response') {
        return new Promise((resolve) => {
          settleLateFetch = resolve;
        });
      }
      return { text: ['离线译文'] };
    }
    return true;
  },
});
const bridge = patched.slice(
  patched.indexOf('const __aibrowseSideTickets='),
  patched.indexOf('function VAe()'),
);
vm.runInContext(bridge + ['VAe', 'OX'].map((name) => fixed[name]).join('\n'), context);
const tracker = context.VAe();
const data = {
  sourceLanguage: 'auto',
  services: ['google', 'bing'],
  targetLanguages: ['en', 'zh-CN'],
};
const oldGeneration = tracker.beginGeneration(data);
const old = tracker.startRequest({
  generation: oldGeneration,
  service: 'google',
  targetLang: 'en',
  requestOptions: {},
});
const newGeneration = tracker.beginGeneration(data);
const current = tracker.startRequest({
  generation: newGeneration,
  service: 'google',
  targetLang: 'en',
  requestOptions: {},
});
begins[1]({ generation: 22 });
await context.__aibrowseSideFetch(current.__aibrowseSideTicket, 'google', { marker: 'new' });
begins[0]({ generation: 11 });
await new Promise((resolve) => setImmediate(resolve));
assert(events.some((event) => event.method === 'sideTextCancel' && event.data.generation === 11));
await assert.rejects(
  context.__aibrowseSideFetch(old.__aibrowseSideTicket, 'google', { marker: 'old' }),
  /失效/,
);
assert.equal(events.filter((event) => event.method === 'sideTextFetch').length, 1);
assert.equal(events.find((event) => event.method === 'sideTextFetch').data.generation, 22);
assert(!tracker.isCurrent(old));
assert(tracker.isCurrent(current));

// Original m7 still produces the four service/target combinations and preserves its ctx ticket.
context.calls = [];
vm.runInContext(
  fixed.m7 +
    '\nasync function Cv(ctx,request){calls.push({ctx,request});return {sentences:[{text:"离线译文"}]}};class ce extends Error {}',
  context,
);
await context.m7({
  ctx: { __aibrowseSideTicket: current.__aibrowseSideTicket },
  text: 'synthetic',
  sourceLang: 'auto',
  services: data.services,
  targetLangs: data.targetLanguages,
  callback() {},
  requestOptions: {},
  metaResolvers: { getAppliedGlossaries: () => [], getAppliedAssistant: () => undefined },
});
assert.equal(context.calls.length, 4);
assert(
  context.calls.every((call) => call.ctx.__aibrowseSideTicket === current.__aibrowseSideTicket),
);

// Actual Cv/g7 copy the ticket, and the original factory must not reuse a cached translator.
const flow = vm.createContext({ ticket: current.__aibrowseSideTicket, calls: [] });
vm.runInContext(
  ['Cv', 'g7', 'vwe'].map((name) => fixed[name]).join('\n') +
    `
const ywe=x=>x,vJ=async()=>undefined,Twe=async()=>undefined,bwe=()=>undefined,fwe=()=>false,Rs=x=>x,pwe=()=>({}),mwe=()=>null,hwe=x=>x;
async function $r(request,ctx){calls.push(ctx);return {sentences:[]}}
`,
  flow,
);
await vm.runInContext(
  `Cv({__aibrowseSideTicket:ticket,config:{},state:{},rule:{}},{textList:['one\\ntwo'],from:'auto',to:'en',service:'google',usageScene:'text_side',useContextTerms:false})`,
  flow,
);
assert.equal(flow.calls[0].__aibrowseSideTicket, current.__aibrowseSideTicket);
context.factoryTicket = current.__aibrowseSideTicket;
vm.runInContext(
  `const wt=${fixed.wt};const Tv={cached:{old:true}},Qd={google:{class:class extends wt{async init(){}}}};const rB=()=>{};${fixed.$9e}`,
  context,
);
const instance = await vm.runInContext(
  `$9e({ctx:{__aibrowseSideTicket:factoryTicket,config:{translationGeneralConfig:{}},rule:{}},configHash:'cached',serviceConfig:{},translationService:'google'})`,
  context,
);
assert.equal(instance.translationOptions.__aibrowseSideTicket, current.__aibrowseSideTicket);
await instance.request({ marker: 'factory' });
assert.equal(events.at(-1).data.generation, 22);
const lateFetch = instance.request({ marker: 'late-response' });
await new Promise((resolve) => setImmediate(resolve));
assert.equal(typeof settleLateFetch, 'function');
tracker.invalidate();
settleLateFetch({ text: ['不得交付的旧译文'] });
await assert.rejects(lateFetch, /失效/);
await assert.rejects(instance.request({ marker: 'after-clear' }), /失效/);
assert(speechCancels >= 2);
for (const item of lifecycle) item.handler();

// Discriminating red/green: the old factory reuses an unrelated cached instance.
const red = vm.createContext({});
vm.runInContext('const Tv={cached:{old:true}};' + original.$9e, red);
assert.equal(
  (await vm.runInContext(`$9e({ctx:{__aibrowseSideTicket:{}},configHash:'cached'})`, red)).old,
  true,
);

for (const [functions, isPatched] of [
  [original, false],
  [fixed, true],
]) {
  const detectionCalls = [];
  const detection = vm.createContext({ calls: detectionCalls });
  vm.runInContext(
    functions.Ft +
      `
const R={debug(){}},VTe=x=>x,xr=()=> 'auto',$e=()=>false,Fn=()=>false,SO=[];
const GTe=()=> 'auto';async function hh(kind){calls.push(kind);return 'auto'};async function Vm(){calls.push('server');return [{lang:'fr'}]}
`,
    detection,
  );
  const result = await detection.Ft({
    text: 'synthetic input',
    ignorePageLang: true,
    serverDetect: true,
  });
  assert.equal(result, isPatched ? 'auto' : 'fr');
  assert.equal(detectionCalls.includes('google-model'), !isPatched);
  assert.equal(detectionCalls.includes('server'), !isPatched);
  if (isPatched) assert.deepEqual(detectionCalls, ['locale-chinese', 'js-lib']);
  const render = vm.createContext({});
  vm.runInContext(
    functions._X +
      `
const Ie=()=>({t:x=>x}),wJ=()=>[],Ii={createHTML:x=>x},_Ae=()=> 'retry',LX=()=>null,f=(type,props)=>({type,props}),tq='retry';
`,
    render,
  );
  const literal = '<img src=x onerror=alert(1)>';
  const rendered = render._X({ ctx: {}, error: { uiConfig: () => ({ errMsg: literal }) } });
  const props = rendered.props.children[0].props;
  if (isPatched) {
    assert.equal(props.children, literal);
    assert(!('dangerouslySetInnerHTML' in props));
  } else assert.equal(props.dangerouslySetInnerHTML.__html, literal);
}
// Actual m7 resolves selection metadata before actual Cv; all unsupported selections must use
// its original catch callback, before glossary expansion or translator dispatch can occur.
const selectionFacts = [];
for (const [name, options, replay, resolved, blocked] of [
  ['empty', {}, undefined, [], false],
  ['empty-explicit', { aiAssistantId: '', glossaryIds: [] }, undefined, [], false],
  ['null-default', { aiAssistantId: null, glossaryIds: [] }, undefined, [], false],
  ['glossary-id', { glossaryIds: ['synthetic-term'] }, undefined, [], true],
  ['assistant-id', { aiAssistantId: 'synthetic-assistant' }, undefined, [], true],
  ['unknown-assistant', { aiAssistantId: 'synthetic-unknown' }, undefined, [], true],
  ['replay-glossary', {}, { glossaryIds: ['synthetic-term'] }, [], true],
  ['replay-assistant', {}, { aiAssistantId: 'synthetic-assistant' }, [], true],
  ['resolved-glossary', {}, undefined, [{ id: 'synthetic-term' }], true],
]) {
  for (const [functions, isPatched] of [
    [original, false],
    [fixed, true],
  ]) {
    const state = vm.createContext({ expansions: [], dispatches: [], results: [] });
    vm.runInContext(
      ['m7', 'Cv', 'vJ', 'Twe'].map((key) => functions[key]).join('\n') +
        `
class ce extends Error { constructor(code,message){super(message);this.code=code} }
const tp=async()=>[{id:'synthetic-assistant'}],pc=async()=>[],K2=async()=>false;
const ywe=x=>x,bwe=()=>undefined,fwe=()=>false,Rs=x=>x,R={warn(){}};
async function IT(_config,_to,ids){expansions.push(ids);return {'synthetic-term':[{k:'synthetic',v:'合成'}]}}
const jW=(a,b)=>a.concat(b);
async function g7(request){dispatches.push(request);return {sentences:[{text:'合成译文'}]}}
`,
      state,
    );
    await state.m7({
      ctx: { config: {}, state: {}, rule: {} },
      text: 'synthetic',
      sourceLang: 'auto',
      services: ['google'],
      targetLangs: ['en'],
      requestOptions: options,
      replaySnapshot: replay,
      metaResolvers: { getAppliedGlossaries: () => resolved, getAppliedAssistant: () => undefined },
      callback: (event) => state.results.push(event),
    });
    const terminal = state.results.filter((event) => !event.loading);
    assert.equal(terminal.length, 1);
    if (isPatched && blocked) {
      assert.equal(state.dispatches.length, 0, name);
      assert.equal(state.expansions.length, 0, name);
      assert.equal(terminal[0].error?.message, '侧栏文本翻译暂未接入手工术语库或AI助手', name);
      assert.equal(terminal[0].translateText, '');
    } else {
      assert.equal(state.dispatches.length, 1, name);
      assert.equal(terminal[0].error, undefined, name);
    }
    selectionFacts.push({
      name,
      patched: isPatched,
      blocked: !!terminal[0].error,
      expansions: state.expansions.length,
      dispatches: state.dispatches.length,
    });
  }
}
// Mount the actual original wX hook closures and dispatch into its registered listeners.
// This proves the handler boundary only; native Chromium IME remains a separate qualification.
const imeFacts = [];
for (const [functions, isPatched] of [
  [original, false],
  [fixed, true],
]) {
  for (const scenario of [
    'composing-flag',
    'ime-229',
    'composition-active',
    'composition-ended',
    'enter',
    'shift-enter',
    'paste',
  ]) {
    const refs = [],
      effects = [],
      timers = [],
      listeners = new Map(),
      submitted = [];
    let prevented = 0;
    const textarea = {
      value: 'synthetic IME sentence',
      addEventListener: (name, listener) => listeners.set(name, listener),
      removeEventListener: (name) => listeners.delete(name),
    };
    const mount = vm.createContext({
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
      V1: (_services, langs) => langs,
      ge: () => {},
      ze: { local: { set: async () => true } },
      Ft: async () => 'auto',
      setTimeout: (callback) => timers.push(callback),
    });
    vm.runInContext(functions.wX + '\n' + functions.CX, mount);
    mount.wX({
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
    const inputEffect = effects.find((effect) =>
      String(effect).includes('addEventListener("compositionstart"'),
    );
    assert(inputEffect);
    const cleanup = inputEffect();
    await Promise.resolve();
    if (scenario === 'composition-active' || scenario === 'composition-ended')
      listeners.get('compositionstart')();
    if (scenario === 'composition-ended') listeners.get('compositionend')({});
    if (scenario === 'paste') {
      listeners.get('paste')();
      await timers.shift()();
    } else
      listeners.get('keydown')({
        code: 'Enter',
        shiftKey: scenario === 'shift-enter',
        isComposing: scenario === 'composing-flag',
        keyCode: scenario === 'ime-229' ? 229 : 13,
        preventDefault: () => prevented++,
      });
    const composing = ['composing-flag', 'ime-229', 'composition-active'].includes(scenario);
    const expected = scenario === 'shift-enter' || (isPatched && composing) ? 0 : 1;
    assert.equal(submitted.length, expected, `${isPatched ? 'patched' : 'original'} ${scenario}`);
    if (isPatched && composing) assert.equal(prevented, 0);
    cleanup();
    assert.equal(listeners.size, 0);
    imeFacts.push({ scenario, patched: isPatched, submissions: submitted.length, prevented });
  }
}
console.log(
  JSON.stringify(
    {
      status: 'PASS_LIMITED_ORIGINAL_GENERATION',
      oldLateBeginCancelled: true,
      oldFetchRejected: true,
      lateResponseRejected: true,
      originalM7Calls: context.calls.length,
      originalCvG7Ticket: true,
      translatorCacheBypassed: true,
      clearCancelsSpeech: true,
      errorRedGreen: true,
      detectionRedGreen: true,
      unsupportedSelectionRedGreen: selectionFacts,
      originalWxImeRedGreen: imeFacts,
      scope: '离线原函数VM，无native/network/Provider；原分段完整链另见side-panel-original资格。',
    },
    null,
    2,
  ),
);

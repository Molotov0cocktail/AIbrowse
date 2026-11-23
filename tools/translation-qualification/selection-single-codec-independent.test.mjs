// Independent three-service delta review; common native-API model is an explicit substitute.
/* global process, AbortController */
import assert from 'node:assert/strict';
import path from 'node:path';
import { URL } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { setTimeout, clearTimeout } from 'node:timers';
import { test } from 'node:test';
import { build } from 'esbuild';
import ts from 'typescript';
import fixtureModel from './selection-icon-native-scope-fixture.cjs';

async function load(file) {
  const result = await build({
      entryPoints: [file],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    }),
    module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return module.exports;
}
const [
  scriptModule,
  assetsModule,
  guardModule,
  transportModule,
  protocolModule,
  selectionModule,
  termModule,
  glossaryModule,
] = await Promise.all([
  load('src/main/translation/client-script.ts'),
  load('src/main/translation/client-assets.ts'),
  load('src/main/translation/client-selection-guard.ts'),
  load('src/main/translation/client-selection-transport.ts'),
  load('src/main/translation/client-protocol.ts'),
  load('src/shared/types/translation-selection.ts'),
  load('src/shared/translation-glossary.ts'),
  load('src/main/translation/client-glossary-patch.ts'),
]);
const assets = assetsModule.readClientAssets(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
  ),
);
const prepared = scriptModule.buildClientScript(assets),
  ast = ts.createSourceFile('complete-client.js', prepared.script, 99, true, 1);
function one(root, accept) {
  const found = [],
    visit = (node) => {
      if (accept(node)) found.push(node);
      ts.forEachChild(node, visit);
    };
  visit(root);
  assert.equal(found.length, 1);
  return found[0];
}
const fn = (name) =>
  one(ast, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(ast);
const cls = (name) =>
  one(
    ast,
    (node) =>
      ts.isBinaryExpression(node) &&
      node.left.getText(ast) === name &&
      ts.isClassExpression(node.right),
  ).getText(ast);
const hook = one(ast, (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'l0e');
const loadHook = one(
  hook,
  (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'L',
).initializer.getText(ast);

async function setup({
  service = 'aibrowse-model',
  response = 'valid',
  mutateAfterRequest = false,
  abortAfterRequest = false,
  sourceText = 'same text',
} = {}) {
  const hostCalls = [],
    wire = [],
    cancellations = [],
    releases = [],
    errors = [],
    displayed = [],
    completed = [];
  const context = vm.createContext({
    setTimeout,
    clearTimeout,
    URL,
    AbortController,
    recordHost: (value) => hostCalls.push(JSON.parse(JSON.stringify(value))),
    recordWire: (value) => wire.push(JSON.parse(JSON.stringify(value))),
    recordCancel: (value) => cancellations.push(JSON.parse(JSON.stringify(value))),
    recordRelease: () => releases.push(true),
    recordDisplay: (value) => displayed.push(value),
    recordComplete: (value) => completed.push(value),
    recordError: (value) => errors.push(value),
    afterRequest: () => {},
  });
  vm.runInContext(
    `globalThis.module={exports:{createClientSelectionGuard:(${guardModule.createClientSelectionGuard.toString()})}}`,
    context,
  );
  const f = fixtureModel(context);
  f.guard.dispose();
  f.first.text = sourceText;
  f.select().range.finish = sourceText.length;
  Object.assign(context, {
    fixtureDocument: f.doc,
    inspectOriginal: (node) => ({ excluded: false, replacement: false, text: node.text }),
    generated: (node) => f.marked.add(node),
    revokeProjection() {},
    responseMode: response,
    serviceChoice: service,
  });
  vm.runInContext(
    `
const parseRefs=(${termModule.parseTranslationTermReferences.toString()});
const originalProtocol=(${protocolModule.createFixedClientProtocol.toString()})(parseRefs);
const protocol={...originalProtocol,parse:(service,approved,request)=>{recordWire({service,approved,request});return originalProtocol.parse(service,approved,request)}};
const selectionProtocol=(${selectionModule.createTranslationSelectionProtocol.toString()})();
let requestSerial=0,currentService=serviceChoice;
const transport=(${transportModule.createClientSelectionTransport.toString()})({protocol,selectionProtocol,isActive:()=>true,
 onServiceCommitted:()=>true,
 acquire:()=>({requestId:'selection-request-'+(++requestSerial),release(){recordRelease()}}),host:{
 beginSelection:async input=>({operationId:input.operationId,generation:1,service:currentService,targetLanguages:['zh-CN']}),
 commitSelectionService:async input=>{currentService=input.service;return {...input,baseRevision:1,previousRevision:1,revision:2,preferences:{inputTargetLanguage:'en',selectionService:input.service}}},
 cancelSelection:async input=>{recordCancel(input);return true},
 translate:async input=>{recordHost(input);await afterRequest();let translations=input.paragraphs.map(p=>({id:responseMode==='wrong-id'?'foreign':p.id,text:responseMode==='wrong-type'?42:responseMode==='too-long'?'X'.repeat(32769):'合成译文 '+p.text}));if(responseMode==='extra-output')translations.push({id:'foreign',text:'foreign'});if(responseMode==='empty-output')translations=[];return {ok:true,translations}}}});
const __aibrowseSelection=(${guardModule.createClientSelectionGuard.toString()})({document:fixtureDocument,
 life:{isActive:()=>true},isTrustedInput:event=>event?.trusted===true,inspectOriginal,transport,
 registerGenerated:generated,revokeProjection});
globalThis.actualGuard=__aibrowseSelection;
const __aibrowseLife={isActive:()=>true,wait:input=>Promise.resolve(input),resume:input=>input,
 resource:(object,name)=>typeof object[name]==='function'?object[name].bind(object):object[name]};
const yK=()=>{},Hy=()=>false,om=['{','}'];
class ye extends Error{constructor(name,message){super(message??name);this.name=name}initNetWork(){return this}initData(){return this}}
const it=()=>{throw Error('ordinary fetch must not receive privately-owned selection')};
const __aibrowseHover={fetch:()=>{throw Error('wrong purpose')}};
const __aibrowseInput={fetch:()=>{throw Error('wrong purpose')}};
// The concurrently added subtitle owner guard is outside this delta: these objects are selection-owned.
const __aibrowseSubtitle={hasOwner:()=>false,fetch:()=>{throw Error('wrong purpose')}};
const lre=${one(ast, (n) => ts.isBinaryExpression(n) && n.left.getText(ast) === 'lre' && ts.isArrayLiteralExpression(n.right)).right.getText(ast)};const HP=new Map(${one(ast, (n) => ts.isBinaryExpression(n) && n.left.getText(ast) === 'UBe' && ts.isArrayLiteralExpression(n.right)).right.getText(ast)});const OBe='https://edge.microsoft.com/translate/translatetext';
${cls('Bt')};${cls('up')};${cls('c3')};${cls('np')};${cls('xc')};
${fn('o0e')};${fn('zo')};${fn('nA')};${fn('dXe')};
const u0e=()=>[],d=(tag,props)=>({tag,props});
const qa=async()=>false,cR=async(_ctx,service)=>service,W6=value=>value,Te={getUserToken:async()=>null},vp={custom:{class:c3},google:{class:np},bing:{class:xc}};
const __aibrowseAddTermReferences=(${glossaryModule.addClientTermReferences.toString()});
const __aibrowseInputDetect=async()=>'en';
const u=()=>{},g=()=>{},p=()=>{},Ca=()=>{},x=()=>{};
const h=value=>{if(value)recordDisplay(value)},n=value=>recordComplete(value);
const requestController=new AbortController(),t=requestController.signal;
globalThis.abortOriginalRequest=()=>requestController.abort();
globalThis.loadOriginal=${loadHook};
globalThis.originalTranslator=()=>serviceChoice==='google'?new np({enableBrowserApi:true,publicKey:'aibrowse-public-client'}, {},{translationService:'google',usageScene:'selection'},false):serviceChoice==='bing'?new xc({}, {},{translationService:'bing',usageScene:'selection'},false):new c3({url:'https://aibrowse-translation.invalid/text',langs:'auto,en,zh-CN'}, {},{translationService:'custom1',usageScene:'selection'},false);
globalThis.callO0e=(translator,text)=>o0e({translator,text,fromLanguage:'en',targetLanguage:'zh-CN',url:'https://synthetic.test/',signal:t});
globalThis.peekProtocol=protocol;
globalThis.renderOriginal=(text,owner)=>dXe({translationText:text,localOwner:owner});
`,
    context,
  );
  const selected = f.select();
  f.emit();
  assert.equal(context.actualGuard.claim(selected), true);
  const initialOwned = await context.actualGuard.open(
    selected,
    vm.runInContext(
      `({targetLanguage:'zh-CN',url:'https://synthetic.test/',
 config:{translationServices:{google:{enableBrowserApi:true,publicKey:'aibrowse-public-client'},bing:{},custom1:{type:'custom',url:'https://aibrowse-translation.invalid/text',langs:'auto,en,zh-CN'}},translationGeneralConfig:{}},
 rule:{selectionTranslation:{}}})`,
      context,
    ),
  );
  context.initialOwned = initialOwned;
  const owned = vm.runInContext(
    `actualGuard.owned(initialOwned,{...initialOwned,usageScene:'selection'})`,
    context,
  );
  context.owned = owned;
  if (mutateAfterRequest) context.afterRequest = () => context.actualGuard.retire();
  if (abortAfterRequest) context.afterRequest = () => context.abortOriginalRequest();
  return {
    context,
    f,
    owned,
    hostCalls,
    wire,
    errors,
    displayed,
    completed,
    cancellations,
    releases,
  };
}

for (const service of ['google', 'bing', 'aibrowse-model'])
  test('实际原类/production codec单项适配：' + service, async () => {
    const f = await setup({ service });
    const translator = f.context.originalTranslator();
    f.context.actualGuard.owned(f.owned, translator);
    let translated;
    try {
      translated = await f.context.callO0e(translator, 'same text');
    } catch (error) {
      assert.fail(
        JSON.stringify({
          service,
          wireKeys: Object.keys(f.wire[0]?.request ?? {}),
          hasSignal: Object.hasOwn(f.wire[0]?.request ?? {}, 'signal'),
          error: error.message,
        }),
      );
    }
    assert.equal(translated, '合成译文 same text');
    assert.equal(f.hostCalls.length, 1);
    assert.equal(f.hostCalls[0].paragraphs.length, 1);
    assert.equal(f.hostCalls[0].paragraphs[0].id, 'p0');
    assert.equal(f.hostCalls[0].targetLanguage, 'zh-CN');
  });

test('实际原load/zo选择Bing后仍必须到主进程单项请求', async () => {
  const f = await setup({ service: 'bing' });
  const record = vm.runInContext(
    "({ctx:owned,service:'bing',params:{originalText:'same text',contextText:'same text'}})",
    f.context,
  );
  f.context.s = f.owned;
  await f.context.loadOriginal(record);
  assert.equal(f.hostCalls.length, 1, 'hook error: ' + f.completed[0]?.error?.message);
  assert.equal(f.completed[0].error, undefined);
});

test('空/非字串/超单项预算/错target在受理前拒绝，8192边界仍可通过', async () => {
  for (const text of ['', null, 42, 'x'.repeat(8193), 'x'.repeat(32769)]) {
    const f = await setup(),
      translator = f.context.originalTranslator();
    f.context.actualGuard.owned(f.owned, translator);
    await assert.rejects(f.context.callO0e(translator, text));
    assert.equal(f.hostCalls.length, 0);
  }
  const f = await setup({ sourceText: 'x'.repeat(8192) }),
    translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  assert.equal((await f.context.callO0e(translator, 'x'.repeat(8192))).length, 8197);
  f.context.translator = translator;
  await assert.rejects(
    vm.runInContext(
      "o0e({translator,text:'same text',fromLanguage:'en',targetLanguage:'en',url:'https://synthetic.test/',signal:new AbortController().signal})",
      f.context,
    ),
  );
  assert.equal(f.hostCalls.length, 1);
});

test('Bing原生signal own属性覆盖不影响品牌校验；伪装/继承/访问器在wire前拒绝', async () => {
  const f = await setup({ service: 'bing' });
  const translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  f.context.selectedTranslator = translator;
  const cases = [
    'null',
    'Object.create(Object.getPrototypeOf(new AbortController().signal))',
    '({aborted:false,throwIfAborted(){globalThis.duckCalls++;}})',
  ];
  vm.runInContext('globalThis.duckCalls=0;globalThis.signalReads=0;', f.context);
  for (const value of cases) {
    const input = vm.runInContext(
      "({text:['same text'],from:'en',to:'zh-CN',signal:" + value + '})',
      f.context,
    );
    await assert.rejects(translator.translateList(input));
  }
  for (const expression of [
    "Object.assign(Object.create({signal:new AbortController().signal}),{text:['same text'],from:'en',to:'zh-CN'})",
    "Object.defineProperty({text:['same text'],from:'en',to:'zh-CN'},'signal',{get(){signalReads++;return new AbortController().signal}})",
  ])
    await assert.rejects(translator.translateList(vm.runInContext(expression, f.context)));
  assert.equal(f.context.duckCalls, 0);
  assert.equal(f.context.signalReads, 0);
  assert.equal(f.wire.length, 0);
  assert.equal(f.hostCalls.length, 0);

  // The native methods must read the signal's internal state, not its own shadowing members.
  const input = vm.runInContext(
    "(()=>{const c=new AbortController();Object.defineProperties(c.signal,{aborted:{get(){signalReads++;return false}},throwIfAborted:{value(){duckCalls++}}});c.abort();return{text:['same text'],from:'en',to:'zh-CN',signal:c.signal}})()",
    f.context,
  );
  await assert.rejects(translator.translateList(input), { name: 'AbortError' });
  assert.equal(f.context.duckCalls, 0);
  assert.equal(f.context.signalReads, 0);
  assert.equal(f.hostCalls.length, 0);
});

test('Bing缺省/undefined/原生signal只本地消费；全局协议额外字段仍拒绝', async () => {
  const f = await setup({ service: 'bing' });
  const translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  for (const extra of ['', ',signal:undefined', ',signal:new AbortController().signal']) {
    const input = vm.runInContext(
      "({text:['same text'],from:'en',to:'zh-CN'" + extra + '})',
      f.context,
    );
    assert.equal((await translator.translateList(input)).text[0], '合成译文 same text');
  }
  assert.equal(f.hostCalls.length, 3);
  assert(f.wire.every((item) => !Object.hasOwn(item.request, 'signal')));
  assert(f.hostCalls.every((item) => !Object.hasOwn(item, 'signal')));
  f.context.savedWire = f.wire[0].request;
  for (const extra of ['signal:undefined', 'signal:new AbortController().signal', 'other:true']) {
    const bad = vm.runInContext(
      '({...JSON.parse(JSON.stringify(savedWire)),' + extra + '})',
      f.context,
    );
    await assert.rejects(f.context.actualGuard.fetch(translator, bad), /受控协议/);
  }
  assert.equal(f.hostCalls.length, 3);
});

test('Bing未owned其它用途保留原signal身份，不获得selection能力', async () => {
  const f = await setup({ service: 'bing' });
  for (const purpose of ['web_page', 'input', 'mouse_hover', 'selection']) {
    f.context.purpose = purpose;
    const translator = vm.runInContext(
      "new xc({}, {},{translationService:'bing',usageScene:purpose},false)",
      f.context,
    );
    assert.equal(f.context.actualGuard.has(translator), false);
    let seen;
    translator.request = async (request) => {
      seen = request;
      return [{ translations: [{ text: 'legacy' }] }];
    };
    const input = vm.runInContext(
      "({text:['same text'],from:'en',to:'zh-CN',signal:new AbortController().signal})",
      f.context,
    );
    assert.equal((await translator.translateList(input)).text[0], 'legacy');
    assert.equal(seen.signal, input.signal);
    assert.equal(Object.hasOwn(seen, 'signal'), true);
  }
  assert.equal(f.hostCalls.length, 0);
});

test('Bing等待期间signal中止或owner退役均拒晚结果；typed cancel与本地signal语义不混同', async () => {
  for (const kind of ['signal', 'retire']) {
    const f = await setup({ service: 'bing' });
    const translator = f.context.originalTranslator();
    f.context.actualGuard.owned(f.owned, translator);
    let resolveHeld, started;
    const held = new Promise((resolve) => {
      resolveHeld = resolve;
    });
    const entered = new Promise((resolve) => {
      started = resolve;
    });
    f.context.afterRequest = () => {
      started();
      return held;
    };
    const work = f.context.callO0e(translator, 'same text');
    await entered;
    if (kind === 'signal') f.context.abortOriginalRequest();
    else f.context.actualGuard.retire();
    assert.equal(f.hostCalls.length, 1);
    assert.equal(f.releases.length, 0);
    assert.equal(f.cancellations.length, kind === 'retire' ? 1 : 0);
    resolveHeld();
    await assert.rejects(work);
    assert.equal(f.releases.length, 1);
    assert.equal(f.displayed.length, 0);
  }
});

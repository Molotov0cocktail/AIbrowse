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
const protocol={...originalProtocol,parse:(service,approved,request)=>{recordWire({service,approved,request,hasSignal:Object.hasOwn(request??{},'signal')});return originalProtocol.parse(service,approved,request)}};
const selectionProtocol=(${selectionModule.createTranslationSelectionProtocol.toString()})();
let requestSerial=0,currentService=serviceChoice;
const transport=(${transportModule.createClientSelectionTransport.toString()})({protocol,selectionProtocol,isActive:()=>true,
 onServiceCommitted:()=>true,
 acquire:()=>({requestId:'selection-request-'+(++requestSerial),release(){}}),host:{
 beginSelection:async input=>({operationId:input.operationId,generation:1,service:currentService,targetLanguages:['zh-CN']}),
 commitSelectionService:async input=>{currentService=input.service;return {...input,baseRevision:1,previousRevision:1,revision:2,preferences:{inputTargetLanguage:'en',selectionService:input.service}}},
 cancelSelection:async()=>true,
 translate:async input=>{recordHost(input);afterRequest();let translations=input.paragraphs.map(p=>({id:responseMode==='wrong-id'?'foreign':p.id,text:responseMode==='wrong-type'?42:responseMode==='too-long'?'X'.repeat(32769):'合成译文 '+p.text}));if(responseMode==='extra-output')translations.push({id:'foreign',text:'foreign'});if(responseMode==='empty-output')translations=[];return {ok:true,translations}}}});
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
const lre=${one(ast, (node) => ts.isBinaryExpression(node) && node.left.getText(ast) === 'lre' && ts.isArrayLiteralExpression(node.right)).right.getText(ast)};
const HP=new Map(${one(ast, (node) => ts.isBinaryExpression(node) && node.left.getText(ast) === 'UBe' && ts.isArrayLiteralExpression(node.right)).right.getText(ast)}),OBe='https://edge.microsoft.com/translate/translatetext';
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
  return { context, f, owned, hostCalls, wire, errors, displayed, completed };
}

test('当前完整原o0e→原zo/c3/up/Bt.request→生产guard/transport/codec必须完成单句纯翻译', async () => {
  const f = await setup();
  const record = vm.runInContext(
    `({ctx:owned,service:'custom1',params:{originalText:'same text',contextText:'same text'}})`,
    f.context,
  );
  f.context.s = f.owned;
  await f.context.loadOriginal(record);
  assert.equal(f.hostCalls.length, 1, 'hook error: ' + f.completed[0]?.error?.message);
  assert.equal(f.completed.length, 1);
  assert.equal(f.completed[0].error, undefined);
  assert.equal(f.completed[0].result.translation, '合成译文 same text');
});

test('原custom.translate标量与原translateList数组在线形状不同，全局协议仍拒绝标量', async () => {
  const f = await setup();
  const raw = vm.runInContext(`originalTranslator()`, f.context);
  f.context.actualGuard.owned(f.owned, raw);
  await assert.rejects(
    raw.translate(vm.runInContext(`({text:'same text',from:'en',to:'zh-CN'})`, f.context)),
    /受控协议/,
  );
  let listed;
  try {
    listed = await raw.translateList(
      vm.runInContext(`({text:['same text'],from:'en',to:'zh-CN'})`, f.context),
    );
  } catch (error) {
    const shape = f.wire.map(({ service, approved, request }) => {
      const body = request?.body ? JSON.parse(request.body) : {};
      return {
        service,
        approved,
        keys: Object.keys(request ?? {}),
        headers: request?.headers,
        textArray: Array.isArray(body.text_list),
        bodyKeys: Object.keys(body),
        retry: request?.retry,
        timeout: request?.timeout,
      };
    });
    assert.fail(JSON.stringify(shape) + ' ' + error.message);
  }
  assert.equal(listed.text.length, 1);
  assert.equal(listed.text[0], '合成译文 same text');
});

test('相同原句连续操作逐次发送，原数组codec保持引号/占位/HTML字面且原dXe仍纯文本child', async () => {
  const text = 'Ada said "keep <tag> & {0}".',
    f = await setup({ sourceText: text });
  const translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  for (let i = 0; i < 2; i++)
    assert.equal(await f.context.callO0e(translator, text), '合成译文 ' + text);
  assert.equal(f.hostCalls.length, 2);
  assert(
    f.hostCalls.every(
      (call) =>
        call.paragraphs.length === 1 &&
        call.paragraphs[0].id === 'p0' &&
        call.paragraphs[0].text === text,
    ),
  );
  const rendered = f.context.renderOriginal('合成译文 ' + text, f.owned);
  assert.equal(rendered.props.children, '合成译文 ' + text);
  assert.equal(rendered.props.dangerouslySetInnerHTML, undefined);
});

test('生产codec拒绝错ID/多项/漏项/错误类型/超长响应；不把HTTP替身受理当成功', async () => {
  for (const response of ['wrong-id', 'extra-output', 'empty-output', 'wrong-type', 'too-long']) {
    const f = await setup({ response }),
      translator = f.context.originalTranslator();
    f.context.actualGuard.owned(f.owned, translator);
    await assert.rejects(f.context.callO0e(translator, 'same text'), /受控协议/);
    assert.equal(f.hostCalls.length, 1, response);
  }
});

test('源选区退役或信号中止前后均不返回旧译文，旧owner不调用translateList', async () => {
  let f = await setup(),
    translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  f.context.actualGuard.retire();
  await assert.rejects(f.context.callO0e(translator, 'same text'), /失效/);
  assert.equal(f.hostCalls.length, 0);
  f = await setup({ mutateAfterRequest: true });
  translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  await assert.rejects(f.context.callO0e(translator, 'same text'), /失效/);
  assert.equal(f.hostCalls.length, 1);
  f = await setup();
  translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  f.context.abortOriginalRequest();
  await assert.rejects(f.context.callO0e(translator, 'same text'), { name: 'AbortError' });
  assert.equal(f.hostCalls.length, 0);
  f = await setup({ abortAfterRequest: true });
  translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  await assert.rejects(f.context.callO0e(translator, 'same text'), { name: 'AbortError' });
  assert.equal(f.hostCalls.length, 1);
});

test('经过原服务CAS切换后旧translator仍被拒绝，新grant服务明确改变且无旧owner请求', async () => {
  const f = await setup(),
    translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  const modal = new f.f.Node();
  modal.parent = f.f.doc;
  f.f.doc.list.push(modal);
  f.context.actualGuard.bindModal(f.owned, modal);
  f.f.emit('click', modal);
  const next = await f.context.actualGuard.switchService(f.owned, 'bing');
  assert.equal(f.context.actualGuard.service(next), 'bing');
  assert.equal(f.context.actualGuard.check(f.owned), false);
  await assert.rejects(f.context.callO0e(translator, 'same text'), /失效/);
  assert.equal(f.hostCalls.length, 0);
});

test('未owned及其它用途保持原translate分支；仅owned单项列表返回按闭合形状接受', async () => {
  const f = await setup();
  for (const purpose of ['web_page', 'input', 'mouse_hover']) {
    let single = 0,
      list = 0;
    const translator = {
      translationOptions: { usageScene: purpose },
      translate: async () => {
        single++;
        return { text: 'legacy' };
      },
      translateList: async () => {
        list++;
        return { text: ['changed'] };
      },
    };
    assert.equal(await f.context.callO0e(translator, 'same text'), 'legacy');
    assert.equal(single, 1);
    assert.equal(list, 0);
  }
  for (const shape of ['multi', 'sparse', 'extra', 'empty', 'oversized', 'number']) {
    const translator = f.context.originalTranslator();
    f.context.actualGuard.owned(f.owned, translator);
    f.context.returnShape = shape;
    translator.translateList = vm.runInContext(
      `async()=>{let text=returnShape==='multi'?['a','b']:returnShape==='sparse'?new Array(1):returnShape==='empty'?['']:returnShape==='oversized'?['x'.repeat(32769)]:returnShape==='number'?[1]:['a'];if(returnShape==='extra')text.extra=true;return{text}}`,
      f.context,
    );
    await assert.rejects(f.context.callO0e(translator, 'same text'), /单项协议/);
  }
});

for (const service of ['google', 'bing', 'aibrowse-model'])
  test('完整实际原load/zo/原类/生产协议保持三服务单句：' + service, async () => {
    const f = await setup({ service });
    f.context.chosenService = service === 'aibrowse-model' ? 'custom1' : service;
    const record = vm.runInContext(
      "({ctx:owned,service:chosenService,params:{originalText:'same text',contextText:'same text'}})",
      f.context,
    );
    f.context.s = f.owned;
    await f.context.loadOriginal(record);
    assert.equal(f.hostCalls.length, 1, service);
    assert.equal(f.completed[0]?.result?.translation, '合成译文 same text');
    assert.equal(f.wire.length, 1);
    assert.equal(f.wire[0].hasSignal, false);
    assert.equal(Object.hasOwn(f.hostCalls[0], 'signal'), false);
  });

test('Bing私有列表仅在本地消费原生或undefined信号，wire和main不含signal', async () => {
  for (const argument of [
    "({text:['same text'],from:'en',to:'zh-CN'})",
    "({text:['same text'],from:'en',to:'zh-CN',signal:undefined})",
    "({text:['same text'],from:'en',to:'zh-CN',signal:new AbortController().signal})",
  ]) {
    const f = await setup({ service: 'bing' }),
      translator = f.context.originalTranslator();
    f.context.actualGuard.owned(f.owned, translator);
    const result = await translator.translateList(vm.runInContext(argument, f.context));
    assert.equal(result.text[0], '合成译文 same text');
    assert.equal(f.hostCalls.length, 1);
    assert.equal(f.wire[0].hasSignal, false);
    assert.equal(Object.hasOwn(f.hostCalls[0], 'signal'), false);
  }
});

test('Bing本地原生品牌门拒绝伪signal/伪prototype及signal访问器，不调用鸭子方法或读取getter', async () => {
  for (const expression of [
    'null',
    'false',
    '42',
    "'not-signal'",
    '{}',
    '({aborted:false,throwIfAborted(){throw Error("duck-called")}})',
    'Object.create(Object.getPrototypeOf(new AbortController().signal))',
  ]) {
    const f = await setup({ service: 'bing' }),
      translator = f.context.originalTranslator();
    f.context.actualGuard.owned(f.owned, translator);
    const input = vm.runInContext(
      "({text:['same text'],from:'en',to:'zh-CN',signal:" + expression + '})',
      f.context,
    );
    await assert.rejects(translator.translateList(input), /取消信号无效/);
    assert.equal(f.hostCalls.length, 0);
    assert.equal(f.wire.length, 0);
  }
  const f = await setup({ service: 'bing' }),
    translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  const input = vm.runInContext(
    "globalThis.signalGetterReads=0;const input={text:['same text'],from:'en',to:'zh-CN'};Object.defineProperty(input,'signal',{get(){signalGetterReads++;return new AbortController().signal}});input",
    f.context,
  );
  await assert.rejects(translator.translateList(input), /取消信号无效/);
  assert.equal(f.context.signalGetterReads, 0);
  assert.equal(f.wire.length, 0);
});

test('Bing列表已abort在受理前拒绝，等待中abort或owner退役后不返回旧译文', async () => {
  let f = await setup({ service: 'bing' }),
    translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  f.context.abortOriginalRequest();
  await assert.rejects(
    translator.translateList(
      vm.runInContext("({text:['same text'],from:'en',to:'zh-CN',signal:t})", f.context),
    ),
    { name: 'AbortError' },
  );
  assert.equal(f.wire.length, 0);
  assert.equal(f.hostCalls.length, 0);
  for (const option of [{ abortAfterRequest: true }, { mutateAfterRequest: true }]) {
    f = await setup({ service: 'bing', ...option });
    translator = f.context.originalTranslator();
    f.context.actualGuard.owned(f.owned, translator);
    await assert.rejects(
      translator.translateList(
        vm.runInContext("({text:['same text'],from:'en',to:'zh-CN',signal:t})", f.context),
      ),
    );
    assert.equal(f.hostCalls.length, 1);
    assert.equal(f.wire[0].hasSignal, false);
  }
});

test('其它purpose/未owned Bing的原request保留signal；全局codec继续拒绝signal及其它额外字段', async () => {
  const f = await setup({ service: 'bing' });
  for (const purpose of ['web_page', 'input', 'mouse_hover', 'selection']) {
    f.context.purpose = purpose;
    const translator = vm.runInContext(
      "new xc({}, {},{translationService:'bing',usageScene:purpose},false)",
      f.context,
    );
    let seen;
    translator.request = async (request) => {
      seen = request;
      return [{ translations: [{ text: 'legacy' }] }];
    };
    const input = vm.runInContext(
      "({text:['same text'],from:'en',to:'zh-CN',signal:new AbortController().signal})",
      f.context,
    );
    await translator.translateList(input);
    assert.equal(Object.hasOwn(seen, 'signal'), true);
    assert.equal(seen.signal, input.signal);
  }
  const translator = f.context.originalTranslator();
  f.context.actualGuard.owned(f.owned, translator);
  await f.context.callO0e(translator, 'same text');
  f.context.allowedWire = vm.runInContext('(' + JSON.stringify(f.wire[0].request) + ')', f.context);
  for (const extra of ['signal:undefined', 'signal:new AbortController().signal', 'other:true']) {
    const request = vm.runInContext('({...allowedWire,' + extra + '})', f.context);
    await assert.rejects(f.context.actualGuard.fetch(translator, request), /受控协议/);
  }
  assert.equal(f.hostCalls.length, 1);
});

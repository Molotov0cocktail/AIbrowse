// Inspect pinned program assets and replay original pure orchestration with offline stand-ins.
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

const root = process.argv[2];
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
function extract(file, expected, names) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  assert.equal(sha(source), expected);
  const ast = ts.createSourceFile(file, source, 99, true, 1);
  const functions = {};
  const identities = {};
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
      assert.equal(functions[node.name.text], undefined);
      functions[node.name.text] = node.getText(ast);
      identities[node.name.text] = {
        start: node.getStart(ast),
        end: node.end,
        sha256: sha(node.getText(ast)),
      };
    }
    if (
      ts.isBinaryExpression(node) &&
      ts.isIdentifier(node.left) &&
      names.includes(node.left.text) &&
      (ts.isClassExpression(node.right) || ts.isArrayLiteralExpression(node.right))
    ) {
      const name = node.left.text;
      assert.equal(functions[name], undefined);
      functions[name] = node.right.getText(ast);
      identities[name] = {
        start: node.right.getStart(ast),
        end: node.right.end,
        sha256: sha(functions[name]),
      };
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.equal(Object.keys(functions).length, names.length);
  return { functions, identities, sha256: sha(source), bytes: Buffer.byteLength(source) };
}
const side = extract(
  'side-panel.js',
  '8dda902b668dc3f0635159ef1dae626a5a9ef15135f2136a85b80a5258df66da',
  [
    'vwe',
    'm7',
    'Cv',
    'g7',
    'VAe',
    'OX',
    'GAe',
    'wX',
    'N7',
    'a4',
    'i8',
    'Zte',
    'Ft',
    'one',
    'cke',
    'wt',
    'Bd',
    'Jl',
    'jd',
    'T1',
    'zr',
    'sQ',
    'xCe',
    'rt',
    'HSe',
    'VSe',
    'hh',
    'AH',
    'Vm',
    'NH',
    'BTe',
    'JAe',
    'ZAe',
    'YAe',
    'Gp',
    'D7',
    'hwe',
    'k8',
    'TV',
    '$r',
    'nve',
    'E8',
    'Zl',
    'VTe',
    'GTe',
    'FTe',
    '_X',
  ],
);
const popup = extract(
  'popup.js',
  'e7d197c2cf52d92a9a68021ae6cc04ae57eafef1514a65abcf7afdf18508d9b3',
  ['Sie', 'HB'],
);
const context = vm.createContext({ calls: [], events: [] });
vm.runInContext(
  ['vwe', 'm7', 'VAe', 'OX', 'GAe', 'Zte'].map((name) => side.functions[name]).join('\n') +
    '\nasync function Cv(ctx, request){calls.push(request);return {sentences:[{text:"offline-result"}]};} class ce extends Error {}',
  context,
);
await context.m7({
  ctx: { isPro: false },
  text: 'synthetic input',
  sourceLang: 'auto',
  services: ['google', 'bing'],
  targetLangs: ['en', 'zh-CN'],
  requestOptions: {},
  metaResolvers: { getAppliedGlossaries: () => [], getAppliedAssistant: () => undefined },
  callback: (event) => context.events.push(event),
});
assert.equal(context.calls.length, 4);
assert.equal(context.events.length, 8);
assert(
  context.calls.every(
    (request) =>
      request.usageScene === 'text_side' &&
      request.useContextTerms === false &&
      request.serviceConfig.enableFallback === false,
  ),
);
const tracker = context.VAe();
const generation = tracker.beginGeneration();
const first = tracker.startRequest({
  generation,
  service: 'google',
  targetLang: 'en',
  requestOptions: {},
});
assert(tracker.isCurrent(first));
tracker.startRequest({ generation, service: 'google', targetLang: 'en', requestOptions: {} });
assert(!tracker.isCurrent(first));
tracker.invalidate();
assert(!tracker.isCurrent(first));
const popupContext = vm.createContext({ calls: [] });
vm.runInContext(
  Object.values(popup.functions).join('\n') +
    '\nasync function UB(){return 7;} async function zB(){return 42;} const P0=(p)=>p; async function jB(){return true;} async function NB(){throw Error("unexpected fallback");} async function Le(address,payload){calls.push({address,payload});return {handled:true};}',
  popupContext,
);
assert.equal(await popupContext.Sie('popup_ad_banner', 'text'), true);
await popupContext.HB('text');
assert.equal(popupContext.calls[0].payload.method, 'toggleSidePanel');
assert.equal(popupContext.calls[1].payload.method, 'openSidePanelTab');
const bundled = await build({
  entryPoints: ['src/main/translation/client-facade.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const transports = [];
const pipelines = [];
const retryReplay = [];
for (const service of ['google', 'bing', 'aibrowse-model']) {
  const calls = [];
  const wireRequests = [];
  const facade = module.exports.createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 1,
      values: {
        service,
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: false },
      },
    },
    manifest: { version: '1.34.4' },
    documentUrl: 'https://fixture.invalid/',
    host: {
      translate: async (request) => {
        calls.push(request);
        return {
          ok: true,
          translations: request.paragraphs.map((p) => ({ id: p.id, text: '离线译文' })),
        };
      },
      cancel: async () => true,
    },
    getControlledConfig: async (_url, config) => config,
  });
  const send = async (method, data) =>
    (
      await facade.browser.runtime.sendMessage({
        from: 'content:main',
        to: 'background:main',
        payload: { method, data },
      })
    ).data;
  const config = (await send('getUserConfig')).translationServices[
    service === 'aibrowse-model' ? 'custom1' : service
  ];
  const sandbox = vm.createContext({
    config,
    service,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    rB() {},
    Mh: () => false,
    ce: Error,
    $e: () => false,
    lN: 'fixture.invalid',
    zm: async () => {},
    xA: async () => {},
    T2: () => undefined,
    Vg: ['{', '}'],
    Ee: async (_address, payload) => {
      if (payload.method === 'fetch') wireRequests.push(payload.data);
      return send(payload.method, payload.data);
    },
  });
  const declarations = `const sQ=${side.functions.sQ};const G8=new Map(${side.functions.xCe});const bCe='https://edge.microsoft.com/translate/translatetext';const wt=${side.functions.wt};const Bd=${side.functions.Bd};const Jl=${side.functions.Jl};const jd=${side.functions.jd};const T1=${side.functions.T1};${side.functions.rt};${side.functions.HSe};${side.functions.VSe};`;
  let error = null,
    result = null;
  try {
    result = await vm.runInContext(
      declarations +
        `new ${service === 'google' ? 'Bd' : service === 'bing' ? 'Jl' : 'T1'}(config,{}, {translationService:service,usageScene:'text_side'},false).translateList({text:['first','second'],from:'en',to:'zh-CN',options:{}})`,
      sandbox,
    );
  } catch (caught) {
    error = caught.message;
  }
  transports.push({
    service,
    hostCalls: calls.length,
    paragraphs: calls[0]?.paragraphs.length ?? 0,
    result: result ? JSON.parse(JSON.stringify(result)) : null,
    error,
    pass:
      calls.length === 1 &&
      result?.text?.length === 2 &&
      result.text.every((value) => value === '离线译文'),
  });
  if (service === 'google') {
    const initialCalls = calls.length;
    const initialWire = wireRequests.length;
    const retried = await vm.runInContext(
      `new Bd({...config,retry:1},{},{translationService:service,usageScene:'text_side'},false).translateList({text:['first','second'],from:'en',to:'zh-CN',options:{}})`,
      sandbox,
    );
    assert.equal(wireRequests.length - initialWire, 1);
    assert.equal(wireRequests.at(-1).retry, 1);
    assert.equal(calls.length - initialCalls, 1);
    assert.equal(Object.hasOwn(calls.at(-1), 'retry'), false);
    assert.deepEqual(JSON.parse(JSON.stringify(retried.text)), ['离线译文', '离线译文']);
    retryReplay.push({
      service,
      originalWireRetry: wireRequests.at(-1).retry,
      originalWireRequests: wireRequests.length - initialWire,
      typedHostCalls: calls.length - initialCalls,
      typedRetryDiscarded: true,
      translatedParagraphs: retried.text.length,
    });
  }
  const initialCalls = calls.length;
  sandbox.groupTrace = [];
  const helpers = `
const R={debug(){},warn(){}};
const ywe=x=>x, vJ=async()=>undefined,Twe=async()=>undefined,bwe=()=>undefined,fwe=()=>false,Rs=x=>x,pwe=()=>({}),mwe=()=>null;
const Hd=()=>null,Y9e=(_ctx,p)=>p,Vp=x=>x,eJ=new Map(),b2=()=>{},Y2=()=>{},ve={getUserToken:async()=>null},vl=async()=>false,QE=async(_ctx,s)=>s,dwe=async()=>{},ewe=s=>s[0].from;
const J9e=async()=>'',X9e=async()=>({serviceConfig:config}),Q9e=()=>undefined,lwe=async()=>[],R1=[],Hp=()=>[],XZ=()=>undefined,ZZ=()=>undefined,YZ=()=>undefined,mo=()=>[];
const BV=text=>({text,variables:{},counter:0,isOnlyPlaceholder:false,originalText:text}),Gb=()=>false,iJ=x=>x||[],q9e=()=>undefined,nQ=()=>({eligible:false,reason:'offline-normal-text'}),hp=()=>false,rwe=x=>x,cz=()=>false;
const _n=()=>0,twe=async()=>{},FH=()=>{},uwe=async()=>{},l7=()=>false,dJ=async()=>{},P2=x=>x.text,nwe=()=>true;
async function $9e({ctx}){return new ${service === 'google' ? 'Bd' : service === 'bing' ? 'Jl' : 'T1'}(config,{}, {translationService:service,usageScene:ctx.usageScene},false);}
async function GSe(groups,output,callback,_rate,_cfg,_refresh,_debug,_id,instance,_observer,signal){
  if(signal?.aborted)throw Error('aborted');
  const merged=new Map();
  for(const group of groups){
    groupTrace.push(group.tempSentences.map(p=>({text:p.text,index:p.index,partIndex:p.partIndex,sentenceTotalParts:p.sentenceTotalParts})));
    const response=await instance.translateList({text:group.tempSentences.map(p=>p.text),from:group.from,to:group.to,options:{},signal});
    for(let index=0;index<group.tempSentences.length;index++){const part=group.tempSentences[index];merged.set(part.index,(merged.get(part.index)||'')+part.prefix+response.text[index]+part.suffix);}
  }
  const originals=groups[0].originalSentences;
  for(const [index,text]of merged){const original=originals[index];const translated={...original,text};await callback(null,translated,original);output.push({translatedSentence:translated});}
}`;
  let pipelineResult = null,
    pipelineError = null;
  try {
    vm.runInContext(
      ['vwe', 'Cv', 'g7', 'hwe', 'k8', 'TV', 'nve', 'E8', 'Zl', '$r']
        .map((name) => side.functions[name])
        .join('\n') + helpers,
      sandbox,
    );
    pipelineResult = await vm.runInContext(
      `Cv({config:{interfaceLanguage:'zh-CN',enableBatchPatternDetection:false},state:{cache:false},localConfig:{},rule:{glossaries:[]},url:'https://fixture.invalid/',targetLanguage:'zh-CN'}, {textList:['first line\\nsecond line','third line'],from:'en',to:'zh-CN',service,usageScene:'text_side',useContextTerms:false})`,
      sandbox,
    );
  } catch (caught) {
    pipelineError = caught.message;
  }
  pipelines.push({
    service,
    hostCalls: calls.length - initialCalls,
    groups: JSON.parse(JSON.stringify(sandbox.groupTrace)),
    result: pipelineResult ? JSON.parse(JSON.stringify(pipelineResult)) : null,
    error: pipelineError,
    pass:
      !pipelineError &&
      pipelineResult?.sentences?.length === 2 &&
      sandbox.groupTrace.flat().length === 3,
  });
  facade.dispose();
}
const detection = vm.createContext({
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  calls: [],
  backgroundLanguage: 'fr',
});
vm.runInContext(
  ['Ft', 'hh', 'AH', 'Vm', 'NH', 'BTe', 'FTe', 'VTe', 'GTe', 'rt']
    .map((name) => side.functions[name])
    .join('\n') +
    `
const H={BASE_LANG_DETECT_URL:'https://synthetic-detect.invalid/'}; const R={debug(){}};let f2=false,wA=false;const hm=()=> 'auto',xr=()=> 'auto',bA=()=>false,$e=()=>false,Fn=()=>false,gn=x=>x,v2=()=>{},SO=[],zm=async()=>{},xA=async()=>{},T2=()=>undefined;
async function Ee(_address,payload){calls.push(payload);if(payload.method==='detectLanguage')return backgroundLanguage;if(payload.method==='fetch')return [[{fr:0.9}]];throw Error('unexpected');}
`,
  detection,
);
assert.equal(
  await detection.Ft({ text: 'synthetic sufficiently long sentence', serverDetect: false }),
  'fr',
);
detection.backgroundLanguage = 'auto';
assert.equal(
  await detection.Ft({ text: 'SYNTHETIC sufficiently long sentence', serverDetect: false }),
  'auto',
);
assert.equal(detection.calls.filter((call) => call.method === 'fetch').length, 0);
assert.equal(
  await detection.Ft({ text: 'SYNTHETIC sufficiently long sentence', serverDetect: true }),
  'fr',
);
assert.equal(detection.calls.filter((call) => call.method === 'fetch').length, 1);
const signal = new globalThis.AbortController().signal;
await detection.rt({ url: 'https://synthetic-detect.invalid/probe', method: 'POST', signal });
assert(!Object.hasOwn(detection.calls.at(-1).data, 'signal'));
const rendering = vm.createContext({ f: (type, props) => ({ type, props }), Ge: 'fragment' });
vm.runInContext(side.functions.ZAe + '\n' + side.functions.YAe, rendering);
const literal = '<img src=x onerror=alert(1)>';
const rendered = rendering.ZAe([{ text: literal }], literal, () => '');
assert.equal(rendered.props.children[0].props.children[1][0].props.children, literal);
const raw = fs.readFileSync(path.join(root, 'side-panel.js'), 'utf8');
const portCalls = raw.match(/lt\.runtime\.connect\(\{name:"side_panel_life_cycle"\}\)/g) || [];
assert.equal(portCalls.length, 1);
let registrations = 0;
vm.runInNewContext('(' + portCalls[0] + ',true)', {
  lt: {
    runtime: {
      connect: (options) => {
        assert.deepEqual(JSON.parse(JSON.stringify(options)), { name: 'side_panel_life_cycle' });
        registrations++;
        return new Proxy(
          {},
          {
            get() {
              throw Error('unexpected port attribute');
            },
          },
        );
      },
    },
  },
});
assert.equal(registrations, 1);
assert(transports.every((item) => item.pass));
assert(pipelines.every((item) => item.pass));
const uiBundle = await build({
  entryPoints: ['src/main/translation/ui-facade.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const uiModule = { exports: {} };
new Function('require', 'module', 'exports', uiBundle.outputFiles[0].text)(
  createRequire(import.meta.url),
  uiModule,
  uiModule.exports,
);
const uiCalls = [];
const uiFacade = uiModule.exports.createTranslationUiFacade({
  kind: 'side-panel',
  hasGesture: () => true,
  report() {},
  read: async () => ({
    settings: {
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
    target: { id: 1, url: 'https://fixture.invalid/', title: 'fixture' },
  }),
  save: async () => {
    throw Error('unexpected save');
  },
  command: async () => {
    throw Error('unexpected command');
  },
  sideTextBegin: async () => ({ generation: 1 }),
  sideTextCancel: async () => true,
  sideTextTranslate: async (request) => {
    uiCalls.push(request);
    return {
      ok: true,
      translations: request.paragraphs.map((p) => ({ id: p.id, text: '离线译文' })),
    };
  },
});
const uiSend = async (method, data) =>
  (await uiFacade.browser.runtime.sendMessage({ payload: { method, data } })).data;
const uiConfig = (await uiSend('getUserConfig')).translationServices.custom1;
const originalLanguageCodes = JSON.parse(
  vm.runInNewContext(`JSON.stringify(${side.functions.zr})`),
);
await uiSend('sideTextBegin', {
  sourceLanguage: 'auto',
  services: ['custom1'],
  targetLanguages: ['en', 'ja'],
});
const uiTransport = vm.createContext({
  config: uiConfig,
  URL: globalThis.URL,
  URLSearchParams: globalThis.URLSearchParams,
  rB() {},
  Mh: () => false,
  ce: Error,
  $e: () => false,
  lN: 'fixture.invalid',
  zm: async () => {},
  xA: async () => {},
  T2: () => undefined,
  Vg: ['{', '}'],
  Ee: async (_address, payload) => {
    assert.equal(payload.method, 'fetch');
    return uiSend('sideTextFetch', {
      generation: 1,
      service: 'custom1',
      request: JSON.parse(JSON.stringify(payload.data)),
    });
  },
});
vm.runInContext(
  `const wt=${side.functions.wt};const jd=${side.functions.jd};const T1=${side.functions.T1};${side.functions.rt};${side.functions.HSe};${side.functions.VSe};`,
  uiTransport,
);
const customLanguages = [];
for (const target of ['en', 'ja']) {
  const before = uiCalls.length;
  const result = await vm.runInContext(
    `new T1(config,{}, {translationService:'custom1',usageScene:'text_side'},false).translateList({text:['synthetic language fixture'],from:'en',to:'${target}',options:{}})`,
    uiTransport,
  );
  assert.equal(uiCalls.length, before + 1);
  assert.equal(uiCalls.at(-1).targetLanguage, target);
  assert.deepEqual(JSON.parse(JSON.stringify(result.text)), ['离线译文']);
  customLanguages.push({ target, hostCalls: uiCalls.length - before, pass: true });
}
assert.deepEqual(uiConfig.langs.split(','), originalLanguageCodes);
const report = {
  status: 'PASS_LIMITED_ORIGINAL_ORCHESTRATION',
  assets: {
    side: { sha256: side.sha256, bytes: side.bytes, functions: side.identities },
    popup: { sha256: popup.sha256, functions: popup.identities },
  },
  checks: {
    nonProTwoServicesTwoLanguages: context.calls.length,
    loadingAndResultCallbacks: context.events.length,
    usageScene: 'text_side',
    contextTermsDisabled: true,
    fallbackDisabled: true,
    staleGenerationsRejected: true,
    popupOpenRequests: JSON.parse(JSON.stringify(popupContext.calls)),
  },
  transports,
  pipelines,
  retryReplay,
  customLanguages: {
    originalCodes: originalLanguageCodes,
    originalIdentity: side.identities.zr,
    targets: customLanguages,
  },
  detection: {
    backgroundWithoutServer: 'fr',
    unavailableWithoutServer: 'auto',
    explicitServerFallback: 'fr',
    serverRequests: 1,
    signalDroppedBeforeBackgroundFetch: true,
  },
  rendering: {
    successUsesTextChildren: true,
    hostileHtmlPreservedAsText: true,
    errorComponentUsesUnsafeHtml: true,
    identityTrustedTypesIsNotSanitization: true,
  },
  lifecyclePort: { exactConnectCall: portCalls[0], registrations, returnedPortAttributesUsed: 0 },
  native: 'NOT RUN',
  externalNetworkRequests: 0,
  limitations: [
    '首组m7编排用Cv替身；pipelines另实际执行原Cv/g7/$r/wt.multipleTranslate/k8/TV/nve及底层translator到生产facade。',
    'pipelines的GSe排队/重组及配置、placeholder非目标依赖为离线替身；只验证换行分段，不声称长段token切分或完整原调度。',
    'VAe仅抑制旧结果，不证明Provider已取消或组件卸载后主进程已排水。',
  ],
};
fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + '\n');
console.log(
  JSON.stringify({
    status: report.status,
    native: report.native,
    callbacks: context.events.length,
  }),
);

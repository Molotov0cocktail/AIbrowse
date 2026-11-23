import { assetHash, verifyClientAssets, type ClientAssets } from './client-assets';
import { createSourceProjectionLedger } from './source-projection';
import { createSourceStructureLedger } from './source-projection-structure';
import { createSourceAttributeLedger } from './source-projection-attributes';
import { createTranslationRenderGate } from './render-gate';
import { createTranslationClientFacade } from './client-facade';
import { createFixedClientProtocol } from './client-protocol';
import { createClientEventPolicy } from './client-event-policy';
import { parseClientSettings, type ClientSettingsSnapshot } from './client-settings';
import { createClientLifecycle } from './client-lifecycle';
import { patchClientLifecycle } from './client-lifecycle-patch';
import { CLIENT_PANEL_PATCHES, createClientPanelActions } from './client-panel-patch';
import { CLIENT_INTERACTION_PATCHES, createClientTrustedInput } from './client-interaction-patch';
import { CLIENT_LOCALE_PATCH, selectClientLocales } from './client-locales';
import { CLIENT_GLOSSARY_PATCH, addClientTermReferences } from './client-glossary-patch';
import { selectDocumentGlossary, type GlossarySnapshot } from './glossary-context';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';
import { createTranslationInputProtocol } from '../../shared/types/translation-input';
import { createClientInputTransport } from './client-input-transport';
import { createClientInputGuard } from './client-input-guard';
import { createClientEditableGuard } from './client-editable-guard';
import { createEditableProjectionLedger } from './editable-projection';
import { patchClientInput } from './client-input-patch';
import { createClientHoverTransport } from './client-hover-transport';
import { createClientHoverGuard } from './client-hover-guard';
import { patchClientHover } from './client-hover-patch';
import { createTranslationHoverProtocol } from '../../shared/types/translation-hover';
import { createTranslationSelectionProtocol } from '../../shared/types/translation-selection';
import { createClientSelectionTransport } from './client-selection-transport';
import { createClientSelectionGuard } from './client-selection-guard';
import { patchClientSelection } from './client-selection-patch';
import { CLIENT_INPUT_LANGUAGES } from './client-input-policy';
import { createClientSubtitleTransport } from './client-subtitle-transport';
import { createClientSubtitleGuard } from './client-subtitle-guard';
import { createSubtitleMarkupProjector } from './subtitle-markup';
import { createTranslationSubtitleProtocol } from '../../shared/types/translation-subtitle';
import { patchClientSubtitle } from './client-subtitle-patch';
import { createClientSubtitleSettingsPolicy } from './client-subtitle-settings';
import {
  createNativeSubtitleContext,
  ownsNativeSubtitleCapability,
  type NativeSubtitleCapability,
} from './client-subtitle-capability';
import { createClientBackgroundPolicy } from './client-background-policy';
import { clientBackgroundPatches } from './client-background-patch';

export interface ClientPatch {
  readonly name: string;
  readonly beforeSha256: string;
  readonly afterSha256: string;
}

/** Disabled subtitles do not read media prototypes, scan the page or acquire a host capability. */
export function createDisabledClientSubtitleGuard() {
  const fail = (): never => {
    throw Error('字幕翻译未启用');
  };
  return Object.freeze({
    start: () => false,
    dispose: () => {},
    flushGenerated: () => {},
    hasOwner: () => false,
    currentOwner: () => false,
    current: () => false,
    currentRequest: () => false,
    inherit: (_source: unknown, target: unknown) => target,
    onRoot: () => {},
    componentFor: (_props: unknown, component: unknown) => component,
    prepareRoot: (_component: unknown, fallback: () => unknown) => fallback(),
    prepareParent: (_props: unknown, _parent: unknown, fallback: () => unknown) => fallback(),
    selectVideo: (_props: unknown, _parent: unknown, fallback: () => unknown) => fallback(),
    subscribe: () => () => {},
    merge: fail,
    markup: fail,
    request: fail,
    callVz: fail,
    require: fail,
    bindSentences: fail,
    prepare: fail,
    multipleTranslate: fail,
    fetch: fail,
  });
}
export function patchUnique(source: string, before: string, after: string): string {
  const position = source.indexOf(before);
  if (position < 0 || source.indexOf(before, position + before.length) >= 0)
    throw new Error('固定原模块接点不唯一');
  return source.slice(0, position) + after + source.slice(position + before.length);
}

/** Serialized into the private document world; no persisted state is exposed to page code. */
export function createClientGuideState() {
  let dismissed = false;
  return Object.freeze({
    read: () => dismissed,
    async load(read: () => Promise<unknown>, isCurrent: () => boolean): Promise<boolean> {
      if (!isCurrent()) return false;
      let saved = false;
      try {
        saved = (await read()) === true;
      } catch {
        /* Main records storage failures. */
      }
      if (!isCurrent()) return false;
      dismissed ||= saved;
      return true;
    },
    dismiss(write: () => Promise<unknown>, isCurrent: () => boolean): boolean {
      if (!isCurrent()) return false;
      dismissed = true;
      try {
        Promise.resolve(write()).catch(() => {});
      } catch {
        /* Keep the original close interaction. */
      }
      return true;
    },
  });
}

export function buildActivatedClientScript(
  assets: ClientAssets,
  settings: ClientSettingsSnapshot,
  documentUrl: string,
  authorization: { leaseId: string; nonce: string },
  localeBytes?: Buffer,
  glossary?: GlossarySnapshot,
  subtitleCapability?: NativeSubtitleCapability,
) {
  const prepared = buildClientScript(assets);
  if (
    (settings.version !== 1 && settings.version !== 2) ||
    !Number.isSafeInteger(settings.revision) ||
    settings.revision < 0 ||
    documentUrl.length > 8192 ||
    !/^https?:/.test(documentUrl)
  )
    throw new Error('翻译客户端装载参数无效');
  const approved = {
    version: settings.version,
    revision: settings.revision,
    values: parseClientSettings(settings.values),
  };
  if (
    !authorization ||
    !/^[a-f0-9]{32}$/.test(authorization.nonce) ||
    typeof authorization.leaseId !== 'string' ||
    authorization.leaseId.length > 256
  )
    throw new Error('翻译客户端授权无效');
  const locales = localeBytes
    ? selectClientLocales(localeBytes, approved.values.interfaceLanguage)
    : undefined;
  const activation = JSON.stringify({
    nativeSubtitleCapability: ownsNativeSubtitleCapability(subtitleCapability),
    settings: approved,
    documentUrl,
    authorization,
    locales,
    glossary: selectDocumentGlossary(glossary ?? { revision: 0, terms: [] }, documentUrl),
  });
  const script = `(async()=>{'use strict';
if(globalThis.__aibrowseTranslationCommand)return globalThis.__aibrowseTranslationCommand('activate',${activation});
const define=Object.defineProperty,freeze=Object.freeze;let current=null,projection=null;const guideState=(${createClientGuideState.toString()})();
const __aibrowseShared={ledger:null,editableLedger:null,structure:null,attributes:null,paragraphs:[],life:null,locales:null,inputLife:null,inputTransport:null,hoverTransport:null,selectionTransport:null,subtitleTransport:null,subtitleEnabled:false,registerSubtitleDispose:null,readInputTarget:null,readSelectionService:null,registerInputDispose:null,registerHoverDispose:null,registerHoverRetire:null,registerSelectionDispose:null,registerSelectionRetire:null,openOptions:null,queryPanel:null,setPanel:null,savePanelEntry:null,readPanelEntry:null,readGuideDismissed:null,dismissGuide:null,registerProjection:read=>{projection=read}};
define(globalThis,'__aibrowseReadSourceProjection',{writable:false,configurable:false,value:()=>{if(!projection)throw Error('翻译投影尚未就绪');return projection()}});
async function activate(input){
const parseTranslationTermReferences=(${parseTranslationTermReferences.toString()});
const createFixedClientProtocol=(${createFixedClientProtocol.toString()});
const createTranslationInputProtocol=(${createTranslationInputProtocol.toString()});
const createClientInputTransport=(${createClientInputTransport.toString()});
const createTranslationHoverProtocol=(${createTranslationHoverProtocol.toString()});
const createClientHoverTransport=(${createClientHoverTransport.toString()});
const createTranslationSelectionProtocol=(${createTranslationSelectionProtocol.toString()});
const createClientSelectionTransport=(${createClientSelectionTransport.toString()});
const createTranslationSubtitleProtocol=(${createTranslationSubtitleProtocol.toString()});
const createClientSubtitleTransport=(${createClientSubtitleTransport.toString()});
const life=(${createClientLifecycle.toString()})();let __aibrowseModule=null,facade=null,binding=null,resolveRetired;
let inputPaused=false,inputDispose=null,hoverDispose=null,hoverRetire=null,selectionDispose=null,selectionRetire=null,subtitleDispose=null,subtitleTransport=null;
const retired=new Promise(resolve=>{resolveRetired=resolve});
const state={beginRetirement(){__aibrowseModule?.beginRetirement()},pauseInputs(){inputPaused=true;inputDispose?.();hoverDispose?.();selectionDispose?.();subtitleDispose?.();subtitleTransport?.dispose();facade?.inputTransport.dispose();facade?.hoverTransport.dispose();facade?.selectionTransport.dispose()},retireHover(){hoverRetire?.();selectionRetire?.()},dispose(){if(!life.isActive())return;try{__aibrowseModule?.dispose()}finally{inputDispose?.();hoverDispose?.();selectionDispose?.();subtitleDispose?.();subtitleTransport?.dispose();life.dispose();facade?.dispose();binding?.release();resolveRetired(false)}}};
binding=await globalThis.__aibrowseTranslationHost.bindLifetime(input.authorization,()=>state.dispose());
if(!binding||!binding.isCurrent()||!life.isActive()){state.dispose();binding?.release();return false}
if(current)current.dispose();current=state;
if(!await guideState.load(()=>Promise.race([Promise.resolve(globalThis.__aibrowseTranslationHost.readGuide?.(input.authorization)),retired]),()=>life.isActive()&&binding.isCurrent()&&current===state)){state.dispose();return false}
if(!__aibrowseShared.ledger)__aibrowseShared.ledger=(${createSourceProjectionLedger.toString()})(document);
if(!__aibrowseShared.structure)__aibrowseShared.structure=(${createSourceStructureLedger.toString()})(document,__aibrowseShared.ledger.inspectOriginal);
if(!__aibrowseShared.attributes)__aibrowseShared.attributes=(${createSourceAttributeLedger.toString()})(document);
facade=(${createTranslationClientFacade.toString()})({settings:input.settings,manifest:${assets['manifest.json']},documentUrl:input.documentUrl,glossary:input.glossary,onInputTargetChanged:()=>{if(life.isActive()&&binding.isCurrent())__aibrowseModule?.refreshInputPreference()},savePanelEntry:(revision,entry)=>life.isActive()&&binding.isCurrent()?globalThis.__aibrowseTranslationHost.setPanelEntry(input.authorization,revision,entry):Promise.resolve(null),host:globalThis.__aibrowseTranslationHost,getControlledConfig:(url,config)=>__aibrowseModule.getControlledConfig(url,config)},parseTranslationTermReferences,createFixedClientProtocol,createTranslationInputProtocol,createClientInputTransport,${JSON.stringify(CLIENT_INPUT_LANGUAGES)},createTranslationHoverProtocol,createClientHoverTransport,createTranslationSelectionProtocol,createClientSelectionTransport);
globalThis.browser=facade.browser;globalThis.chrome=facade.browser;globalThis.immersiveTranslateBrowserAPI=facade.browser;
__aibrowseShared.readPanelEntry=()=>life.isActive()&&binding.isCurrent()?facade.readPanelEntry():undefined;
__aibrowseShared.savePanelEntry=entry=>life.isActive()&&binding.isCurrent()?facade.savePanelEntry(entry):Promise.resolve(false);
__aibrowseShared.life=life;
__aibrowseShared.inputTransport=facade.inputTransport;
__aibrowseShared.hoverTransport=facade.hoverTransport;
__aibrowseShared.selectionTransport=facade.selectionTransport;
__aibrowseShared.subtitleEnabled=input.nativeSubtitleCapability===true;
subtitleTransport=createClientSubtitleTransport({host:globalThis.__aibrowseTranslationHost,protocol:createFixedClientProtocol(parseTranslationTermReferences),subtitleProtocol:createTranslationSubtitleProtocol(),isActive:()=>!inputPaused&&life.isActive()&&binding.isCurrent()&&current===state,acquire:()=>facade.acquireSubtitleRequest()});
__aibrowseShared.subtitleTransport=subtitleTransport;
__aibrowseShared.registerSubtitleDispose=dispose=>{subtitleDispose=dispose};
__aibrowseShared.registerSelectionDispose=dispose=>{selectionDispose=dispose};
__aibrowseShared.registerSelectionRetire=retire=>{selectionRetire=retire};
__aibrowseShared.readSelectionService=()=>life.isActive()&&binding.isCurrent()?facade.readSelectionService():undefined;
__aibrowseShared.registerHoverDispose=dispose=>{hoverDispose=dispose};
__aibrowseShared.registerHoverRetire=retire=>{hoverRetire=retire};
__aibrowseShared.readInputTarget=()=>life.isActive()&&binding.isCurrent()?facade.readInputTarget():undefined;
__aibrowseShared.inputLife={isActive:()=>!inputPaused&&life.isActive()&&binding.isCurrent()};
__aibrowseShared.registerInputDispose=dispose=>{inputDispose=dispose};
__aibrowseShared.readGuideDismissed=()=>life.isActive()&&binding.isCurrent()&&guideState.read();
__aibrowseShared.dismissGuide=()=>guideState.dismiss(()=>Promise.resolve(globalThis.__aibrowseTranslationHost.dismissGuide?.(input.authorization)),()=>life.isActive()&&binding.isCurrent());
__aibrowseShared.locales=input.locales??null;
__aibrowseShared.openOptions=()=>life.isActive()&&binding.isCurrent()?globalThis.__aibrowseTranslationHost.openOptions(input.authorization):Promise.resolve(false);
__aibrowseShared.queryPanel=()=>life.isActive()&&binding.isCurrent()?globalThis.__aibrowseTranslationHost.queryPanel(input.authorization):Promise.resolve(false);
__aibrowseShared.setPanel=open=>life.isActive()&&binding.isCurrent()?globalThis.__aibrowseTranslationHost.setPanel(input.authorization,open):Promise.resolve(false);
let phase='module';try{__aibrowseModule=${prepared.script};state.facade=facade;state.authorization=input.authorization;phase='run';return await Promise.race([__aibrowseModule.runContentMain().then(()=>life.isActive()),retired])}catch(error){state.dispose();const kind=error instanceof TypeError?'TypeError':error instanceof ReferenceError?'ReferenceError':error instanceof SyntaxError?'SyntaxError':'Error';const location=typeof error?.stack==='string'?error.stack.match(/<anonymous>:(\\d+):(\\d+)/):null;throw Error('翻译原客户端初始化失败['+phase+':'+kind+(location?':'+location[1]+':'+location[2]:'')+']')}
}
define(globalThis,'__aibrowseTranslationCommand',{writable:false,configurable:false,value:freeze(async(method,mode,expected)=>{
if(method==='activate')return activate(mode);
if(method==='dispose'){if(!mode||current?.authorization?.leaseId!==mode.leaseId||current?.authorization?.nonce!==mode.nonce)return false;current?.dispose();return true}
if(!expected||current?.authorization?.leaseId!==expected.leaseId||current?.authorization?.nonce!==expected.nonce)throw Error('翻译命令授权已失效');
if(!current?.facade)throw Error('翻译客户端未启用');
if(method==='prepareRefresh'){const refreshing=current;refreshing.beginRetirement();refreshing.pauseInputs();const previous=await refreshing.facade.dispatch('getPageStatus',{});if(current!==refreshing||previous?.ok!==true||!['Original','Translated','Translating','Error'].includes(previous.data))throw Error('翻译页面状态不可用');const restored=await refreshing.facade.dispatch('restorePage',{});if(current!==refreshing||restored?.ok!==true)throw Error('翻译页面还原未完成');return {ok:true,data:previous.data}}
if(method==='switchTranslationMode'){current.retireHover();if(mode!=='dual'&&mode!=='translation')throw Error('翻译模式无效');return current.facade.dispatch(method,{mode})}
if(method!=='translatePage'&&method!=='restorePage'&&method!=='getPageStatus')throw Error('翻译命令无效');if(method!=='getPageStatus')current.retireHover();return current.facade.dispatch(method,{});
})});return activate(${activation})})()`;
  return Object.freeze({ script, patches: prepared.patches, sha256: assetHash(script) });
}

/** Prepare fixed local program bytes; this does not grant a document or load the client. */
export function buildClientScript(assets: ClientAssets): {
  script: string;
  patches: readonly ClientPatch[];
  sha256: string;
} {
  verifyClientAssets(assets);
  let code = patchClientLifecycle(assets['content_main.js']);
  const patches: ClientPatch[] = [];
  const backgroundHelper = `const __aibrowseBackground=(${createClientBackgroundPolicy.toString()})();`;
  patches.push(
    Object.freeze({
      name: '本地后台只读条件闭包',
      beforeSha256: assetHash(''),
      afterSha256: assetHash(backgroundHelper),
    }),
  );
  const patch = (name: string, before: string, after: string) => {
    code = patchUnique(code, patchClientLifecycle(assets['content_main.js'], before), after);
    patches.push(
      Object.freeze({ name, beforeSha256: assetHash(before), afterSha256: assetHash(after) }),
    );
  };
  for (const interaction of CLIENT_INTERACTION_PATCHES)
    patch(interaction.name, interaction.before, interaction.after);
  for (const background of clientBackgroundPatches(assets['content_main.js'], 'content_main.js'))
    patch(background.name, background.before, background.after);
  for (const panel of CLIENT_PANEL_PATCHES) patch(panel.name, panel.before, panel.after);
  patch(CLIENT_LOCALE_PATCH.name, CLIENT_LOCALE_PATCH.before, CLIENT_LOCALE_PATCH.after);
  patch(CLIENT_GLOSSARY_PATCH.name, CLIENT_GLOSSARY_PATCH.before, CLIENT_GLOSSARY_PATCH.after);
  patch(
    '原浮球设置地址只表导航意图',
    'function sc(e){return Qe()||ln()||e?W.OPTIONS_URL:tt.runtime.getURL("options.html")}',
    'function sc(e){return "#aibrowse-translation-options"}',
  );
  patch(
    '原设置别名只表导航意图',
    'function i$(e=""){return tt&&tt.runtime&&tt.runtime.getURL?tt.runtime.getURL("options.html"):""}',
    'function i$(e=""){return "#aibrowse-translation-options"}',
  );
  patch(
    '原浮球真实设置链接保留可信事件',
    'onClick:s=>{s.stopPropagation(),a.href&&i&&i(a.href)}',
    'onClick:s=>{s.preventDefault();s.stopPropagation();if(!__aibrowseTrustedInput(s))return;a.href&&i&&i(a.href,s)}',
  );
  patch(
    '原浮球设置链接走固定宿主动作',
    'onLinkClick:A=>Ot(A)',
    'onLinkClick:(A,E)=>{if(A==="#aibrowse-translation-options#floating")__aibrowseOpenOptions(E)}',
  );
  patch(
    '固定原配置',
    'let e=tt.runtime.getURL("default_config.content.json");V7=await(await fetch(e)).json()',
    `V7=${JSON.stringify(JSON.parse(assets['default_config.content.json']))}`,
  );
  patch(
    '弹窗消费接点校验',
    'let g=c.detail;i.current=g.style||""',
    'let g=__aibrowseEventPolicy.popup(c.detail);if(!g)return;i.current=g.style||""',
  );
  patch(
    '浮球消费接点校验',
    'let i=r.detail;i?.open===void 0||i?.open===null?e(!t.current):e(i.open)',
    'let i=__aibrowseEventPolicy.popup(r.detail);if(!i)return;i.open===void 0||i.open===null?e(!t.current):e(i.open)',
  );
  patch(
    '网页消息不授配置与服务权限',
    'let n=t;I.debug("receive third party message",_m(n));let r=Ke()||e;if(n&&n.detail){let i;try{let o=JSON.parse(n.detail);',
    'let n=t;let r=Ke()||e;if(n&&n.detail){let i;try{let o=__aibrowseEventPolicy.thirdParty(n.detail);',
  );
  patch(
    '弹窗监听器对称清理',
    '()=>{globalThis.document.addEventListener(cd,u)}',
    '()=>{__aibrowseLife.resource(globalThis.document,"removeEventListener")(cd,u)}',
  );
  patch(
    '浮球监听器对称清理',
    '()=>{globalThis.document.addEventListener(cd,n)}',
    '()=>{__aibrowseLife.resource(globalThis.document,"removeEventListener")(cd,n)}',
  );
  patch(
    '原位写入节点账本',
    'g.nodeValue=p;continue}g.nodeValue=h}',
    '__aibrowseStructure.trustedTextMutation(g,()=>__aibrowseLedger.writeText(g,p));continue}__aibrowseStructure.trustedTextMutation(g,()=>__aibrowseLedger.writeText(g,h))}',
  );
  patch(
    '还原只信任私有账本',
    'let n=t.node;!n||!n.isConnected||n.nodeValue?.trim()==t.mapValue?.trim()&&(n.nodeValue=t.value)',
    'let n=t.node;if(n&&n.isConnected)__aibrowseStructure.trustedTextMutation(n,()=>__aibrowseLedger.restoreText(n))',
  );
  patch(
    '最终组合HTML经过渲染门',
    'i.innerHTML=Ri?.createHTML(u)||u,l&&Oce(i,l)',
    'i.replaceChildren(__aibrowseRenderGate.validateAndBuildTranslationFragment(u,{document,originalVariables:Object.values(t.variables||{}).filter(x=>x instanceof Node)})),l&&Oce(i,l)',
  );
  patch(
    '段落错误界面只登记真实新节点',
    'E&&Qce(i,E,C)',
    'E&&__aibrowseRenderParagraphError(i,E,C)',
  );
  patch(
    '标题写入可信属性账本',
    'document.title=EGe(W3,r.text)',
    '__aibrowseAttributes.writeTitle(EGe(W3,r.text))',
  );
  patch(
    '标题还原只信任实际节点账本',
    'e.rule.isTranslateTitle&&(document.title=W3)',
    'e.rule.isTranslateTitle&&__aibrowseAttributes.restoreTitle()',
  );
  patch(
    '输入教程提示保留原属性',
    'if(n==="attribute")e.setAttribute("placeholder",t)',
    'if(n==="attribute")__aibrowseAttributes.writePlaceholder(e,t)',
  );
  patch('移除ESM导出保留原模块', 'export{nor as runContentMain};', '');
  patch(
    '原还原命令等待完成',
    'else if(t==="restorePage")Ft.restorePage();',
    'else if(t==="restorePage")__aibrowseLife.resume(await __aibrowseLife.wait(Ft.restorePage()));',
  );
  for (const name of ['r2', 'ode', 'vme', 'Nde', 'c1', 'qx', 'Zx', 'fQ', 'LQ', 'AQ', 'jQ']) {
    const header = assets['content_main.js'].match(
      new RegExp(`function ${name}\\([^)]*\\)\\{`),
    )?.[0];
    if (!header) throw new Error('翻译提交接点缺失');
    patch(
      `永久实例提交门_${name}`,
      header,
      `${header}if(!__aibrowseLife.isActive())throw Error('翻译实例已失效');`,
    );
  }
  for (const name of ['r2', 'zp', 'o1', 'Nde', 'c1', 'gO']) {
    patch(`可信节点hook_${name}`, `function ${name}(`, `function __aibrowseRaw${name}(`);
  }
  const beforeInput = code;
  code = patchClientInput(code, assets['content_main.js']);
  patches.push(
    Object.freeze({
      name: '原输入操作身份及逐次编辑复验',
      beforeSha256: assetHash(beforeInput),
      afterSha256: assetHash(code),
    }),
  );
  const beforeHover = code;
  code = patchClientHover(code, assets['content_main.js']);
  patches.push(
    Object.freeze({
      name: '原悬停独立用途及原文提交复验',
      beforeSha256: assetHash(beforeHover),
      afterSha256: assetHash(code),
    }),
  );
  const beforeSelection = code;
  code = patchClientSelection(code, assets['content_main.js']);
  patches.push(
    Object.freeze({
      name: '原划词私有选区与本机纯翻译',
      beforeSha256: assetHash(beforeSelection),
      afterSha256: assetHash(code),
    }),
  );
  const beforeSubtitle = code;
  code = patchClientSubtitle(code, assets['content_main.js']);
  patches.push(
    Object.freeze({
      name: '原字幕私有媒体及原处理链接入',
      beforeSha256: assetHash(beforeSubtitle),
      afterSha256: assetHash(code),
    }),
  );
  const script = `(()=>{'use strict';
const __aibrowseGuard=globalThis.__aibrowseTranslationDocumentGuard;
${backgroundHelper}
const __aibrowseSharedState=typeof __aibrowseShared==='undefined'?null:__aibrowseShared;
const __aibrowseLife=__aibrowseSharedState?.life||(${createClientLifecycle.toString()})();
let __aibrowseRetiring=false,__aibrowseDisposing=false;
const __aibrowseTrustedInput=(${createClientTrustedInput.toString()})(__aibrowseLife);
const __aibrowseReadInputTarget=__aibrowseSharedState?.readInputTarget;
const __aibrowseQueryPanel=__aibrowseSharedState?.queryPanel,__aibrowseSetPanel=__aibrowseSharedState?.setPanel,__aibrowseSavePanelEntry=__aibrowseSharedState?.savePanelEntry,__aibrowseReadPanelEntry=__aibrowseSharedState?.readPanelEntry,__aibrowseReadGuideDismissed=__aibrowseSharedState?.readGuideDismissed,__aibrowseDismissGuide=__aibrowseSharedState?.dismissGuide;
const __aibrowsePanel=(${createClientPanelActions.toString()})(__aibrowseLife,__aibrowseTrustedInput,{query:()=>__aibrowseQueryPanel?.()??Promise.resolve(false),set:open=>__aibrowseSetPanel?.(open)??Promise.resolve(false),saveEntry:entry=>__aibrowseSavePanelEntry?.(entry)??Promise.resolve(false),readEntry:()=>__aibrowseReadPanelEntry?.(),readGuideDismissed:()=>__aibrowseReadGuideDismissed?.()??false,dismissGuide:()=>__aibrowseDismissGuide?.()??false});
const __aibrowseAddTermReferences=(${addClientTermReferences.toString()});
const __aibrowseOpenSettings=__aibrowseSharedState?.openOptions;
const __aibrowseOpenOptions=event=>{event?.preventDefault();if(!__aibrowseTrustedInput(event)||typeof __aibrowseOpenSettings!=='function')return Promise.resolve(false);return __aibrowseOpenSettings()};
const setTimeout=__aibrowseLife.resource(globalThis,'setTimeout'),clearTimeout=__aibrowseLife.resource(globalThis,'clearTimeout'),setInterval=__aibrowseLife.resource(globalThis,'setInterval'),clearInterval=__aibrowseLife.resource(globalThis,'clearInterval'),requestAnimationFrame=__aibrowseLife.resource(globalThis,'requestAnimationFrame'),cancelAnimationFrame=__aibrowseLife.resource(globalThis,'cancelAnimationFrame'),queueMicrotask=__aibrowseLife.resource(globalThis,'queueMicrotask'),MutationObserver=__aibrowseLife.resource(globalThis,'MutationObserver'),ResizeObserver=__aibrowseLife.resource(globalThis,'ResizeObserver'),IntersectionObserver=__aibrowseLife.resource(globalThis,'IntersectionObserver');
const __aibrowseNonce=__aibrowseGuard?.();
if(typeof __aibrowseNonce!=='string'||!/^[a-f0-9]{32}$/.test(__aibrowseNonce))throw Error('翻译文档尚未授权初始化');
if(!__aibrowseSharedState&&Object.prototype.hasOwnProperty.call(globalThis,'__aibrowseReadSourceProjection'))throw Error('翻译文档模块已装载');
const __aibrowseLedger=__aibrowseSharedState?.ledger||((MutationObserver)=>(${createSourceProjectionLedger.toString()})(document))(globalThis.MutationObserver);
const __aibrowseStructure=__aibrowseSharedState?.structure||((MutationObserver)=>(${createSourceStructureLedger.toString()})(document,__aibrowseLedger.inspectOriginal))(globalThis.MutationObserver);
const __aibrowseAttributes=__aibrowseSharedState?.attributes||((MutationObserver)=>(${createSourceAttributeLedger.toString()})(document))(globalThis.MutationObserver);
const __aibrowseEditableLedger=__aibrowseSharedState?.editableLedger||((MutationObserver)=>(${createEditableProjectionLedger.toString()})({document,registerGenerated:__aibrowseLedger.registerGeneratedTree,revokeProjection:__aibrowseLedger.revoke}))(globalThis.MutationObserver);
if(__aibrowseSharedState)__aibrowseSharedState.editableLedger=__aibrowseEditableLedger;
const __aibrowseInputTransport=__aibrowseSharedState?.inputTransport||{begin:async()=>{throw Error('输入翻译未授权')},fetch:async()=>{throw Error('输入翻译未授权')},cancel:async()=>false};
const __aibrowseEditable=(${createClientEditableGuard.toString()})({document,life:__aibrowseSharedState?.inputLife||__aibrowseLife,isTrustedInput:__aibrowseTrustedInput,transport:__aibrowseInputTransport,markEditing:__aibrowseEditableLedger.markEditing});
const __aibrowseInput=(${createClientInputGuard.toString()})({document,life:__aibrowseSharedState?.inputLife||__aibrowseLife,isTrustedInput:__aibrowseTrustedInput,transport:__aibrowseInputTransport,editable:__aibrowseEditable});
__aibrowseSharedState?.registerInputDispose?.(__aibrowseInput.dispose);
const __aibrowseHover=(${createClientHoverGuard.toString()})({document,life:__aibrowseSharedState?.inputLife||__aibrowseLife,isTrustedInput:__aibrowseTrustedInput,inspectOriginal:__aibrowseLedger.inspectOriginal,ownsRenderedText:__aibrowseLedger.ownsRenderedText,inspectDetachedOriginal:__aibrowseStructure.inspectDetachedOriginal,transport:__aibrowseSharedState?.hoverTransport||{begin:async()=>{throw Error('悬停翻译未授权')},fetch:async()=>{throw Error('悬停翻译未授权')},cancel:async()=>false}});
__aibrowseSharedState?.registerHoverDispose?.(__aibrowseHover.dispose);
__aibrowseSharedState?.registerHoverRetire?.(__aibrowseHover.retire);
const __aibrowseSelection=(${createClientSelectionGuard.toString()})({document,life:__aibrowseSharedState?.inputLife||__aibrowseLife,isTrustedInput:__aibrowseTrustedInput,inspectOriginal:__aibrowseLedger.inspectOriginal,registerGenerated:node=>__aibrowseLedger.registerGeneratedTree(node),revokeProjection:()=>__aibrowseLedger.revoke(),transport:__aibrowseSharedState?.selectionTransport||{begin:async()=>{throw Error('划词翻译未授权')},fetch:async()=>{throw Error('划词翻译未授权')},cancel:async()=>false}});
__aibrowseSharedState?.registerSelectionDispose?.(__aibrowseSelection.dispose);
__aibrowseSharedState?.registerSelectionRetire?.(__aibrowseSelection.retire);
const __aibrowseSubtitleContext=(${createNativeSubtitleContext.toString()})(__aibrowseSharedState?.subtitleEnabled===true);
const __aibrowseSubtitle=__aibrowseSharedState?.subtitleEnabled===true?(${createClientSubtitleGuard.toString()})({document,life:__aibrowseSharedState?.inputLife||__aibrowseLife,transport:__aibrowseSharedState.subtitleTransport,protocol:(${createTranslationSubtitleProtocol.toString()})(),formatter:(${createSubtitleMarkupProjector.toString()})(),settingsPolicy:(${createClientSubtitleSettingsPolicy.toString()})(),readContext:()=>__aibrowseSubtitleContext(Ke()),mount:(props,container)=>wu({ctx:props.ctx,props,videoContainer:container}),remove:host=>Pu(host),registerGenerated:node=>__aibrowseLedger.registerGeneratedTree(node),revokeProjection:()=>__aibrowseLedger.revoke()}):(${createDisabledClientSubtitleGuard.toString()})();
__aibrowseSharedState?.registerSubtitleDispose?.(__aibrowseSubtitle.dispose);
const __aibrowseRenderGate=(${createTranslationRenderGate.toString()})();
const __aibrowseEventPolicy=(${createClientEventPolicy.toString()})();
const __aibrowseDefine=Object.defineProperty,__aibrowseApply=Reflect.apply;
const __aibrowseConnectedGetter=Object.getOwnPropertyDescriptor(Node.prototype,'isConnected').get;
const __aibrowseParentGetter=Object.getOwnPropertyDescriptor(Node.prototype,'parentNode').get;
const __aibrowseChildrenGetter=Object.getOwnPropertyDescriptor(Node.prototype,'childNodes').get;
const __aibrowseLengthGetter=Object.getOwnPropertyDescriptor(NodeList.prototype,'length').get;
const __aibrowseItem=NodeList.prototype.item;
const __aibrowseConnected=n=>__aibrowseApply(__aibrowseConnectedGetter,n,[]);
const __aibrowseTargets=new WeakSet();const __aibrowseHasTarget=__aibrowseTargets.has.bind(__aibrowseTargets),__aibrowseAddTarget=__aibrowseTargets.add.bind(__aibrowseTargets);const __aibrowseParagraphs=__aibrowseSharedState?.paragraphs||[];
const __aibrowseTrack=p=>{if(!p)return;for(let i=0;i<__aibrowseParagraphs.length;i++)if(__aibrowseParagraphs[i]===p)return;if(__aibrowseParagraphs.length>=5000)throw Error('翻译段落账本预算耗尽');__aibrowseParagraphs[__aibrowseParagraphs.length]=p};
const __aibrowseMark=nodes=>{if(!nodes)return;for(let i=0;i<nodes.length;i++){const node=nodes[i];if(node&&__aibrowseConnected(node)&&__aibrowseHasTarget(node))__aibrowseLedger.markGenerated(node)}};
${code}
function r2(...args){const node=__aibrowseRawr2(...args);__aibrowseLedger.registerGeneratedTree(node);__aibrowseAddTarget(node);return node}
function zp(...args){const result=__aibrowseRawzp(...args);__aibrowseMark(args[3]);return result}
function o1(e){const result=__aibrowseRawo1(e);__aibrowseTrack(e.paragraph);__aibrowseMark(e.paragraph.targetNodes);return result}
function Nde(e,t,n){const capture=__aibrowseStructure.prepare(t.rootNodes||[]);const result=__aibrowseRawNde(e,t,n);__aibrowseStructure.attach(capture,t.targetNodes||[]);__aibrowseTrack(t);__aibrowseMark(t.targetNodes);return result}
function c1(e,t,n){const capture=__aibrowseStructure.prepare(t.rootNodes||[]);const result=__aibrowseRawc1(e,t,n);__aibrowseStructure.attach(capture,t.targetNodes||[]);__aibrowseTrack(t);__aibrowseMark(t.targetNodes);return result}
function gO(e){return __aibrowseStructure.trustedDisplayMutation(e,()=>__aibrowseRawgO(e))}
function __aibrowseRenderParagraphError(context,node,error){try{return Qce(context,node,error)}finally{__aibrowseLedger.registerGeneratedTree(node)}}
for(const name of Object.keys(PWe)){const original=PWe[name];PWe[name]=function(e){const result=original(e);__aibrowseTrack(e.paragraph);__aibrowseMark(e.paragraph.targetNodes);return result};}
const __aibrowseReadProjection=()=>{
if(__aibrowseGuard()!==__aibrowseNonce)throw Error('翻译文档已失效');
__aibrowseSelection.flushGenerated();
__aibrowseSubtitle.flushGenerated();
const editable=__aibrowseEditableLedger.project();
const entries=__aibrowseLedger.project();
const structures=__aibrowseStructure.project();
for(let pi=0;pi<__aibrowseParagraphs.length;pi++){const p=__aibrowseParagraphs[pi];let detached=false;const roots=p.rootNodes||[];for(let i=0;i<roots.length;i++)if(!__aibrowseConnected(roots[i]))detached=true;if(!detached)continue;const targets=p.targetNodes||[];for(let ti=0;ti<targets.length;ti++){const target=targets[ti];if(!__aibrowseConnected(target))continue;let n=target;const reverse=[];while(n!==document){const parent=__aibrowseApply(__aibrowseParentGetter,n,[]);if(!parent)throw Error('翻译节点已失效');const children=__aibrowseApply(__aibrowseChildrenGetter,parent,[]);const length=__aibrowseApply(__aibrowseLengthGetter,children,[]);let index=-1;for(let i=0;i<length;i++)if(__aibrowseApply(__aibrowseItem,children,[i])===n){index=i;break}if(index<0)throw Error('翻译节点已失效');reverse[reverse.length]=index;n=parent;if(reverse.length>256)throw Error('翻译节点深度越界')};const path=[];for(let i=reverse.length-1;i>=0;i--)path[path.length]=reverse[i];let entry;for(let i=0;i<entries.length;i++){const candidate=entries[i];if(candidate.path.length!==path.length)continue;let matches=true;for(let j=0;j<path.length;j++)if(candidate.path[j]!==path[j])matches=false;if(matches){entry=candidate;break}}if(entry){entry.mode='replacement';entry.text=''}else{if(entries.length>=5000)throw Error('翻译投影预算耗尽');entries[entries.length]={path,text:'',mode:'replacement'}}}}
for(let i=0;i<entries.length;i++){const entry=entries[i];if(entry.mode!=='replacement')continue;let target=document;for(let j=0;j<entry.path.length;j++){const children=__aibrowseApply(__aibrowseChildrenGetter,target,[]);target=__aibrowseApply(__aibrowseItem,children,[entry.path[j]])}for(let j=0;j<structures.length;j++)if(structures[j].target===target&&structures[j].forest){entry.mode='structure';entry.forest=structures[j].forest;break}}
const attributes=__aibrowseAttributes.project();for(let i=0;i<attributes.length;i++){if(entries.length>=5000)throw Error('翻译投影预算耗尽');entries[entries.length]=attributes[i]}
for(let i=entries.length-1;i>=0;i--){const entry=entries[i];let target=document;for(let j=0;j<entry.path.length;j++){const children=__aibrowseApply(__aibrowseChildrenGetter,target,[]);target=__aibrowseApply(__aibrowseItem,children,[entry.path[j]])}if(__aibrowseEditableLedger.touches(target)){entry.mode='exclude';entry.text='';delete entry.forest;delete entry.name;}}
const filtered=entries.filter((entry,index)=>!entries.some((ancestor,other)=>other!==index&&ancestor.mode==='exclude'&&ancestor.path.length<entry.path.length&&ancestor.path.every((value,at)=>entry.path[at]===value)));
if(editable.text||editable.selection){if(filtered.length>=5000)throw Error('翻译投影预算耗尽');filtered.push({mode:'current-ui',path:[],text:editable.text,selection:editable.selection})}
return {nonce:__aibrowseNonce,entries:filtered};};
if(__aibrowseSharedState)__aibrowseSharedState.registerProjection(__aibrowseReadProjection);else __aibrowseDefine(globalThis,'__aibrowseReadSourceProjection',{writable:false,configurable:false,value:__aibrowseReadProjection});
return Object.freeze({runContentMain:async()=>{await nor();__aibrowseSubtitle.start()},getControlledConfig:t0,refreshInputPreference(){if(__aibrowseLife.isActive())ia()},beginRetirement(){__aibrowseRetiring=true},dispose(){if(!__aibrowseLife.isActive()||__aibrowseDisposing)return;__aibrowseDisposing=true;__aibrowseRetiring=true;try{for(const cleanup of [()=>Uc(),()=>td.clearAllListeners(),()=>XYe(),()=>g$e(),()=>cwe()]){try{cleanup()}catch{}}}finally{__aibrowseSubtitle.dispose();__aibrowseInput.dispose();__aibrowseLife.dispose()}}});
})()`;
  return Object.freeze({ script, patches: Object.freeze(patches), sha256: assetHash(script) });
}

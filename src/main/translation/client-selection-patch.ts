import { assetHash } from './client-assets';
import { CLIENT_LIFECYCLE_SHA } from './client-lifecycle-plan';
import { patchClientLifecycle } from './client-lifecycle-patch';

/** Local pure-translation capability is private; original AI/Pro catalog metadata is unchanged. */
export function patchClientSelection(source: string, originalSource: string): string {
  if (assetHash(originalSource) !== CLIENT_LIFECYCLE_SHA) throw Error('划词原模块身份不符');
  const replace = (before: string, after: string) => {
    if (!source.includes(before)) {
      const offset = originalSource.indexOf(before);
      if (offset >= 0) {
        const prefix = originalSource.slice(0, offset),
          cookedPrefix = patchClientLifecycle(originalSource, prefix),
          cooked = patchClientLifecycle(originalSource, prefix + before);
        if (cooked.startsWith(cookedPrefix)) before = cooked.slice(cookedPrefix.length);
      }
    }
    const at = source.indexOf(before);
    if (at < 0 || source.indexOf(before, at + before.length) >= 0)
      throw Error('划词固定接点不唯一：' + before.slice(0, 70));
    source = source.slice(0, at) + after + source.slice(at + before.length);
  };
  replace('if(s!==go?.text){let u=lF(a);', '{let u=lF(a);');
  replace(
    'let t=go;if(!t?.text){Ig();return}',
    'let t=go;if(!t?.text||!__aibrowseSelection.claim(t)){Ig();return}',
  );
  replace('let o=await vhe(t,n);', 'let o=t;');
  replace(
    'let n=await Os({text:e.text||e.contextText,ctx:t});',
    'let n="en",selectionFallback=xr();if(t.sourceLanguage&&t.sourceLanguage!=="auto"?n=t.sourceLanguage:selectionFallback!=="auto"&&(n=selectionFallback),t.rule.enableServerDetectLanguage){let detected=await __aibrowseInputDetect({text:e.text||e.contextText});detected&&detected!=="auto"&&(n=detected)}',
  );
  replace(
    'r=>{if(r.type==="keydown"&&(cA=Mi.getPressedKeyCodes())',
    'r=>{if(!__aibrowseSelection.trusted(r))return;if(r.type==="keydown"&&(cA=Mi.getPressedKeyCodes())',
  );
  replace(
    'let a=Dg(e);uF({lastSelection:go,ctx:a,trigger:t})',
    'if(!__aibrowseSelection.intent(r,go))return;let a=Dg(e);uF({lastSelection:go,ctx:a,trigger:t})',
  );
  replace(
    'async function fhe({lastSelection:e,ctx:t,skipSameLanguageCheck:n=!1,iconMode:r,onTrigger:i}){',
    'async function fhe({lastSelection:e,ctx:t,skipSameLanguageCheck:n=!1,iconMode:r,onTrigger:i}){if(!__aibrowseSelection.claim(e))return;',
  );
  replace(
    'let f=h=>{if(i){phe(h,i),w1();return}',
    '__aibrowseSelection.bindControl(e,s,document.getElementById(S1));let f=h=>{if(!__aibrowseSelection.control(h,e)||!__aibrowseSelection.retireIcon(e,()=>w1()))return;if(i){phe(h,i),w1();return}',
  );
  replace(
    'y=()=>{h!==null&&clearTimeout(h),h=setTimeout(()=>{f(),h=null},b)}',
    'y=event=>{if(!__aibrowseSelection.control(event,e))return;h!==null&&clearTimeout(h),h=setTimeout(()=>{f(event),h=null},b)}',
  );
  const begin = source.indexOf('async function tT('),
    finish = source.indexOf('function ', begin + 18);
  if (begin < 0 || finish < 0) throw Error('划词tT边界缺失');
  source =
    source.slice(0, begin) +
    'async function tT({selection:e,ctx:t,trigger:n,options:r}){t=await __aibrowseSelection.open(e,t);let s=__aibrowseSelection.owned(t,{...t,usageScene:"selection"}),p={originalText:e.text.trim(),contextText:e.text,selectionRect:e.rect},service=__aibrowseSelection.service(s);if(document.querySelector(`#${as}`)){__aibrowseSelection.publish(s,{params:p,ctx:s,service});return}gA=q0e(s,p);let m=xhe;document.removeEventListener("mousedown",m);document.addEventListener("mousedown",m)}' +
    source.slice(finish);
  replace(
    'o=()=>{cb()||(Ca(!1),r.abort(),H0e(as))}',
    'o=()=>{__aibrowseSelection.retire();cb()||(Ca(!1),r.abort(),H0e(as))}',
  );
  replace(
    'style:ofe,attribute:iA}),o}',
    'style:ofe,attribute:iA}),__aibrowseSelection.bindModal(e,document.getElementById(as)),o}',
  );
  replace(
    'try{return Pc(e)}catch',
    'try{return __aibrowseSelection.has(e)?__aibrowseSelection.service(e):Pc(e)}catch',
  );
  const catalog =
    'wa(e,"translationService",e.config.interfaceLanguage,[],"selection").filter(c=>c.ai===!0&&c.config.supportFeatures?.includes("selectionTranslation"))';
  replace(
    catalog,
    '(__aibrowseSelection.has(e)?["google","bing","custom1"].map(id=>PC("translationService",id,e,e.config.interfaceLanguage)):wa(e,"translationService",e.config.interfaceLanguage,[],"selection").filter(c=>c.ai===!0&&c.config.supportFeatures?.includes("selectionTranslation")))',
  );
  replace(
    'n(l);let u=Pc(e);i(u)',
    'n(l);let u=__aibrowseSelection.has(e)?__aibrowseSelection.service(e):Pc(e);i(u)',
  );
  replace(
    'let a=ke(()=>Yd(t,o).filter(s=>s.services.length>0).filter(s=>s.id!=="custom"),[t])',
    'let a=ke(()=>__aibrowseSelection.has(e)?[{id:"local",name:"本机纯翻译",services:t}]:Yd(t,o).filter(s=>s.services.length>0).filter(s=>s.id!=="custom"),[t])',
  );
  const publicBridge =
    'return document.getElementById(as)?.removeEventListener(lm,$e),document.getElementById(as)?.addEventListener(lm,$e),()=>{document.getElementById(as)?.removeEventListener(lm,$e)}';
  replace(publicBridge, 'return __aibrowseSelection.subscribe($e)');
  replace(
    'let At=++O.current;s($e.id),Me({generalRule:{"selectionTranslation.add":{service:$e.id}}});let ct=Ce[b],Vt;',
    'let At=++O.current,ct=Ce[b],nextCtx;try{nextCtx=await __aibrowseSelection.switchService(ct.ctx,$e.id)}catch{return}if(At!==O.current)return;s($e.id);let Vt;',
  );
  replace(
    'ctx:ct.ctx,result:ur.result,visualBlocks:ct.result?.blocks||ct.visualBlocks,service:$e.id',
    'ctx:nextCtx,result:ur.result,visualBlocks:ct.result?.blocks||ct.visualBlocks,service:$e.id',
  );
  replace(
    'let G=await Os({text:z.params.contextText,ctx:z.ctx});x(G);',
    'if(!__aibrowseSelection.check(z.ctx))return;let G=await __aibrowseInputDetect({text:z.params.originalText});if(!__aibrowseSelection.check(z.ctx))return;x(G);',
  );
  replace(
    'if(Y.translationOptions.translationService==="bing-free"||!i0e(G,z.params.originalText)){',
    'if(__aibrowseSelection.has(z.ctx)||Y.translationOptions.translationService==="bing-free"||!i0e(G,z.params.originalText)){',
  );
  replace(
    're=nA({translation:Z,phonetic:"",definitions:[]},z);h(re)',
    're=nA({translation:Z,phonetic:"",definitions:[]},z);if(!__aibrowseSelection.check(z.ctx))return;h(re)',
  );
  replace(
    'd(dXe,{translationText:f?.translation||"",blocks:f?.blocks})',
    'd(dXe,{translationText:f?.translation||"",blocks:f?.blocks,localOwner:e.ctx})',
  );
  replace(
    'function dXe({translationText:e,blocks:t}){',
    'function dXe({translationText:e,blocks:t,localOwner}){if(localOwner&&!__aibrowseSelection.check(localOwner))return null;',
  );
  replace(
    'let Y=G instanceof Error&&G.name?G.name:',
    'if(!__aibrowseSelection.check(z.ctx))return;let Y=G instanceof Error&&G.name?G.name:',
  );
  replace(
    'async function zo(e,t){',
    'async function zo(e,t){if(__aibrowseSelection.has(t)&&e.service!==__aibrowseSelection.service(t))throw Error("划词服务与授权不符");',
  );
  replace(
    'async function o0e({translator:e,text:t,fromLanguage:n,targetLanguage:r,url:i,signal:o}){',
    'async function o0e({translator:e,text:t,fromLanguage:n,targetLanguage:r,url:i,signal:o}){if(__aibrowseSelection.has(e)){if(!__aibrowseSelection.check(e)||typeof e.translateList!=="function"||typeof t!=="string"||!t.length||t.length>32768)throw Error("划词翻译单项请求已失效");o.throwIfAborted();let local=await e.translateList({text:[t],from:n,to:r,url:i,options:{rawTextArrayLength:1,usageScene:"web_page"},signal:o});o.throwIfAborted();if(!__aibrowseSelection.check(e)||!local||!Array.isArray(local.text)||local.text.length!==1||Reflect.ownKeys(local.text).length!==2||!Object.hasOwn(local.text,"0")||typeof local.text[0]!=="string"||!local.text[0].length||local.text[0].length>32768)throw Error("划词翻译结果不符合单项协议");return local.text[0]}',
  );
  replace(
    'async translateList(t){let{from:n,to:r,text:i}=t;if(i.length===0)',
    'async translateList(t){const localSelectionOwned=__aibrowseSelection.has(this);let localSelectionSignal,localSelectionThrow;if(localSelectionOwned){if(!__aibrowseSelection.check(this))throw Error("划词翻译单项请求已失效");const signalData=Object.getOwnPropertyDescriptor(t,"signal");if(signalData&&!("value" in signalData)||!signalData&&"signal" in t)throw Error("划词翻译取消信号无效");localSelectionSignal=signalData?.value;if(localSelectionSignal!==undefined){const nativeSignal=Object.getPrototypeOf(new AbortController().signal),aborted=Object.getOwnPropertyDescriptor(nativeSignal,"aborted")?.get,throwAborted=Object.getOwnPropertyDescriptor(nativeSignal,"throwIfAborted")?.value;if(typeof aborted!=="function"||typeof throwAborted!=="function")throw Error("划词翻译取消信号无效");try{Reflect.apply(aborted,localSelectionSignal,[])}catch{throw Error("划词翻译取消信号无效")}Reflect.apply(throwAborted,localSelectionSignal,[]);localSelectionThrow=throwAborted}}let{from:n,to:r,text:i}=t;if(i.length===0)',
  );
  replace(
    'u=await this.request({url:s.toString(),headers:this.buildRequestHeaders(),body:JSON.stringify(l),method:"POST",timeout:this.requestTimeout,retry:this.retry,credentials:"omit",signal:t.signal});',
    'u=await this.request(localSelectionOwned?{url:s.toString(),headers:this.buildRequestHeaders(),body:JSON.stringify(l),method:"POST",timeout:this.requestTimeout,retry:this.retry,credentials:"omit"}:{url:s.toString(),headers:this.buildRequestHeaders(),body:JSON.stringify(l),method:"POST",timeout:this.requestTimeout,retry:this.retry,credentials:"omit",signal:t.signal});if(localSelectionOwned){if(!__aibrowseSelection.check(this))throw Error("划词翻译单项请求已失效");if(localSelectionSignal!==undefined)Reflect.apply(localSelectionThrow,localSelectionSignal,[])}',
  );
  replace(
    'usageScene:t.usageScene},!1),await c.init(),c',
    'usageScene:t.usageScene},!1),__aibrowseSelection.has(t)&&__aibrowseSelection.owned(t,c),await c.init(),c',
  );
  replace(
    'async request(t){if(this.translationOptions.usageScene==="mouse_hover")',
    'async request(t){if(this.translationOptions.usageScene==="selection")return __aibrowseSelection.fetch(this,t);if(this.translationOptions.usageScene==="mouse_hover")',
  );
  return source;
}

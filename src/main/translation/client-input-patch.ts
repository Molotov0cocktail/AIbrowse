import { patchClientLifecycle } from './client-lifecycle-patch';
import { assetHash } from './client-assets';
import { CLIENT_LIFECYCLE_SHA } from './client-lifecycle-plan';

/** Narrow edits inside pinned named functions; caller verifies the complete asset SHA first. */
export function patchClientInput(source: string, originalSource?: string): string {
  if (originalSource !== undefined && assetHash(originalSource) !== CLIENT_LIFECYCLE_SHA)
    throw Error('生命周期原模块身份不符');
  let originalScope = originalSource;
  const unique = (text: string, before: string, after: string) => {
    if (!text.includes(before) && originalSource && originalScope) {
      const offset = originalScope.indexOf(before);
      if (offset < 0 || originalScope.indexOf(before, offset + before.length) >= 0)
        throw Error('固定原输入生命周期接点不唯一');
      const prefix = originalScope.slice(0, offset);
      const cookedPrefix = prefix ? patchClientLifecycle(originalSource, prefix) : '';
      const cooked = patchClientLifecycle(originalSource, prefix + before);
      if (!cooked.startsWith(cookedPrefix)) throw Error('输入生命周期接点跨越不支持边界');
      before = cooked.slice(cookedPrefix.length);
    }
    const start = text.indexOf(before);
    if (start < 0 || text.indexOf(before, start + before.length) >= 0)
      throw Error('固定原输入接点不唯一');
    return text.slice(0, start) + after + text.slice(start + before.length);
  };
  const scope = (start: string, end: string, edits: readonly (readonly [string, string])[]) => {
    const begin = source.indexOf(start),
      finish = source.indexOf(end, begin + start.length);
    if (begin < 0 || finish < 0 || source.indexOf(start, begin + start.length) >= 0)
      throw Error('固定原输入函数边界不唯一');
    let body = source.slice(begin, finish);
    if (originalSource) {
      const originalBegin = originalSource.indexOf(start);
      const originalEnd = originalSource.indexOf(end, originalBegin + start.length);
      if (originalBegin < 0 || originalEnd < 0) throw Error('固定原输入原函数不存在');
      originalScope = originalSource.slice(originalBegin, originalEnd);
    }
    for (const [before, after] of edits) body = unique(body, before, after);
    source = source.slice(0, begin) + body + source.slice(finish);
    originalScope = originalSource;
  };
  const quiet = 'const I={debug(){},error(){}};';
  scope('async function Tt(', 'function tNe(', [
    [
      'async function Tt(e){',
      'function __aibrowseInputDetect(options){return Tt({...options,serverDetect:!1,logPrefix:void 0},(kind,value)=>kind==="google-model"?"auto":yb(kind==="background"?"js-lib":kind,value))}async function Tt(e,detector=yb){',
    ],
    ['await yb("locale-chinese",i)', 'await detector("locale-chinese",i)'],
    ['await yb("google-model",i)', 'await detector("google-model",i)'],
    ['await yb("background",i)', 'await detector("background",i)'],
    ['let c=await yb("js-lib",i)', 'let c=await detector("js-lib",i)'],
    ['let u=await yb("js-lib",i)', 'let u=await detector("js-lib",i)'],
  ]);
  scope('async function v9(', 'function tce(', [
    ['async function v9(e){', 'async function v9(e,detector=Tt){'],
    ['Tt({text:r})', 'detector({text:r})'],
  ]);
  scope('async function yKe(', 'function Fme(', [
    ['Tt({', '__aibrowseInputDetect({'],
    ['v9(e.rule)', 'v9(e.rule,__aibrowseInputDetect)'],
  ]);
  source = unique(source, 'async function yKe(e,t,n,r){', 'async function yKe(e,t,n,r){' + quiet);
  source = unique(
    source,
    'B$e(o).catch(a=>{})',
    '(o.type==="command"&&o.command==="translateInputBox"?(async()=>{if(!e.config.enableInputTranslation||ui(e)||co)return;let token=__aibrowseInput.begin(i,e,Ag(document,e.rule.enableInputDeepActive));if(token?.kind==="value"||token?.kind==="editable")return Cme(token.ctx)})():B$e(o)).catch(a=>{})',
  );
  scope('function eKe(', 'async function Cme(', [
    ['function eKe(e,t){', 'function eKe(e,t){' + quiet],
    ['let v=Fn(p)||"";', 'if(!__aibrowseInput.canCapture(c,p))return;let v=Fn(p)||"";'],
    [
      'if(!Ame(S.lastContentLine,n,"input").matched){Wp();return}',
      'if(!Ame(S.lastContentLine,n,"input").matched){Wp();return}let inputCapture=__aibrowseInput.capture(c,e,p);if(!inputCapture)return;',
    ],
    [
      'M2(c,e,t,n,{requestId:E,trigger:"input_trigger_key"})',
      'M2(c,inputCapture,t,n,{requestId:E,trigger:"input_trigger_key"})',
    ],
    [
      'M2(c,e,t,n,{trigger:"input_trigger_key"})',
      '(()=>{let inputToken=__aibrowseInput.begin(c,e,p);if(inputToken?.kind==="value"||inputToken?.kind==="editable")return M2(c,inputToken.ctx,t,n,{trigger:"input_trigger_key"})})()',
    ],
  ]);
  scope('function Sw(', 'function Mme(', [['function Sw(e,t){', 'function Sw(e,t){' + quiet]]);
  scope('async function Cme(', 'async function Aw(', [
    [
      'async function Cme(e,t=window,n){',
      'async function Cme(e,t=window,n){' + quiet + 'if(!__aibrowseInput.check(e))return;',
    ],
  ]);
  scope('async function M2(', 'var xw=', [
    [
      'async function M2(e,t,n,r,i={}){',
      'async function M2(e,t,n,r,i={}){' +
        quiet +
        'if(ui(t))return;if(co){e?.preventDefault&&e.preventDefault();return}if(!__aibrowseInput.has(t)){if(__aibrowseInput.captured(t)){if(!__aibrowseInput.promote(t))return}else{let token=__aibrowseInput.begin(e,t,Ag(n.document,t.rule.enableInputDeepActive));if(token?.kind!=="value"&&token?.kind!=="editable")return;t=token.ctx}}if(!__aibrowseInput.check(t))return;',
    ],
  ]);
  scope('async function Ome(', 'async function Bme(', [
    [
      'async function Ome(e){',
      'async function Ome(e){' + quiet + 'if(!__aibrowseInput.check(e.ctx))return{status:"stale"};',
    ],
  ]);
  scope('async function L2(', 'async function Ome(', [
    [
      'async function L2(e){',
      'async function L2(e){' + quiet + 'if(!__aibrowseInput.check(e.ctx))return;',
    ],
    [
      'n=()=>t!==qo||ui(e.ctx)',
      'n=(inputOwner=e.ctx)=>!__aibrowseInput.check(inputOwner)||t!==qo||ui(e.ctx)',
    ],
    ['k=B=>n()?', 'k=(B,inputOwner=r)=>n(inputOwner)?'],
    ['Bme({translateContent:a', 'Bme(__aibrowseInput.owned(inputOwner,{translateContent:a'],
    ['suppressLoading:b,onErrorRetry:E})', 'suppressLoading:b,onErrorRetry:E}))'],
    ['R=async(B,D={})=>{', 'R=async(B,D={})=>{let inputOwner=D.inputOwner||r;'],
    ['await p?.()===!1||n()', 'await p?.()===!1||n(inputOwner)'],
    [
      'previousWrittenText:w,expectedWrittenText:F}',
      'previousWrittenText:w,expectedWrittenText:F,inputOwner}',
    ],
    ['(w=F,x2(o),!0)', '(w=F,x2(o),__aibrowseInput.remember(inputOwner),!0)'],
    ['N=async(B,D,F)=>{n()', 'N=async(B,D,F,inputOwner=r)=>{n(inputOwner)'],
    [
      '!await D2(r,i,o,B,w?{forceReplace:!0,strictReplace:!0,previousText:w}:{forceReplace:!0})',
      '!(__aibrowseInput.isEditable(inputOwner)?__aibrowseInput.undoEditable(inputOwner,o):await D2(inputOwner,i,o,B,w?{forceReplace:!0,strictReplace:!0,previousText:w}:{forceReplace:!0}))',
    ],
    [
      '(w=B,x2(o),v.currentTargetLang=D',
      '(w=B,x2(o),__aibrowseInput.remember(inputOwner),v.currentTargetLang=D',
    ],
    ['onUndo:()=>N(x,S,C)', 'onUndo:inputOwner=>N(x,S,C,inputOwner)'],
    ['_=async B=>{', '_=async(B,inputOwner)=>{if(!inputOwner||n(inputOwner))return;'],
    ['O=async B=>{', 'O=async(B,inputOwner)=>{'],
    [
      'let D=await Ht();D.inputTargetLanguage!==B&&await mn({...D,inputTargetLanguage:B}),r.config.inputTargetLanguage=B',
      'if(!await __aibrowseInput.commitTarget(inputOwner,B))return;ia();r.config.inputTargetLanguage=B',
    ],
    [
      'await O(v.currentTargetLang),y?.(v.currentTargetLang),VO(F.targetLang,r,"manual"),L(),sme()',
      'await O(v.currentTargetLang,inputOwner),n(inputOwner)||(y?.(v.currentTargetLang),VO(F.targetLang,r,"manual"),L(),sme())',
    ],
    ['()=>void _(B)', '()=>void _(B,inputOwner)'],
    ['let F=await k(B);n()', 'let F=await k(B,inputOwner);n(inputOwner)'],
    ['R(F.text,{prepareRetarget:!0})', 'R(F.text,{prepareRetarget:!0,inputOwner})'],
  ]);
  scope('async function Cme(', 'async function Aw(', [
    [
      'D2(e,t,s,v.expectedWrittenText,Rme(v))',
      'D2(v.inputOwner||e,t,s,v.expectedWrittenText,Rme(v))',
    ],
  ]);
  scope('async function M2(', 'var xw=', [
    [
      'D2(t,n,a,S.expectedWrittenText,Rme(S))',
      'D2(S.inputOwner||t,n,a,S.expectedWrittenText,Rme(S))',
    ],
  ]);
  scope('function VYe(', 'async function GYe(', [
    [
      'u=>{u.stopPropagation(),!(!Fs||gu)',
      'u=>{if(!__aibrowseInput.canExpand(u,t))return;u.stopPropagation(),!(!Fs||gu)',
    ],
    ['o.body.appendChild(a),m1=', 'o.body.appendChild(a),__aibrowseInput.bindBar(t,a,[s]),m1='],
  ]);
  scope('function HO(', 'function VO(', [
    [
      'let w=Cg.onUndo;',
      'let inputOwner=__aibrowseInput.control(C,i);if(!inputOwner)return;let w=Cg.onUndo;',
    ],
    ['Promise.resolve(w())', 'Promise.resolve(w(inputOwner))'],
    ['s.body.appendChild(l)', 's.body.appendChild(l),__aibrowseInput.bindBar(i,l,[f,y,S])'],
  ]);
  scope('function T2(', 'function WYe(', [
    [
      'a=>{a.stopPropagation()',
      'a=>{let inputOwner=!(r===v2||gu)&&__aibrowseInput.control(a,e.ctx);a.stopPropagation()',
    ],
    ['!(r===v2||gu)&&YYe(e,r)', 'inputOwner&&YYe(e,r,inputOwner)'],
    [
      'e.menuList.appendChild(o)}',
      'e.menuList.appendChild(o),__aibrowseInput.bindBar(e.ctx,e.host,[o])}',
    ],
  ]);
  scope('async function YYe(', 'function KYe(', [
    ['async function YYe(e,t){', 'async function YYe(e,t,inputOwner){if(!inputOwner)return;'],
    ['await dw?.(t)', 'await dw?.(t,inputOwner)'],
  ]);
  scope('async function Bme(', 'async function hKe(', [
    ['Tt({', '__aibrowseInputDetect({'],
    [
      'async function Bme(e){',
      'async function Bme(e){' + quiet + 'await __aibrowseInput.prepare(e,e.targetLang);',
    ],
    ['n=()=>t!==qo||ui()', 'n=()=>!__aibrowseInput.check(e)||t!==qo||ui()'],
    ['let f=tu(g.config);', 'let f=__aibrowseInput.fallback(e,i);'],
    [
      'yl(h,{...g,usageScene:"input",isRichTranslate:!1,translationService:m})',
      'yl(h,__aibrowseInput.owned(e,{...g,usageScene:"input",isRichTranslate:!1,translationService:m}))',
    ],
  ]);
  scope('async function Pze(', 'function Lh(', [
    [
      'if(r&&A5[r])return A5[r]',
      'if(e.usageScene==="input")__aibrowseInput.require(e);if(e.usageScene!=="input"&&r&&A5[r])return A5[r]',
    ],
    [
      'return await l.init(),A5[r]=l,l',
      'return e.usageScene==="input"&&__aibrowseInput.inherit(e,l),await l.init(),e.usageScene!=="input"&&(A5[r]=l),l',
    ],
  ]);
  source = unique(
    source,
    'async request(t){let n=this.withDefaultRequestCredentials(t);',
    'async request(t){if(this.translationOptions.usageScene==="input")return __aibrowseInput.fetch(this,t);let n=this.withDefaultRequestCredentials(t);',
  );
  scope('async function D2(', 'function _me(', [
    [
      'async function D2(e,t,n,r,i={}){',
      'async function D2(e,t,n,r,i={}){' +
        quiet +
        '__aibrowseInput.require(e);if(__aibrowseInput.isEditable(e))return __aibrowseInput.writeEditable(e,n,Mme(e.config,r,n,i).text,"whole");',
    ],
    ['let a=lKe(t,n)', 'let a=__aibrowseInput.step(e,"select",()=>lKe(t,n),"",[0,n.value.length])'],
    ['if(await Na(50),o!==qo||ui(e))', 'if(await Na(50),!__aibrowseInput.check(e)||o!==qo||ui(e))'],
    ['c=Mme(e.config,r,n,i)', 'c=__aibrowseInput.owned(e,Mme(e.config,r,n,i))'],
    [
      't.document.execCommand("delete")',
      '__aibrowseInput.step(e,"delete",()=>t.document.execCommand("delete"))',
    ],
    [
      'if(o!==qo||ui(e))return!1;await p(c,n)',
      'if(!__aibrowseInput.check(e)||o!==qo||ui(e))return!1;await p(c,n);__aibrowseInput.require(e)',
    ],
  ]);
  scope('async function Dme(', 'async function Lme(', [
    [
      't.value&&t.select()',
      't.value&&__aibrowseInput.step(e,"select",()=>t.select(),"",[0,t.value.length])',
    ],
    [
      'document.execCommand("insertText",!1,e.text.replace(/\\n/g,"\\r"))',
      '__aibrowseInput.step(e,"insert",()=>document.execCommand("insertText",!1,e.text.replace(/\\n/g,"\\r")),e.text.replace(/\\n/g,"\\r"))',
    ],
    ['(t.value=e.text)', '__aibrowseInput.step(e,"replace",()=>t.value=e.text,e.text)'],
  ]);
  scope('async function Lme(', 'var Pme=', [
    ['t.value=e.text', '__aibrowseInput.step(e,"replace",()=>t.value=e.text,e.text)'],
    ['await Na(20)', 'await Na(20),__aibrowseInput.require(e)'],
  ]);
  scope('async function kme(', 'async function Ime(', [
    [
      'n.dispatchEvent(new ClipboardEvent("paste",{clipboardData:r,bubbles:!0,cancelable:!0}))',
      '__aibrowseInput.step(t,"replace",()=>n.dispatchEvent(new ClipboardEvent("paste",{clipboardData:r,bubbles:!0,cancelable:!0})),t.text)',
    ],
    ['await Na(10);', 'await Na(10);__aibrowseInput.require(t);'],
    [
      'r.clearData(),await Na(10)',
      'r.clearData(),__aibrowseInput.require(t),await Na(10),__aibrowseInput.require(t)',
    ],
  ]);
  scope('async function Ime(', 'async function Dme(', [
    ['t.dispatchEvent(n)', '__aibrowseInput.step(e,"replace",()=>t.dispatchEvent(n),e.text)'],
    ['async function Ime(e,t){', 'async function Ime(e,t){__aibrowseInput.require(e);'],
    ['await Na(10)', 'await Na(10),__aibrowseInput.require(e)'],
  ]);
  scope('async function Aw(', 'var Qp,', [
    [
      'async function Aw(e,t,n,r,i){',
      'async function Aw(e,t,n,r,i){' + quiet + 'if(!__aibrowseInput.check(e))return;',
    ],
    [
      'let O=L.expectedWrittenText;return h?',
      'let O=L.expectedWrittenText;if(!h&&__aibrowseInput.isEditable(L.inputOwner||e))return __aibrowseInput.writeEditable(L.inputOwner||e,p,Mme(e.config,O,p).text,"selection");return h?',
    ],
    [
      'f.focus(),f.setSelectionRange(b.start,b.end)',
      '__aibrowseInput.step(e,"observe",()=>f.focus()),__aibrowseInput.step(e,"select",()=>f.setSelectionRange(b.start,b.end),"",[b.start,b.end])',
    ],
    [
      'f.dispatchEvent(v),!v.defaultPrevented',
      'f.dispatchEvent(v),__aibrowseInput.require(e),!v.defaultPrevented',
    ],
    [
      'p.document.execCommand("delete",!1)',
      '__aibrowseInput.step(e,"delete",()=>p.document.execCommand("delete",!1))',
    ],
    [
      'f.dispatchEvent(C),!C.defaultPrevented',
      'f.dispatchEvent(C),__aibrowseInput.require(e),!C.defaultPrevented',
    ],
    [
      'p.document.execCommand("insertText",!1,h)',
      '__aibrowseInput.step(e,"insert",()=>p.document.execCommand("insertText",!1,h),h)',
    ],
    ['f.dispatchEvent(w)', 'f.dispatchEvent(w),__aibrowseInput.require(e)'],
    [
      'f.setSelectionRange(b.start,x)',
      '__aibrowseInput.step(e,"select",()=>f.setSelectionRange(b.start,x),"",[b.start,x])',
    ],
  ]);
  return unique(
    source,
    'function tu(e){return e.rawUserConfig?.inputTargetLanguage,e.inputTargetLanguage}',
    'function tu(e){return e.rawUserConfig?.inputTargetLanguage,typeof __aibrowseReadInputTarget==="function"?__aibrowseReadInputTarget()??e.inputTargetLanguage:e.inputTargetLanguage}',
  );
}

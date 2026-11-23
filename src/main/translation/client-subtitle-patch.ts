import { assetHash } from './client-assets';
import { CLIENT_LIFECYCLE_SHA } from './client-lifecycle-plan';
import { patchClientLifecycle } from './client-lifecycle-patch';

/** The original processing chain remains intact; only private owners can use the subtitle port. */
export function patchClientSubtitle(source: string, originalSource: string): string {
  if (assetHash(originalSource) !== CLIENT_LIFECYCLE_SHA) throw Error('字幕原模块身份不符');
  const cooked = (value: string) => {
    const at = originalSource.indexOf(value);
    if (at < 0) return value;
    const prefix = originalSource.slice(0, at),
      head = patchClientLifecycle(originalSource, prefix);
    const full = patchClientLifecycle(originalSource, prefix + value);
    if (!full.startsWith(head)) throw Error('字幕生命周期片段不支持');
    return full.slice(head.length);
  };
  const scope = (start: string, end: string, edits: readonly (readonly [string, string])[]) => {
    const offset = source.indexOf(start),
      finish = source.indexOf(end, offset + start.length);
    if (offset < 0 || finish < 0 || source.indexOf(start, offset + start.length) >= 0)
      throw Error('字幕函数边界不唯一');
    let body = source.slice(offset, finish);
    for (const [rawBefore, after] of edits) {
      const before = body.includes(rawBefore) ? rawBefore : cooked(rawBefore),
        at = body.indexOf(before);
      if (at < 0 || body.indexOf(before, at + before.length) >= 0)
        throw Error('字幕固定接点不唯一:' + start + ':' + rawBefore);
      body = body.slice(0, at) + after + body.slice(at + before.length);
    }
    source = source.slice(0, offset) + body + source.slice(finish);
  };
  scope('async function _5e(', 'async function gH(', [
    ['async function _5e(e){', 'async function _5e(e){return __aibrowseSubtitle.start();'],
  ]);
  scope('function eCe(', 'function Edt(', [
    [
      'C=we(()=>{S(),wA(e.ctx,i.current,e.lang,e.pageUrl)},[S,e])',
      'C=we(()=>{if(!__aibrowseSubtitle.current(e))return;S(),wA(e.ctx,i.current.map(cue=>({...cue})),e.lang,e.pageUrl)},[S,e])',
    ],
    [
      'i.current=ZSe(i.current,e.subtitleItems)',
      'i.current=__aibrowseSubtitle.merge(e,i.current,e.subtitleItems)',
    ],
    [
      'i.current=ZSe(i.current,N.subtitleItems)',
      'i.current=__aibrowseSubtitle.merge(e,i.current,N.subtitleItems)',
    ],
    [
      'return globalThis.addEventListener(D8,k),()=>{globalThis.removeEventListener(D8,k)}',
      'return __aibrowseSubtitle.subscribe(e,k)',
    ],
    [
      '()=>{B=!1,v.current===Me',
      '()=>{B=!1,r?.removeEventListener("timeupdate",pe),v.current===Me',
    ],
    [
      'async function E(k){let R=',
      'async function E(k){if(!__aibrowseSubtitle.current(e))return;let R=',
    ],
    [
      'if(!R.length)return;R.forEach',
      'if(!R.length)return;const __subtitleRequest=__aibrowseSubtitle.request(e,R);if(!__subtitleRequest)return;R.forEach',
    ],
    [
      'let P=vz({...e.ctx,subtitleTranslateService:d4},N,e.lang,e.isLive,',
      'let P=__aibrowseSubtitle.callVz(__subtitleRequest,vz,{...e.ctx,subtitleTranslateService:d4},N,e.lang,e.isLive,',
    ],
    [
      'B=vz(e.ctx,N,e.lang,e.isLive,',
      'B=__aibrowseSubtitle.callVz(__subtitleRequest,vz,e.ctx,N,e.lang,e.isLive,',
    ],
    [
      'vz({...e.ctx,subtitleTranslateService:U},N,e.lang,e.isLive,',
      '__aibrowseSubtitle.callVz(__subtitleRequest,vz,{...e.ctx,subtitleTranslateService:U},N,e.lang,e.isLive,',
    ],
    [
      'L8(R,j,t("translateFail"))',
      '__aibrowseSubtitle.currentRequest(__subtitleRequest)&&L8(R,j,t("translateFail"))',
    ],
    [
      'L8(R,[P.map(ma)],t("translateFail"))',
      '__aibrowseSubtitle.currentRequest(__subtitleRequest)&&L8(R,[P.map(ma)],t("translateFail"))',
    ],
    [
      'L8(R,[],l4(e.ctx,B,"html"))',
      '__aibrowseSubtitle.currentRequest(__subtitleRequest)&&L8(R,[],l4(e.ctx,B,"html"))',
    ],
  ]);
  scope('async function vz(', 'function kdt(', [
    [
      'Cr(l,{...e,isRichTranslate:!1,translationService:e.subtitleTranslateService,usageScene:s},i)',
      'Cr(l,__aibrowseSubtitle.inherit(e,{...e,isRichTranslate:!1,translationService:e.subtitleTranslateService,usageScene:s}),i)',
    ],
  ]);
  scope('async function Cr(', 'function ', [
    [
      'let a=pp()??null;',
      'if(__aibrowseSubtitle.hasOwner(t)){__aibrowseSubtitle.bindSentences(t,e.sentences);await __aibrowseSubtitle.prepare(t,t.targetLanguage)}let a=pp()??null;',
    ],
    [
      'D.multipleTranslate(',
      '(__aibrowseSubtitle.hasOwner(t)?__aibrowseSubtitle.multipleTranslate.bind(__aibrowseSubtitle,t,D):D.multipleTranslate.bind(D))(',
    ],
    [
      'if(await Rse(t.config.sensitiveConfig,fe,ue,!0),Ce=fe?.text,',
      `${cooked('await Rse(t.config.sensitiveConfig,fe,ue,!0)')};if(__aibrowseSubtitle.hasOwner(t)&&!__aibrowseSubtitle.currentOwner(t))return;if(Ce=fe?.text,`,
    ],
    [
      'if(n&&n(ce,fe,ue),Ce&&',
      'if(__aibrowseSubtitle.hasOwner(t)&&!__aibrowseSubtitle.currentOwner(t))return;if(n&&n(ce,fe,ue),Ce&&',
    ],
    [
      'let Me=e.sentences[pe];if(ue.status===',
      'let Me=e.sentences[pe];if(__aibrowseSubtitle.hasOwner(t)&&!__aibrowseSubtitle.currentOwner(t))return;if(ue.status===',
    ],
  ]);
  scope('async function Pze(', 'function Lh(', [
    [
      'if(e.usageScene!=="mouse_hover"&&e.usageScene!=="input"&&r&&A5[r])',
      'if(!__aibrowseSubtitle.hasOwner(e)&&e.usageScene!=="mouse_hover"&&e.usageScene!=="input"&&r&&A5[r])',
    ],
    [
      'return e.usageScene==="mouse_hover"&&__aibrowseHover.inherit(e,l),',
      'return __aibrowseSubtitle.hasOwner(e)&&__aibrowseSubtitle.inherit(e,l),e.usageScene==="mouse_hover"&&__aibrowseHover.inherit(e,l),',
    ],
    [
      'e.usageScene!=="mouse_hover"&&e.usageScene!=="input"&&(A5[r]=l)',
      '!__aibrowseSubtitle.hasOwner(e)&&e.usageScene!=="mouse_hover"&&e.usageScene!=="input"&&(A5[r]=l)',
    ],
  ]);
  scope('function Ndt(', 'var wz=', [
    [
      'dangerouslySetInnerHTML:{__html:S}',
      'dangerouslySetInnerHTML:{__html:__aibrowseSubtitle.markup(e,S)}',
    ],
    [
      'dangerouslySetInnerHTML:{__html:C||""}',
      'dangerouslySetInnerHTML:{__html:__aibrowseSubtitle.markup(e,C||"")}',
    ],
  ]);
  scope('function wu(', 'function ', [
    ['s?R8(s):nd(i);', '__aibrowseSubtitle.prepareParent(n,s,()=>{s?R8(s):nd(i)});'],
    [
      'if(r?l=lt(n.videoSelector||"video",r):l=lt(n.videoSelector||"video"),',
      'if(l=__aibrowseSubtitle.selectVideo(n,r,()=>r?lt(n.videoSelector||"video",r):lt(n.videoSelector||"video")),',
    ],
    ['Component:Ndt,props:', 'Component:__aibrowseSubtitle.componentFor(n,Ndt),props:'],
  ]);
  scope('function Ro(', 'function ', [
    [
      'c&&Pu(c);let g=document.createElement("div");',
      '__aibrowseSubtitle.prepareRoot(n,()=>{c&&Pu(c)});let g=document.createElement("div");',
    ],
    [
      'let m=g.attachShadow({mode:"open"});',
      'let m=g.attachShadow({mode:"open"});__aibrowseSubtitle.onRoot(n,g,m);',
    ],
  ]);
  const before = 'async request(t){if(this.translationOptions.usageScene==="selection")';
  if (source.split(before).length !== 2) throw Error('字幕受控请求接点不唯一');
  return source.replace(
    before,
    'async request(t){if(__aibrowseSubtitle.hasOwner(this))return __aibrowseSubtitle.fetch(this,t);if(this.translationOptions.usageScene==="selection")',
  );
}

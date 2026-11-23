import { assetHash } from './client-assets';
import { CLIENT_LIFECYCLE_SHA } from './client-lifecycle-plan';
import { patchClientLifecycle } from './client-lifecycle-patch';

/** Apply after the input patch. Every edit remains bound to the pinned original function. */
export function patchClientHover(source: string, originalSource: string): string {
  if (assetHash(originalSource) !== CLIENT_LIFECYCLE_SHA) throw Error('悬停原模块身份不符');
  const scope = (start: string, end: string, edits: readonly (readonly [string, string])[]) => {
    const offset = source.indexOf(start),
      finish = source.indexOf(end, offset + start.length);
    if (offset < 0 || finish < 0 || source.indexOf(start, offset + start.length) >= 0)
      throw Error('悬停函数边界不唯一');
    let body = source.slice(offset, finish);
    for (const [originalBefore, after] of edits) {
      let before = originalBefore;
      if (!body.includes(before)) {
        const originalOffset = originalSource.indexOf(before);
        if (originalOffset < 0) throw Error('悬停原接点缺失');
        const prefix = originalSource.slice(0, originalOffset);
        const cookedPrefix = patchClientLifecycle(originalSource, prefix);
        const cooked = patchClientLifecycle(originalSource, prefix + before);
        if (!cooked.startsWith(cookedPrefix))
          throw Error('悬停生命周期边界不支持 ' + start + ' ' + before);
        before = cooked.slice(cookedPrefix.length);
      }
      const at = body.indexOf(before);
      if (at < 0 || body.indexOf(before, at + before.length) >= 0) throw Error('悬停接点不唯一');
      body = body.slice(0, at) + after + body.slice(at + before.length);
    }
    source = source.slice(0, offset) + body + source.slice(finish);
  };
  scope('function Qw(', 'function Kpe(', [
    ['let u=Zi(p=>{', 'let u=Zi(p=>{if(!__aibrowseHover.trusted(p))return;'],
    ['g=p=>{let f=', 'g=p=>{if(!__aibrowseHover.trusted(p))return;let f='],
    ['function l(){s=!s', 'function l(){return;s=!s'],
    [
      'T1(n,!1,t,h,{trigger:s?"auto":"mouse_hover"})',
      '(()=>{let owner=__aibrowseHover.capture(p,n);if(owner)return T1(owner,!1,t,h,{trigger:s?"auto":"mouse_hover"})})()',
    ],
    [
      'let f=p.target;OB(f)||(T1(n,!0,t,void 0,{trigger:"mouse_hover"}),BB(n,!0,t,!0))',
      'let f=p.target,owner=__aibrowseHover.capture(p,n);owner&&!OB(f)&&(T1(owner,!0,t,void 0,{trigger:"mouse_hover"}),BB(n,!0,t,!0))',
    ],
  ]);
  scope('function sJe(', 'function ', [
    [
      's.button===0&&(i=!0,r=setTimeout(',
      's.button===0&&(()=>{let owner=__aibrowseHover.capture(s,e);if(!owner)return;i=!0;r=setTimeout(',
    ],
    [
      'T1(e,!0,t,void 0,{trigger:"mouse_hover"})},n))',
      'T1(owner,!0,t,void 0,{trigger:"mouse_hover"})},n)})()',
    ],
  ]);
  scope('async function T1(', 'function $pe(', [
    [
      'async function T1(e,t,n,r,i){',
      'async function T1(e,t,n,r,i){if(!__aibrowseHover.admit(e))return;',
    ],
    [
      'let o={...Si(e)},a=r||$pe(e.rule,o,n);',
      'let o={...Si(e)},__hoverPoint=__aibrowseHover.point(e);if(!__hoverPoint)return;W2=__hoverPoint.x,Q2=__hoverPoint.y;let a=r||$pe(e.rule,o,n);',
    ],
    ['if(OB(a)){', 'e=__aibrowseHover.begin(e,a);if(!e)return;if(OB(a)){'],
    ['onParagraph:async C=>{', 'onParagraph:async C=>{if(!__aibrowseHover.check(e))return;'],
    [
      'VC(n.document.documentElement)!==S.state.translationMode',
      'if(!__aibrowseHover.check(e))return;VC(n.document.documentElement)!==S.state.translationMode',
    ],
    [
      'if(!O.selectionDom.isConnected)return!1;let _=Ke();if(!_)return!1;',
      'if(!__aibrowseHover.check(e)||!O.selectionDom.isConnected)return!1;let _=e;if(!_)return!1;',
    ],
    [
      'skipPowerUserPrompt:i?.skipPowerUserPrompt})}}',
      'skipPowerUserPrompt:i?.skipPowerUserPrompt})}},()=>__aibrowseHover.check(e)',
    ],
  ]);
  scope('function MO(', 'function ', [
    [
      'return r.ctx=o,{engineCtx:r,ctx:o}',
      'return __aibrowseHover.hasOwner(t)&&__aibrowseHover.inherit(t,o),r.ctx=o,{engineCtx:r,ctx:o}',
    ],
  ]);
  scope('function a2(', 'async function o2(', [
    [
      'let s={...e,translationService:this.translationService};',
      'let s={...e,translationService:this.translationService};if(e.usageScene==="mouse_hover")__aibrowseHover.inherit(e,s);',
    ],
  ]);
  scope('async function Cr(', 'function ', [
    [
      'let a=pp()??null;',
      'if(t.usageScene==="mouse_hover")await __aibrowseHover.prepare(t,t.targetLanguage);let a=pp()??null;',
    ],
  ]);
  scope('async function Pze(', 'function Lh(', [
    [
      'if(e.usageScene!=="input"&&r&&A5[r])',
      'if(e.usageScene==="mouse_hover")__aibrowseHover.require(e);if(e.usageScene!=="mouse_hover"&&e.usageScene!=="input"&&r&&A5[r])',
    ],
    [
      'return e.usageScene==="input"&&__aibrowseInput.inherit(e,l),',
      'return e.usageScene==="mouse_hover"&&__aibrowseHover.inherit(e,l),e.usageScene==="input"&&__aibrowseInput.inherit(e,l),',
    ],
    [
      'e.usageScene!=="input"&&(A5[r]=l)',
      'e.usageScene!=="mouse_hover"&&e.usageScene!=="input"&&(A5[r]=l)',
    ],
  ]);
  const before = 'async request(t){if(this.translationOptions.usageScene==="input")';
  // The loading clone is created by the fixed client, before zp inserts it. Register its exact
  // identity so the existing insertion wrapper can exclude it from source evidence and hover ABA.
  const loading = 'if(!L)continue;L.id=R,C.push(L)';
  if (source.split(loading).length !== 2) throw Error('原加载节点接点不唯一');
  source = source.replace(
    loading,
    'if(!L)continue;__aibrowseAddTarget(L);if(t.usageScene==="mouse_hover")__aibrowseHover.trackLoading(t,L);L.id=R,C.push(L)',
  );
  const commit = 'v=C=>u5("translation_commit",()=>{let w="error";';
  if (source.split(commit).length !== 2) throw Error('原延迟提交接点不唯一');
  source = source.replace(
    commit,
    'v=C=>u5("translation_commit",()=>{if(i.usageScene==="mouse_hover"&&!__aibrowseHover.check(i))return;let w="error";',
  );
  if (source.split(before).length !== 2) throw Error('悬停请求接点不唯一');
  return source.replace(
    before,
    'async request(t){if(this.translationOptions.usageScene==="mouse_hover")return __aibrowseHover.fetch(this,t);if(this.translationOptions.usageScene==="input")',
  );
}

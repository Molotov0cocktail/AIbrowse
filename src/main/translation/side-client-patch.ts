import { createHash } from 'node:crypto';

export const SIDE_CLIENT_SHA256 =
  '8dda902b668dc3f0635159ef1dae626a5a9ef15135f2136a85b80a5258df66da';

// Each ticket belongs to one original VAe generation, including unresolved begin RPCs.
const generationBridge = `
const __aibrowseSideTickets=new Set();
function __aibrowseSideCancel(ticket){
  if(!ticket||ticket.cancelled)return;
  globalThis.speechSynthesis?.cancel();
  ticket.cancelled=true;__aibrowseSideTickets.delete(ticket);
  ticket.ready.then(generation=>Ee("background",{method:"sideTextCancel",data:{generation}})).catch(()=>{});
}
function __aibrowseSideBegin(data){
  const ticket={cancelled:false,ready:null};
  ticket.ready=Promise.resolve(Ee("background",{method:"sideTextBegin",data})).then(value=>value.generation);
  ticket.ready.catch(()=>{});__aibrowseSideTickets.add(ticket);return ticket;
}
async function __aibrowseSideFetch(ticket,service,request){
  if(!ticket||ticket.cancelled)throw Error("翻译请求已失效");
  const generation=await ticket.ready;
  if(ticket.cancelled)throw Error("翻译请求已失效");
  const result=await Ee("background",{method:"sideTextFetch",data:{generation,service,request}});
  if(ticket.cancelled)throw Error("翻译请求已失效");
  return result;
}
globalThis.addEventListener("pagehide",()=>{
  for(const ticket of __aibrowseSideTickets)__aibrowseSideCancel(ticket);
  globalThis.speechSynthesis?.cancel();
});
`;

function replaceExact(source: string, anchor: string, replacement: string, count = 1): string {
  if (source.split(anchor).length - 1 !== count) {
    throw new Error('原侧栏脚本接点不匹配');
  }
  return source.split(anchor).join(replacement);
}

/** Patch only the qualified pinned side client; retain its segmentation and translators. */
export function patchSideClient(source: string): string {
  if (createHash('sha256').update(source).digest('hex') !== SIDE_CLIENT_SHA256) {
    throw new Error('原侧栏脚本身份不匹配');
  }
  let result = source;
  const patch = (anchor: string, replacement: string, count = 1): void => {
    result = replaceExact(result, anchor, replacement, count);
  };
  patch(
    'function VAe(){let e=0,t=0,n=new Map;',
    generationBridge + 'function VAe(){let e=0,t=0,n=new Map,__sideTicket;',
  );
  patch(
    'beginGeneration(){return e+=1,n.clear(),e}',
    'beginGeneration(data){__aibrowseSideCancel(__sideTicket);__sideTicket=__aibrowseSideBegin(data);return e+=1,n.clear(),e}',
  );
  patch(
    'invalidate(){e+=1,n.clear()}',
    'invalidate(){__aibrowseSideCancel(__sideTicket);e+=1,n.clear()}',
  );
  patch(
    'startRequest(r){let i={...r,requestId:++t,',
    'startRequest(r){let i={...r,__aibrowseSideTicket:__sideTicket,requestId:++t,',
  );
  patch(
    'b.current.beginGeneration(),{reusableResults:',
    'b.current.beginGeneration({sourceLanguage:E,services:M,targetLanguages:I}),{reusableResults:',
  );
  patch(
    'm7({ctx:e,sourceLang:E,text:O,',
    'm7({ctx:{...e,__aibrowseSideTicket:_.__aibrowseSideTicket},sourceLang:E,text:O,',
  );
  patch(
    'm7({ctx:e,sourceLang:O,text:I.text,',
    'm7({ctx:{...e,__aibrowseSideTicket:D.__aibrowseSideTicket},sourceLang:O,text:I.text,',
  );
  patch(
    'b=he(VAe());T.current=p;',
    'b=he(VAe());le(()=>()=>b.current.invalidate(),[]);T.current=p;',
  );
  // Preserve the original composition lifecycle; an IME confirmation is not a submit gesture.
  patch(
    '_=q=>{q.code==="Enter"&&(q.shiftKey||(q.preventDefault(),D()))},k=!1',
    '_=q=>{q.code==="Enter"&&!k&&!q.isComposing&&q.keyCode!==229&&(q.shiftKey||(q.preventDefault(),D()))},k=!1',
  );
  // Carry the resolved UI selection even if the original assistant lookup drops an unknown ID.
  // Cv is async, so rejection still flows through m7's original per-result error callback.
  patch(
    'Cv(e,{textList:[t],from:n,to:b,service:T,usageScene:"text_side",',
    'Cv(e,{__aibrowseSideUnsupported:!!u||!!c?.length||!!v?.length,textList:[t],from:n,to:b,service:T,usageScene:"text_side",',
  );
  patch(
    'async function Cv(e,t,n){let r=ywe(t.service,t),',
    'async function Cv(e,t,n){if(t.usageScene==="text_side"&&(t.__aibrowseSideUnsupported||t.aiAssistantId||t.glossaryIds?.length))throw new ce("error","侧栏文本翻译暂未接入手工术语库或AI助手");let r=ywe(t.service,t),',
  );
  // Avoid both reading and publishing a translator shared across generation tickets.
  patch(
    'if(r&&Tv[r])return Tv[r];try{let l=new Qd',
    'if(!e.__aibrowseSideTicket&&r&&Tv[r])return Tv[r];try{let l=new Qd',
  );
  patch(
    'translationService:a,userToken:n,isPro:t,usageScene:e.usageScene,excludeRegexps:',
    '__aibrowseSideTicket:e.__aibrowseSideTicket,translationService:a,userToken:n,isPro:t,usageScene:e.usageScene,excludeRegexps:',
  );
  patch(
    'return await l.init(),Tv[r]=l,l',
    'return await l.init(),e.__aibrowseSideTicket||(Tv[r]=l),l',
  );
  patch(
    'async request(t){let n=this.withDefaultRequestCredentials(t);',
    'async request(t){if(this.translationOptions.__aibrowseSideTicket)return __aibrowseSideFetch(this.translationOptions.__aibrowseSideTicket,this.translationOptions.translationService,t);throw Error("侧栏文本请求缺少有效世代");let n=this.withDefaultRequestCredentials(t);',
  );
  patch('s=a.errMsg||"",l=Ii?.createHTML(s)||s,u=_Ae(a)', 's=a.errMsg||"",l=String(s),u=_Ae(a)');
  patch(
    'className:"error-message",dangerouslySetInnerHTML:{__html:l}',
    'className:"error-message",children:l',
    3,
  );
  patch(
    'R.debug("[tts] call tts provider",e),R.debug("[tts] call tts text",t),R.debug("[tts] call tts lang",n),',
    '',
  );
  // The original local detectors remain authoritative; auto is never a fake detection result.
  patch(
    'async function Ft(e){let t=e.logPrefix,',
    'async function Ft(e){e={...e,serverDetect:false,logPrefix:void 0};let t=e.logPrefix,',
  );
  patch('let s=await hh("google-model",i);', 'let s="auto";');
  patch('let u=await hh("background",i);', 'let u=await hh("js-lib",i);');
  return result;
}

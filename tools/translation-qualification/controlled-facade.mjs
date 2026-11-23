export function facadeSource(
  config,
  manifest,
  translationPairs = {
    'The red fox walks through the quiet forest.': '红狐狸穿过安静的森林。',
    'Our science museum opens every morning at nine.': '我们的科学博物馆每天早上九点开放。',
    'Please keep the blue notebook beside the window.': '请把蓝色笔记本放在窗边。',
  },
) {
  return `(()=>{
  const config=${JSON.stringify(config)};const manifest=${JSON.stringify(manifest)};
  const listeners=new Set();const changes=new Set();const data={};let permits=0;
  globalThis.__controlledCalls=[];globalThis.__controlledFetches=[];
  const event=(set)=>({addListener:fn=>set.add(fn),removeListener:fn=>set.delete(fn),hasListener:fn=>set.has(fn)});
  const area={get:async(keys)=>{if(keys===null)return {...data};const out={};for(const key of typeof keys==='string'?[keys]:Array.isArray(keys)?keys:Object.keys(keys||{}))out[key]=data[key]??(typeof keys==='object'&&!Array.isArray(keys)?keys[key]:undefined);return out},set:async(obj)=>Object.assign(data,obj),remove:async(keys)=>{for(const key of typeof keys==='string'?[keys]:keys)delete data[key]},clear:async()=>{for(const key of Object.keys(data))delete data[key]}};
  const runtime={id:'controlled-fixed-client',getManifest:()=>manifest,getURL:name=>{throw new Error('未授权资源：'+name)},onMessage:event(listeners),sendMessage:async(msg)=>{
    const method=msg?.payload?.method;if(globalThis.__controlledCalls.length>=256)throw new Error('方法预算耗尽');globalThis.__controlledCalls.push(method??'control');
    if(msg?.__messagerBacklogControl)return;
    let value;
    if(method==='getConfig')value=await globalThis.__controlledModule.getControlledConfig(location.href,config);
    else if(method==='getUserConfig')value=config;
    else if(method==='detectLanguage')value='en';
    else if(method==='queryAllTermsMeta')value=[];
    else if(['content_ready','updateToggleTranslateContextMenu','setPageStatus','setBadge','clearTranslateQueue','warmupManagedHostAcceleration'].includes(method))value=null;
    else if(method==='isOpenSidePanel')value=false;
    else if(method==='getBuiltInI18nLocales')value={};
    else if(method==='queryParagraphCache')value=null;
    else if(method==='getDelay')value=0;
    else if(method==='acquirePermit'){if(++permits>12)throw new Error('替身并发许可累计预算耗尽');value=true;}
    else if(method==='releasePermit')value=null;
    else if(method==='saveTermsIfCurrent')value={status:'saved'};
    else if(method==='fetch'){
      const req=msg.payload.data;const requestUrl=new URL(req.url);globalThis.__controlledFetches.push({url:requestUrl.origin+requestUrl.pathname,method:req.method??'GET'});
      if(req.url!=='https://controlled.invalid/translate'||req.method!=='POST')throw new Error('非闭合替身请求');
      const body=typeof req.body==='string'?JSON.parse(req.body):req.body;
      if(!Array.isArray(body.text_list)||body.text_list.length!==1)throw new Error('替身schema拒绝');
      const pairs=${JSON.stringify(translationPairs)};
      const text=pairs[body.text_list[0]];if(!text)throw new Error('真值缺失');value={translations:[{text}]};
    }else throw new Error('未知宿主方法：'+method);
    return {ok:true,data:value};
  }};
  globalThis.chrome={runtime};globalThis.browser={runtime,storage:{local:area,sync:area,session:area,onChanged:event(changes)},i18n:{getUILanguage:()=> 'en',getAcceptLanguages:async()=>['en'],getMessage:()=>''}};
  globalThis.immersiveTranslateBrowserAPI=globalThis.browser;
  globalThis.__controlledSend=(method)=>new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error('原message超时')),5000);let accepted=false;for(const listener of listeners){const value=listener({from:'popup:main_sync',to:'content:main',payload:{method,data:{}}},{frameId:0},result=>{clearTimeout(timeout);resolve(result)});accepted=accepted||value===true;}if(!accepted){clearTimeout(timeout);reject(new Error('无原接收器'))}});
})();`;
}

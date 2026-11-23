import { createHash } from 'node:crypto';
import { createLocalBackupUi } from './ui-local-backup';

const originalSha = 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058';
const helpers = `
const __aibrowseLocal=${createLocalBackupUi.toString()}(
  message=>browser.runtime.sendMessage(message),
  diff=>dw({}, {}, diff)
);
function __aibrowseLocalNotice({id,refresh,onDone}){
  let [message,setMessage]=U("提交结果尚未确认，请查询原操作。"),busy=me(false);
  return id?c("div",{role:"status",class:"my-2 text-sm",children:[message,c("button",{
    type:"button",class:"secondary !w-auto !mb-0 ml-2",children:"查询结果",
    onClick:async event=>{if(!event.isTrusted||busy.current)return;busy.current=true;
      try{let result=await __aibrowseLocal.call({action:"operationStatus",operationId:id});
        if(result.status==="operation"&&result.outcome==="committed"){try{await refresh()}catch{}Lt("本机操作已提交。"),onDone()}
        else if(result.status==="operation"&&result.outcome==="not-committed"){setMessage("操作未提交；重新预览后再操作。"),onDone()}
        else setMessage("结果仍未确认；不会自动重复执行。")
      }catch{setMessage("暂时无法确认结果；不会自动重复执行。")}
      finally{busy.current=false}
    }
  })]}):null
}
function __aibrowseLocalRecent(){
  let [items,setItems]=U([]),[message,setMessage]=U("");
  $(()=>{let current=true,serial=0;const load=()=>{const request=++serial;return __aibrowseLocal.call({action:"recentOperations"}).then(result=>{
    if(current&&request===serial&&result.status==="operations"&&Array.isArray(result.items)&&result.items.length<=64){setItems(result.items);setMessage("")}
  }).catch(()=>{if(current&&request===serial)setMessage("最近本机操作读取未完成。")})};
  const changed=(changes,area)=>{if(area==="local"&&changes.fullLocalUserConfig)load()};
  load();browser.storage.onChanged.addListener(changed);return()=>{current=false;serial++;browser.storage.onChanged.removeListener(changed)}},[]);
  const labels={"backup-import":"导入","settings-reset":"重置设置","settings-restore":"恢复设置",
    "glossary-restore":"恢复词库","history-delete":"删除历史"};
  return c("details",{class:"mt-3",children:[c("summary",{class:"cursor-pointer text-sm font-semibold",
    children:"最近已提交的本机操作"}),message&&c("p",{role:"status",children:message}),c("ul",{class:"mt-2 space-y-2",
    children:items.map(item=>c("li",{class:"text-sm",children:[labels[item.kind]||"本机操作"," · 已提交"]},item.operationId))})]})
}
`;
const filePrefix = `function gBe({settings:e,setSettings:t,showTermsCheckbox:n}){
  let {t:r,setLang:i}=K(),[o,a]=U(true),busy=me(false),alive=me(true),
    [notice,setNotice]=U(""),[pending,setPending]=U(null);
  $(()=>()=>{alive.current=false},[]);
  const refresh=async()=>{let config=await Et();if(alive.current&&config?.interfaceLanguage&&
    config.interfaceLanguage!==e.interfaceLanguage)await i(config.interfaceLanguage)};
  const run=async(action,success)=>{if(busy.current)return;busy.current=true;setNotice("");
    try{let state=await __aibrowseLocal.run(action,refresh,id=>{if(alive.current)setPending(id)});
      if(!alive.current)return;
      if(state==="committed"||state==="exported")Lt(success);
      else if(state==="unchanged")setNotice("当前本机设置和词库未改变。");
      else if(state==="export-unknown")setNotice("导出结果未确认，请检查目标文件。")
    }catch{if(alive.current)St("本机备份操作未完成，请重新读取当前状态。")}
    finally{busy.current=false}
  };
  const s=async event=>{event.preventDefault();if(!event.isTrusted)return;
    if(confirm("重置本机翻译设置？将保留恢复前副本、手工词库和已配置凭据。"))
      await run({action:"prepareReset"},r("resetSuccess"))};
  const l=async event=>{event.preventDefault();if(event.isTrusted)
    await run({action:"prepareImport",includeTerms:o},r("successImportConfig"))};
  const u=async event=>{event.preventDefault();if(event.isTrusted)
    await run({action:"export",includeTerms:o},"本机备份已导出。")};
`;
const settingsPrefix = `function mBe({settings:e,setSettings:t}){
  let {t:n}=K(),[r,i]=U([]),[o,a]=U({}),[safe,setSafe]=U({}),[pending,setPending]=U(null),
    alive=me(true),busy=me(false),readSerial=me(0),previews=me(new Map()),latestHistory=me(r);
  $(()=>()=>{alive.current=false},[]);
  const s=Me(async()=>{const request=++readSerial.current;try{let [history,current]=await Promise.all([
    __aibrowseLocal.history("settings"),__aibrowseLocal.call({action:"current"})]);
    if(alive.current&&request===readSerial.current){latestHistory.current=history;const selected=new Set(history.map(item=>item.historyId));
      for(const id of previews.current.keys())if(!selected.has(id))previews.current.delete(id);
      i(history.map(item=>previews.current.has(item.historyId)?{...item,preview:previews.current.get(item.historyId)}:item));setSafe(current.settings)}}catch{if(alive.current&&request===readSerial.current)St("本机历史读取未完成。")}},[]);
  $(()=>{s()},[e,s]);
  const refresh=async()=>{await s();await Et()};
  const l=item=>{try{return Vy(new Date(item.createdAt).getTime())}catch{return "未知时间"}};
  const apply=async action=>{if(busy.current)return;busy.current=true;
    try{let state=await __aibrowseLocal.run(action,refresh,id=>{if(alive.current)setPending(id)});
      if(alive.current&&state==="committed")Lt("本机历史操作已完成。")
    }catch{if(alive.current)St("本机历史操作未完成，请重新读取列表。")}
    finally{busy.current=false}};
  const u=Me(item=>apply({action:"prepareRestore",kind:"settings",historyId:item.historyId}),[]);
  const d=Me(item=>apply({action:"deleteHistory",kind:"settings",historyId:item.historyId}),[]);
  const m=async id=>{try{if(!o[id]){let value=await __aibrowseLocal.call({action:"previewHistory",kind:"settings",historyId:id});
    if(!alive.current||!latestHistory.current.some(item=>item.historyId===id))return;previews.current.set(id,value.settings);while(previews.current.size>10)previews.current.delete(previews.current.keys().next().value);
    i(items=>items.map(item=>item.historyId===id?{...item,preview:value.settings}:item))}
    if(alive.current)a(values=>({...values,[id]:!values[id]}))
    }catch{if(alive.current)St("本机历史详情读取未完成。")}};
`;
const termsPrefix = `function N_(){
  let {t:e}=K(),[t,n]=U([]),[r,i]=U(null),o=me(false),[a,s]=U(null),[l,u]=U(""),[d,m]=U(1),
    [g,setPreview]=U(null),[pending,setPending]=U(null),alive=me(true),readSerial=me(0);
  const list=async()=>{let items=await __aibrowseLocal.history("glossary");
    return items.map(item=>({...item,id:item.historyId,snapshot:{name:item.name}}))};
  const refresh=async()=>{const request=++readSerial.current;try{let items=await list();if(alive.current&&request===readSerial.current){s(null);n(items)}}
    catch{if(alive.current&&request===readSerial.current)throw Error("本机术语历史读取未完成。")}};
  $(()=>{alive.current=true;const load=()=>refresh().catch(()=>{if(alive.current)St("本机术语历史读取未完成。")});
    const changed=(changes,area)=>{if(area==="local"&&changes.fullLocalUserConfig)load()};
    load();browser.storage.onChanged.addListener(changed);
    return()=>{alive.current=false;readSerial.current++;browser.storage.onChanged.removeListener(changed)}},[]);
  $(()=>{let current=true;setPreview(previous=>({...previous,terms:[],currentPage:d,totalPages:1,loading:true}));if(a)__aibrowseLocal.call({action:"previewHistory",kind:"glossary",
    historyId:a.id,query:l,page:d}).then(value=>{if(current&&alive.current)setPreview({
      terms:value.terms,totalPages:value.totalPages,currentPage:d,description:value.description,loading:false
    })}).catch(()=>{if(current&&alive.current)St("本机术语历史详情读取未完成。")});return()=>{current=false}},[a?.id,l,d]);
  const p=value=>{let time=new Date(value).getTime();return Number.isNaN(time)?"未知时间":Vy(time)};
  const f=reason=>({"backup-import":"本机导入前副本","glossary-restore":"本机恢复前副本",
    ordinary:"本机修改前副本"})[reason]||"本机修改前副本";
  const h=async(item,action)=>{if(o.current)return;o.current=true;i(item.id);
    try{let state=await __aibrowseLocal.run(action==="delete"?{action:"deleteHistory",kind:"glossary",historyId:item.id}:
      {action:"prepareRestore",kind:"glossary",historyId:item.id},refresh,id=>{if(alive.current)setPending(id)});
      if(alive.current&&state==="committed")Lt("本机术语历史操作已完成。")
    }catch{if(alive.current)St("本机术语历史操作未完成，请重新读取列表。")}
    finally{o.current=false;if(alive.current)i(null)}};
`;

/** Applied after the existing CSV patch; all replacements stay within the pinned functions. */
export function patchLocalBackupUi(source: string, original: string): string {
  if (createHash('sha256').update(original).digest('hex') !== originalSha)
    throw Error('原备份界面资产身份不符');
  if (source.includes('const __aibrowseLocal=')) throw Error('备份界面重复适配');
  const scoped = (start: string, end: string, transform: (body: string) => string) => {
    const at = source.indexOf(start),
      finish = source.indexOf(end, at + start.length);
    if (at < 0 || finish < 0 || source.indexOf(start, at + start.length) >= 0)
      throw Error('原备份函数边界不唯一');
    source = source.slice(0, at) + transform(source.slice(at, finish)) + source.slice(finish);
  };
  const replace = (body: string, before: string, after: string) => {
    const at = body.indexOf(before);
    if (at < 0 || body.indexOf(before, at + before.length) >= 0)
      throw Error('原备份界面接点不唯一');
    return body.slice(0, at) + after + body.slice(at + before.length);
  };
  const render = (body: string, start: string) => {
    const at = body.indexOf(start);
    if (at < 0) throw Error('原备份渲染接点缺失');
    return body.slice(at);
  };
  scoped('function ow(', 'function aw(', (body) =>
    replace(
      body,
      '$(()=>{zP.get(e,r,i).then(g=>{g[e]&&a(g[e]),l(!0),d("")}).catch(g=>{l(!1),d(g)})},[e,r,i]);',
      '$(()=>{let live=true,epoch=0;const readEpoch=epoch;zP.get(e,r,i).then(g=>{if(e==="fullLocalUserConfig"&&(!live||epoch!==readEpoch))return;g[e]&&a(g[e]),l(!0),d("")}).catch(g=>{if(e==="fullLocalUserConfig"&&(!live||epoch!==readEpoch))return;l(!1),d(g)});if(e!=="fullLocalUserConfig")return;const sync=(changes,area)=>{const value=changes[e]?.newValue;if(live&&area==="local"&&value&&typeof value==="object"&&!Array.isArray(value)){epoch++;a(value);l(!0);d("")}};browser.storage.onChanged.addListener(sync);return()=>{live=false;epoch++;browser.storage.onChanged.removeListener(sync)}},[e,r,i]);',
    ),
  );
  scoped(
    'function gBe(',
    'function mBe(',
    (body) =>
      helpers +
      filePrefix +
      replace(
        replace(
          render(body, 'return c(Te,'),
          'children:[c("hgroup",',
          'children:[c(__aibrowseLocalNotice,{id:pending,refresh,onDone:()=>setPending(null)}),notice&&c("p",{role:"status",children:notice}),c("hgroup",',
        ),
        'c("h6",{})',
        'c("h6",{children:"本机安全备份：仅包含已接入的翻译设置和手工词库。"})',
      ),
  );
  scoped('function mBe(', 'function pBe(', (body) => {
    let ui = render(body, 'return c("section",');
    ui = replace(
      ui,
      'return c("section",{class:"mt-3",children:',
      'return c("section",{class:"mt-3","data-aibrowse-local-history":"settings",children:',
    );
    ui = replace(
      ui,
      'children:[c("details",',
      'children:[c(__aibrowseLocalNotice,{id:pending,refresh,onDone:()=>setPending(null)}),c("details",',
    );
    ui = replace(ui, 'JSON.stringify(e,null,2)', 'JSON.stringify(safe,null,2)');
    ui = replace(ui, 'c(N_,{})', 'c(N_,{}),c(__aibrowseLocalRecent,{})');
    return settingsPrefix + ui;
  });
  scoped('function pBe(', 'function fBe(', (body) =>
    replace(body, '(a.updatedAt||a.localUpdatedAt||"")+s', 'a.historyId'),
  );
  scoped('function fBe(', 'function hBe(', (body) => {
    let ui = replace(body, 'JSON.stringify(e,null,2)', 'JSON.stringify(e.preview??{},null,2)');
    ui = replace(ui, 'u.preventDefault(),o(e,t)', 'u.preventDefault(),u.isTrusted&&o(e,t)');
    ui = replace(ui, 'u.preventDefault(),s(e)', 'u.preventDefault(),u.isTrusted&&s(e)');
    return ui;
  });
  scoped('function N_(', 'function O_(', (body) => {
    let ui = render(body, 'return t.length?');
    ui = replace(
      ui,
      'return t.length?c("details",{class:"mt-3",children:',
      'return t.length?c("details",{class:"mt-3","data-aibrowse-local-history":"glossary",children:',
    );
    ui = replace(
      ui,
      'children:[c("summary",',
      'children:[c(__aibrowseLocalNotice,{id:pending,refresh,onDone:()=>setPending(null)}),c("summary",',
    );
    ui = replace(ui, 'v.snapshot.glossaries?.length??0', 'v.count??0');
    ui = replace(
      ui,
      'a.snapshot.description&&c("p",{children:a.snapshot.description})',
      'g.description&&c("p",{children:g.description})',
    );
    ui = replace(
      ui,
      'c("table",{children:',
      'g.loading&&c("p",{role:"status",children:"正在读取本机历史…"}),c("table",{children:',
    );
    ui = replace(
      ui,
      'T.preventDefault(),h(v,"import")',
      'T.preventDefault(),T.isTrusted&&h(v,"import")',
    );
    ui = replace(
      ui,
      'T.preventDefault(),h(v,"delete")',
      'T.preventDefault(),T.isTrusted&&h(v,"delete")',
    );
    return termsPrefix + ui;
  });
  scoped('function dw(', 'function Um(', (body) => {
    let ui = replace(
      body,
      'Yt({width:450,render:',
      'Yt({width:450,onClose:()=>d("cancelled"),render:',
    );
    ui = replace(ui, 'ge({key:"show-config-conflict"}),', '');
    ui = replace(ui, 'children:i("configConflict.importedLabel")', 'children:"使用导入设置"');
    for (const choice of ['local', 'remote']) {
      ui = replace(ui, `ge({key:"select-config-conflict",params:{trigger:"${choice}"}}),`, '');
      ui = replace(
        ui,
        `onClick:()=>{d("${choice === 'local' ? 'localOverrideRemote' : 'remoteOverrideLocal'}")`,
        `onClick:__event=>{if(!__event.isTrusted)return;d("${choice === 'local' ? 'localOverrideRemote' : 'remoteOverrideLocal'}")`,
      );
    }
    return ui;
  });
  return source;
}

import { createHash } from 'node:crypto';
// The original component receives only presence state; it never renders a secret editor.
export function patchByokUi(source: string, original: string): string {
  if (
    createHash('sha256').update(original).digest('hex') !==
    'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058'
  )
    throw Error('原服务界面资产身份不符');
  const needle =
    'children:[c(tOe,{ctx:e,currentTranslationServiceItem:g,settings:r,setSettings:i,service:p}),';
  if (source.split(needle).length !== 2) throw Error('原服务界面接点不唯一');
  const component = `function __aibrowseByok(){let [state,setState]=U(null);$(()=>{let live=true;const read=()=>browser.runtime.sendMessage({payload:{method:"byokState",data:{}}}).then(result=>{if(live)setState(result?.ok===true&&typeof result.data?.hasKey==="boolean"?result.data.hasKey:null)}).catch(()=>{if(live)setState(null)});read();window.addEventListener("focus",read);return()=>{live=false;window.removeEventListener("focus",read)}},[]);return c("div",{class:"mt-3",children:[c("span",{role:"status",children:state===null?"密钥状态暂不可用":state?"AIbrowse 密钥已配置（不表示连接成功）":"尚未配置 AIbrowse 密钥"}),c("button",{id:"aibrowse-byok-configure",type:"button",children:"配置/更换密钥"})]})}`;
  const start = 'function Pae({ctx:e,class:t,style:n})';
  if (source.split(start).length !== 2) throw Error('原服务组件接点不唯一');
  return source
    .replace(start, component + start)
    .replace(needle, needle + 'p==="custom1"&&c(__aibrowseByok,{}),');
}

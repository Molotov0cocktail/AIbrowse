import { createHash } from 'node:crypto';

/** Serialized into the fixed original options closure; native authority owns all file work. */
export async function runGlossaryFileAction(
  kind: 'create' | 'replace' | 'export',
  id: string | undefined,
  request: (message: unknown) => Promise<unknown>,
  onSaved: (term: Record<string, unknown>) => Promise<void> | void,
  onError: () => void,
): Promise<boolean> {
  try {
    const result = await request({
      payload: { method: 'glossaryFile', data: { kind, ...(kind === 'create' ? {} : { id }) } },
    });
    if (
      !result ||
      typeof result !== 'object' ||
      !('ok' in result) ||
      result.ok !== true ||
      !('data' in result)
    )
      throw Error();
    const data = result.data;
    if (!data || typeof data !== 'object' || !('status' in data)) throw Error();
    if (data.status === 'cancelled') return false;
    if (kind === 'export') {
      if (data.status !== 'exported') throw Error();
      return true;
    }
    if (
      data.status !== 'saved' ||
      !('term' in data) ||
      !data.term ||
      typeof data.term !== 'object' ||
      Array.isArray(data.term) ||
      !('id' in data.term) ||
      typeof data.term.id !== 'string' ||
      !/^(?:default|custom-[a-zA-Z0-9_-]+)$/.test(data.term.id) ||
      (kind === 'replace' && data.term.id !== id) ||
      !('hash' in data) ||
      typeof data.hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(data.hash)
    )
      throw Error();
    await onSaved(data.term as Record<string, unknown>);
    return true;
  } catch {
    onError();
    return false;
  }
}

const detailAction = (kind: 'replace' | 'export') =>
  `async()=>{if(!n||q.current||D||P||L)return;q.current=!0;C(!0);try{await __aibrowseGlossaryFile("${kind}",n.id,m=>browser.runtime.sendMessage(m),async term=>{await J(term)},()=>St(t("terms.saveError")))}finally{q.current=!1;C(!1)}}`;
export const GLOSSARY_FILE_UI_PATCHES = Object.freeze([
  {
    name: '原列表CSV导入',
    before: 'onImport:()=>{T(),a(!1)},onCreateNew:C',
    after:
      'onImport:async()=>{if(r)return;i(!0);try{const saved=await __aibrowseGlossaryFile("create",void 0,m=>browser.runtime.sendMessage(m),async term=>{window.location.href="#terms/"+term.id},()=>alert(s("terms.saveError")));if(saved)a(!1)}finally{i(!1)}},onCreateNew:C',
  },
  {
    name: '原词条表文件回调参数',
    before:
      'function s3e({glossaries:e,onGlossariesUpdate:t,onDeleteTerm:n,defaultLanguage:r="en",termsName:i="glossary"})',
    after:
      'function s3e({glossaries:e,onGlossariesUpdate:t,onDeleteTerm:n,defaultLanguage:r="en",termsName:i="glossary",onImportFile:__aibrowseImportFile,onExportFile:__aibrowseExportFile})',
  },
  {
    name: '原导出使用native文件操作',
    before:
      'W=()=>{let oe=x_(e),le=new Blob([oe],{type:"text/csv"}),ne=URL.createObjectURL(le),V=document.createElement("a");V.href=ne,V.download=`${i}_glossary.csv`,document.body.appendChild(V),V.click(),setTimeout(()=>{document.body.removeChild(V),URL.revokeObjectURL(ne)},0)}',
    after: 'W=async()=>{await __aibrowseExportFile()}',
  },
  {
    name: '移除原页面文件输入',
    before:
      'c("input",{id:"import-glossary",type:"file",accept:".csv,.txt",style:{display:"none"},onChange:se}),',
    after: '',
  },
  {
    name: '原导入按钮使用native文件操作',
    before: 'onClick:()=>document.getElementById("import-glossary")?.click()',
    after: 'onClick:async()=>{await __aibrowseImportFile()}',
  },
  {
    name: '原父组件仅刷新canonical不重复保存',
    before: 'termsName:n.name})',
    after: `termsName:n.name,onImportFile:${detailAction('replace')},onExportFile:${detailAction('export')}})`,
  },
]);

export function patchGlossaryFileUi(source: string): string {
  if (
    createHash('sha256').update(source).digest('hex') !==
    'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058'
  )
    throw Error('原术语界面资产身份不符');
  let patched = source;
  for (const { before, after } of GLOSSARY_FILE_UI_PATCHES) {
    const start = patched.indexOf(before);
    if (start < 0 || patched.indexOf(before, start + before.length) >= 0)
      throw Error('原术语文件接点不唯一');
    patched = patched.slice(0, start) + after + patched.slice(start + before.length);
  }
  return `;(()=>{const __aibrowseGlossaryFile=${runGlossaryFileAction.toString()};${patched}\n})();`;
}

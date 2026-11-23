/** Serialized into the private content closure; never installed on the page global. */
export function createClientPanelActions(
  life: { isActive(): boolean },
  trusted: (event: unknown) => boolean,
  host: {
    query(): Promise<boolean>;
    set(open: boolean): Promise<boolean>;
    saveEntry?(entry: 'hidden' | 'hover' | 'pin'): Promise<boolean>;
    readEntry?(): 'hidden' | 'hover' | 'pin' | undefined;
    readGuideDismissed?(): boolean;
    dismissGuide?(): boolean;
  },
) {
  const events = new WeakSet<object>();
  const used = events.has.bind(events);
  const remember = events.add.bind(events);
  const query = async (): Promise<boolean> => {
    if (!life.isActive()) return false;
    try {
      const open = await host.query();
      return life.isActive() && open === true;
    } catch {
      return false;
    }
  };
  const reserve = (event: unknown) => {
    if (!life.isActive() || !trusted(event) || !event || typeof event !== 'object' || used(event))
      return false;
    remember(event);
    return true;
  };
  const capture = (event: unknown) => {
    if (!reserve(event)) return null;
    let consumed = false;
    return async (open: boolean): Promise<boolean> => {
      if (consumed || !life.isActive() || typeof open !== 'boolean') return false;
      consumed = true;
      try {
        const result = await host.set(open);
        return life.isActive() && result === true;
      } catch {
        return false;
      }
    };
  };
  const captureEntry = (event: unknown) => {
    if (!reserve(event)) return null;
    let consumed = false;
    return async (entry: 'hidden' | 'hover' | 'pin'): Promise<boolean> => {
      if (consumed || !life.isActive() || !['hidden', 'hover', 'pin'].includes(entry)) return false;
      consumed = true;
      try {
        const saved = await host.saveEntry?.(entry);
        return life.isActive() && saved === true;
      } catch {
        return false;
      }
    };
  };
  const readEntry = () => (life.isActive() ? host.readEntry?.() : undefined);
  const isGuideDismissed = () => life.isActive() && host.readGuideDismissed?.() === true;
  const dismissGuide = (event: unknown) => {
    if (!reserve(event)) return false;
    try {
      return host.dismissGuide?.() === true && life.isActive();
    } catch {
      return false;
    }
  };
  return Object.freeze({
    query,
    capture,
    captureEntry,
    readEntry,
    isGuideDismissed,
    dismissGuide,
    isActive: () => life.isActive(),
  });
}

export const CLIENT_PANEL_PATCHES = Object.freeze([
  {
    name: '原引导关闭只接受真实原控件事件',
    before: 'o.stopPropagation(),e.onDismiss()',
    after: 'o.stopPropagation();if(__aibrowsePanel.dismissGuide(o))e.onDismiss()',
  },
  {
    name: '原引导读取同文档已关闭状态',
    before: 'if(await Qn(pve,"")){o.current=!0;return}',
    after: 'if(__aibrowsePanel.isGuideDismissed()||await Qn(pve,"")){o.current=!0;return}',
  },
  {
    name: '原引导关闭采用已提交的同文档状态',
    before:
      'i.current=!0,o.current=!0,r(!1),Rn(pve,new Date().toISOString()).catch(g=>I.error("persist float ball guide dismissal",g))',
    after: 'i.current=!0,o.current=!0,r(!1)',
  },
  {
    name: '原入口设置组件持有递增意图序号',
    before: 'function Jlt(e){let{t}=xe(),n=rs()',
    after:
      'function Jlt(e){const __aibrowseEntryEpoch=ie(0);kt(()=>()=>{__aibrowseEntryEpoch.current++},[]);let{t}=xe(),n=rs()',
  },
  {
    name: '每个原入口设置意图独立编号',
    before: 'if(g.type==="sidePanelEntry"){e.setSidePanelEntryOverride(g.sidePanelEntry);',
    after:
      'if(g.type==="sidePanelEntry"){const __aibrowseEntryIntent=++__aibrowseEntryEpoch.current;e.setSidePanelEntryOverride(g.sidePanelEntry);',
  },
  {
    name: '失败回滚保留已提交的入口设置',
    before: 'e.setSidePanelEntryOverride(h=>h===g.sidePanelEntry?void 0:h)',
    after:
      'if(__aibrowsePanel.isActive()&&__aibrowseEntryEpoch.current===__aibrowseEntryIntent)e.setSidePanelEntryOverride(__aibrowsePanel.readEntry())',
  },
  {
    name: '成功与失败回执均仅当前意图同步界面',
    before: 'p.then(h=>{h||f()},f);return}if(g.type==="hide")',
    after: 'p.then(f,f);return}if(g.type==="hide")',
  },
  {
    name: '原浮球开关传递真实事件',
    before: 'onClick:()=>{e.disabled||e.onChange(!e.checked)}',
    after: 'onClick:event=>{e.disabled||e.onChange(!e.checked,event)}',
  },
  {
    name: '原侧栏入口设置捕获一次真实意图',
    before:
      'y=we(w=>{u(w?"hover":"hidden"),e.onConfirm?.({type:"sidePanelEntry",sidePanelEntry:w?"hover":"hidden"})},[e.onConfirm])',
    after:
      'y=we((w,event)=>{const commit=__aibrowsePanel.captureEntry(event);if(!commit)return;u(w?"hover":"hidden"),e.onConfirm?.({type:"sidePanelEntry",sidePanelEntry:w?"hover":"hidden",__aibrowseCommit:commit})},[e.onConfirm])',
  },
  {
    name: '原入口设置只经私有CAS提交并保留失败回滚',
    before: 'let p=i(h=>sl({...h},{sidePanelEntry:g.sidePanelEntry})),f=()=>',
    after:
      'let p=typeof g.__aibrowseCommit==="function"?g.__aibrowseCommit(g.sidePanelEntry):Promise.resolve(false),f=()=>',
  },
  {
    name: '原浮球侧栏状态读取宿主',
    before:
      'async function Wd(){try{return Di.getIsOpenSidePanel()||await rL()?!0:await Ee("background",{method:"isOpenSidePanel"})}catch{return!1}}',
    after: 'async function Wd(){return __aibrowsePanel.query()}',
  },
  {
    name: '原浮球侧栏点击捕获真实意图',
    before: 'onClick:async()=>{c(),m.current=!!await Wd();let C=!m.current;',
    after:
      'onClick:async event=>{const commit=__aibrowsePanel.capture(event);if(!commit)return;c(),m.current=!!await Wd();let C=!m.current;',
  },
  {
    name: '原浮球侧栏提交固定宿主动作',
    before: 'ua(e,"float_ball",C),m.current=C',
    after: 'if(await commit(C))m.current=C',
  },
  {
    name: '原齿轮侧栏菜单真实点击直达宿主',
    before: 'Y=async()=>{await G(!b),i.current?.onClose()}',
    after:
      'Y=async event=>{const commit=__aibrowsePanel.capture(event);if(!commit)return;const open=!await __aibrowsePanel.query();if(await commit(open)){y(open);i.current?.onClose()}}',
  },
]);

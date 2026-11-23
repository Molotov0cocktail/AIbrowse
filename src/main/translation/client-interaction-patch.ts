/** Serialized into the isolated client closure; page objects cannot provide trust. */
export function createClientTrustedInput(life: { isActive(): boolean }) {
  const sample = new Event('aibrowse-input-brand');
  const trusted =
    Object.getOwnPropertyDescriptor(sample, 'isTrusted')?.get ??
    Object.getOwnPropertyDescriptor(Event.prototype, 'isTrusted')?.get;
  const apply = Reflect.apply;
  return (event: unknown): boolean => {
    if (!life.isActive() || !trusted) return false;
    try {
      return apply(trusted, event, []) === true;
    } catch {
      return false;
    }
  };
}

/** Fixed original function fragments, applied after the indexed lifecycle transform. */
export const CLIENT_INTERACTION_PATCHES = Object.freeze([
  {
    name: '原快捷键只接受真实输入',
    before: 'function _$e(e){let t=_he(e),n=i=>{let o=R$e(i,t);',
    after:
      'function _$e(e){let t=_he(e),n=i=>{if(!__aibrowseTrustedInput(i))return;let o=R$e(i,t);',
  },
  {
    name: '原浮球手势开始只接受真实输入',
    before: 'let O=j=>{j.preventDefault&&j.preventDefault(),x.current=j.clientX',
    after:
      'let O=(j,trustedEvent=j)=>{if(!__aibrowseTrustedInput(trustedEvent))return;j.preventDefault&&j.preventDefault(),x.current=j.clientX',
  },
  {
    name: '原浮球手势结束只接受真实输入',
    before: 'U=async(j,z)=>{if(j.preventDefault&&j.preventDefault(),',
    after:
      'U=async(j,z,trustedEvent=j)=>{if(!__aibrowseTrustedInput(trustedEvent))return;if(j.preventDefault&&j.preventDefault(),',
  },
  {
    name: '原浮球触屏开始保留真实事件',
    before: 'O(j.changedTouches[0])',
    after: 'O(j.changedTouches[0],j)',
  },
  {
    name: '原浮球触屏结束保留真实事件',
    before: 'U(j.changedTouches[0],{immediateDeactivate:z})',
    after: 'U(j.changedTouches[0],{immediateDeactivate:z},j)',
  },
  {
    name: '原页面与输入快捷键由主文档接管',
    before: 'if(!KG(e.config.rawUserConfig,i,hx()))return!1;',
    after:
      'if(i!=="toggleTranslatePage"&&i!=="translateInputBox"&&!KG(e.config.rawUserConfig,i,hx()))return!1;',
  },
]);

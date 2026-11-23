import { assetHash } from './client-assets';
import { TRANSLATION_UI_ASSETS } from './ui-catalog';

export type ClientLocaleTree = { readonly [key: string]: string | ClientLocaleTree };

/** Validate static program dictionaries, never user data or remotely updated locale content. */
export function parseClientLocaleTree(input: unknown): ClientLocaleTree {
  let nodes = 0;
  const visit = (value: unknown, depth: number): string | ClientLocaleTree => {
    if (++nodes > 100000 || depth > 16) throw Error('原语言字典结构越界');
    if (typeof value === 'string') {
      if (value.length > 16384) throw Error('原语言文案越界');
      return value;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error('原语言字典类型无效');
    const result: Record<string, string | ClientLocaleTree> = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      if (
        typeof key !== 'string' ||
        key.length > 256 ||
        ['__proto__', 'constructor', 'prototype'].includes(key)
      )
        throw Error('原语言字典键无效');
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field || !('value' in field)) throw Error('原语言字典不得含访问器');
      result[key] = visit(field.value, depth + 1);
    }
    return Object.freeze(result);
  };
  const result = visit(input, 0);
  if (typeof result === 'string') throw Error('原语言字典根类型无效');
  return result;
}

export function selectClientLocales(bytes: Buffer, language: string): ClientLocaleTree {
  const identity = TRANSLATION_UI_ASSETS['locales.json'];
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.byteLength !== identity.bytes ||
    assetHash(bytes) !== identity.sha256
  )
    throw Error('原语言资产身份不符');
  if (!/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/.test(language)) throw Error('原界面语言无效');
  const all = parseClientLocaleTree(JSON.parse(bytes.toString('utf8')));
  if (!all.en || typeof all.en === 'string') throw Error('原英语回退字典缺失');
  const selected: Record<string, ClientLocaleTree> = { en: all.en };
  if (language !== 'en' && Object.hasOwn(all, language)) {
    const translated = all[language];
    if (!translated || typeof translated === 'string') throw Error('原界面字典无效');
    selected[language] = translated;
  }
  return Object.freeze(selected);
}

export const CLIENT_LOCALE_PATCH = Object.freeze({
  name: '原界面语言只读固定资产',
  before: 'let n=await(await fetch(tt.runtime.getURL(cNe))).json();return mNe(n,e)',
  after: 'let n=__aibrowseSharedState?.locales;if(!n)return{};return mNe(n,e)',
});

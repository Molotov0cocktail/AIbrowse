import { createHash } from 'node:crypto';
import { TRANSLATION_UI_LOCAL_IMAGES } from './ui-local-image-catalog';

export function patchTranslationUiLocalImages(
  source: string,
  original: string,
  available: ReadonlyMap<string, Buffer>,
): string {
  if (
    createHash('sha256').update(original).digest('hex') !==
    'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058'
  )
    throw Error('原教程界面资产身份不符');
  let result = source;
  const replace = (needle: string, replacement: string) => {
    if (original.split(needle).length !== 2 || result.split(needle).length !== 2)
      throw Error('原教程界面接点不唯一');
    result = result.replace(needle, replacement);
  };
  for (const [name, identity] of Object.entries(TRANSLATION_UI_LOCAL_IMAGES)) {
    replace(
      '`${z.R2_UPLOADS_BASE_URL}/' + identity.filename + '`',
      available.has(name) ? JSON.stringify('aibrowse-translation-ui://client/' + name) : 'null',
    );
  }
  // Retain the exact original component and both preview widgets when cached.
  replace('c(qi,{src:e.desktopImage,', 'e.desktopImage&&c(qi,{src:e.desktopImage,');
  replace('c(qi,{src:e.mobileImage,', 'e.mobileImage&&c(qi,{src:e.mobileImage,');
  const entry = 'function IFe(e){return c("section",{class:"subtitle-hero",children:[';
  replace(
    entry,
    entry +
      '(!e.desktopImage||!e.mobileImage)&&c("p",{role:"status",children:"部分字幕教程图片未缓存或校验失败，当前离线不可用。字幕设置仍可使用。"}),',
  );
  return result;
}

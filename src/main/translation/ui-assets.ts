import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { TRANSLATION_UI_ASSETS } from './ui-catalog';
import { TRANSLATION_UI_LOCAL_IMAGES } from './ui-local-image-catalog';
export const TRANSLATION_UI_ORIGIN = 'aibrowse-translation-ui://client';
export type TranslationUiAssetName = keyof typeof TRANSLATION_UI_ASSETS;
export function readTranslationUiAssets(directory: string): ReadonlyMap<string, Buffer> {
  if (!path.isAbsolute(directory) || directory.startsWith('\\\\') || directory.includes('\0'))
    throw new Error('翻译界面资产目录无效');
  const verifyDirectory = (input: string) => {
    for (let cursor = input; ; cursor = path.dirname(cursor)) {
      const stat = fs.lstatSync(cursor);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('翻译界面资产目录含链接');
      if (path.dirname(cursor) === cursor) break;
    }
  };
  const values = new Map<string, Buffer>();
  let total = 0;
  for (const [name, identity] of Object.entries(TRANSLATION_UI_ASSETS)) {
    const filename = path.join(directory, name);
    verifyDirectory(path.dirname(filename));
    const before = fs.lstatSync(filename);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1 ||
      before.size !== identity.bytes
    )
      throw new Error('翻译界面资产身份不符');
    total += before.size;
    if (total > 32 * 1024 * 1024) throw new Error('翻译界面资产预算耗尽');
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const opened = fs.fstatSync(fd);
      if (
        opened.ino !== before.ino ||
        opened.dev !== before.dev ||
        opened.size !== before.size ||
        opened.nlink !== 1
      )
        throw new Error('翻译界面资产已变化');
      const bytes = Buffer.alloc(opened.size);
      let offset = 0;
      while (offset < bytes.length) {
        const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!n) throw new Error('翻译界面资产不完整');
        offset += n;
      }
      verifyDirectory(path.dirname(filename));
      const after = fs.lstatSync(filename);
      if (
        after.isSymbolicLink() ||
        after.ino !== opened.ino ||
        after.dev !== opened.dev ||
        after.nlink !== 1 ||
        createHash('sha256').update(bytes).digest('hex') !== identity.sha256
      )
        throw new Error('翻译界面资产摘要不符');
      values.set(name, bytes);
    } finally {
      fs.closeSync(fd);
    }
  }
  return values;
}
export function translationUiResourceName(input: string): string | null {
  try {
    if (input.includes('/../') || input.includes('/./')) return null;
    const url = new URL(input);
    if (
      url.protocol !== 'aibrowse-translation-ui:' ||
      url.hostname !== 'client' ||
      url.username ||
      url.password ||
      url.port ||
      url.search
    )
      return null;
    const name = url.pathname.slice(1);
    if (
      (!Object.hasOwn(TRANSLATION_UI_ASSETS, name) &&
        !Object.hasOwn(TRANSLATION_UI_LOCAL_IMAGES, name)) ||
      input.includes('%') ||
      input.includes('\\') ||
      (Object.hasOwn(TRANSLATION_UI_LOCAL_IMAGES, name) &&
        input !== `${TRANSLATION_UI_ORIGIN}/${name}`)
    )
      return null;
    return name;
  } catch {
    return null;
  }
}

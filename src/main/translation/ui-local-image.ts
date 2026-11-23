import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { TRANSLATION_UI_LOCAL_IMAGES } from './ui-local-image-catalog';

export function verifyTranslationUiImageDirectory(directory: string): void {
  if (
    !path.isAbsolute(directory) ||
    directory.startsWith('\\\\') ||
    directory.includes('\0') ||
    directory.slice(path.parse(directory).root.length).includes(':') ||
    path.normalize(directory) !== directory
  )
    throw Error('教程图片目录无效');
  for (let cursor = directory; ; cursor = path.dirname(cursor)) {
    const stat = fs.lstatSync(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('教程图片目录含链接');
    if (path.dirname(cursor) === cursor) break;
  }
}

export function readTranslationUiLocalImage(directory: string, name: string): Buffer {
  if (!Object.hasOwn(TRANSLATION_UI_LOCAL_IMAGES, name)) throw Error('教程图片名称无效');
  const identity = TRANSLATION_UI_LOCAL_IMAGES[name as keyof typeof TRANSLATION_UI_LOCAL_IMAGES];
  verifyTranslationUiImageDirectory(directory);
  const filename = path.join(directory, identity.filename);
  const before = fs.lstatSync(filename);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1 ||
    before.size !== identity.bytes
  )
    throw Error('教程图片身份不符');
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    const same = (stat: fs.Stats) =>
      stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.ino === before.ino &&
      stat.dev === before.dev &&
      stat.nlink === 1 &&
      stat.size === identity.bytes;
    if (!same(opened)) throw Error('教程图片已变化');
    const bytes = Buffer.alloc(identity.bytes);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw Error('教程图片不完整');
      offset += count;
    }
    verifyTranslationUiImageDirectory(directory);
    if (
      !same(fs.fstatSync(fd)) ||
      !same(fs.lstatSync(filename)) ||
      bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes.subarray(12, 16).toString() !== 'IHDR' ||
      bytes.readUInt32BE(16) !== identity.width ||
      bytes.readUInt32BE(20) !== identity.height ||
      bytes.subarray(-12).toString('hex') !== '0000000049454e44ae426082' ||
      createHash('sha256').update(bytes).digest('hex') !== identity.sha256
    )
      throw Error('教程图片摘要不符');
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

/** Optional images cannot disable the rest of the original options UI. */
export function readTranslationUiLocalImages(directory: string): ReadonlyMap<string, Buffer> {
  const result = new Map<string, Buffer>();
  for (const name of Object.keys(TRANSLATION_UI_LOCAL_IMAGES)) {
    try {
      result.set(name, readTranslationUiLocalImage(directory, name));
    } catch {
      /* Missing or rejected images receive an explicit offline UI fallback. */
    }
  }
  return result;
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { translationUiResourceName } from './ui-assets';
import { readTranslationUiLocalImage, readTranslationUiLocalImages } from './ui-local-image';
import { TRANSLATION_UI_LOCAL_IMAGES } from './ui-local-image-catalog';
import { patchTranslationUiLocalImages } from './ui-local-image-patch';

const name = 'local-images/subtitle-JTy2EYfuiJYIHp4J.png';
const identity = TRANSLATION_UI_LOCAL_IMAGES[name];
const temporary: string[] = [];
const temp = () => {
  const result = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-images-'));
  temporary.push(result);
  return result;
};
afterEach(() => {
  for (const directory of temporary.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

describe('本机原教程图路由', () => {
  it('只准入明确原教程图片资源', () => {
    expect(
      translationUiResourceName(
        'aibrowse-translation-ui://client/local-images/subtitle-JTy2EYfuiJYIHp4J.png',
      ),
    ).toBe('local-images/subtitle-JTy2EYfuiJYIHp4J.png');
    expect(
      translationUiResourceName('aibrowse-translation-ui://client/local-images/unknown.png'),
    ).toBeNull();
  });
  it.each(['?x=1', '#x', '/extra', '%00'])('拒绝图片URL附加%s', (suffix) => {
    expect(
      translationUiResourceName(`aibrowse-translation-ui://client/${name}${suffix}`),
    ).toBeNull();
  });
  it.each([
    'https://client/',
    'aibrowse-translation-ui://other/',
    'aibrowse-translation-ui://user@client/',
    'aibrowse-translation-ui://client:1/',
  ])('拒绝外部或凭据origin %s', (prefix) => {
    expect(translationUiResourceName(prefix + name)).toBeNull();
  });
  it('拒绝未知或穿越资源名', () => {
    for (const value of [
      '../subtitle-JTy2EYfuiJYIHp4J.png',
      '__proto__',
      'local-images/unknown.png',
    ])
      expect(() => readTranslationUiLocalImage(temp(), value)).toThrow();
  });
  it('缺失缓存不影响其它UI', () => {
    expect(readTranslationUiLocalImages(path.join(temp(), 'missing')).size).toBe(0);
  });
  it('拒绝相对路径及ADS', () => {
    expect(() => readTranslationUiLocalImage('.', name)).toThrow();
    expect(() => readTranslationUiLocalImage(temp() + ':stream', name)).toThrow();
  });
  it('拒绝同长伪造PNG', () => {
    const directory = temp();
    const bytes = Buffer.alloc(identity.bytes);
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
    bytes.writeUInt32BE(identity.width, 16);
    bytes.writeUInt32BE(identity.height, 20);
    Buffer.from('0000000049454e44ae426082', 'hex').copy(bytes, bytes.length - 12);
    fs.writeFileSync(path.join(directory, identity.filename), bytes);
    expect(() => readTranslationUiLocalImage(directory, name)).toThrow('摘要');
    expect(readTranslationUiLocalImages(directory).size).toBe(0);
  });
  it('拒绝大小异常且不读取超额文件', () => {
    const directory = temp();
    fs.writeFileSync(path.join(directory, identity.filename), Buffer.alloc(1));
    expect(() => readTranslationUiLocalImage(directory, name)).toThrow('身份');
  });
  it('拒绝硬链接', () => {
    const directory = temp();
    const original = path.join(directory, 'original');
    fs.writeFileSync(original, Buffer.alloc(identity.bytes));
    fs.linkSync(original, path.join(directory, identity.filename));
    expect(() => readTranslationUiLocalImage(directory, name)).toThrow('身份');
  });
  it('拒绝目录junction或符号链接', () => {
    const parent = temp();
    const original = temp();
    const link = path.join(parent, 'linked');
    fs.symlinkSync(original, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => readTranslationUiLocalImage(link, name)).toThrow('链接');
  });
  it('非固定options原件不得改写', () => {
    expect(() => patchTranslationUiLocalImages('bad', 'bad', new Map())).toThrow('身份');
  });
});

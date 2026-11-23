import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readClientAssets, verifyClientAssets } from './client-assets';
const roots: string[] = [];
const root = () => {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-assets-'));
  roots.push(value);
  return value;
};
afterEach(() => {
  for (const directory of roots.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});
describe('本机程序资产身份', () => {
  it('拒绝相对目录与网络路径', () => {
    expect(() => readClientAssets('relative')).toThrow();
    expect(() => readClientAssets('\\\\host\\share')).toThrow();
  });
  it('拒绝内容摘要不符', () => {
    const dir = root();
    fs.writeFileSync(path.join(dir, 'content_main.js'), 'altered');
    expect(() => readClientAssets(dir)).toThrow('资产身份不符');
  });
  it('拒绝hardlink程序文件', () => {
    const dir = root();
    fs.writeFileSync(path.join(dir, 'source'), 'x');
    fs.linkSync(path.join(dir, 'source'), path.join(dir, 'content_main.js'));
    expect(() => readClientAssets(dir)).toThrow('程序文件无效');
  });
  it('拒绝目录junction', () => {
    const dir = root();
    const target = path.join(dir, 'target');
    fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(dir, 'link'), 'junction');
    expect(() => readClientAssets(path.join(dir, 'link'))).toThrow('不得使用链接');
  });
  it('拒绝超预算文件', () => {
    const dir = root();
    const handle = fs.openSync(path.join(dir, 'content_main.js'), 'w');
    fs.ftruncateSync(handle, 16000001);
    fs.closeSync(handle);
    expect(() => readClientAssets(dir)).toThrow('程序文件无效');
  });
  it('脚本构建不得信任结构伪造的资产对象', () => {
    expect(() =>
      verifyClientAssets({
        'content_main.js': 'x',
        'default_config.content.json': '{}',
        'manifest.json': '{}',
      }),
    ).toThrow('资产身份不符');
  });
});

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const CLIENT_ASSET_HASHES = Object.freeze({
  'content_main.js': '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  'default_config.content.json': '2e0cdb10b06198b28f76815647ca71434ce0499524f30414cc166d5b8cb93320',
  'manifest.json': '8aba8ae1f8c121860c046e7a6f2910c7ec2b0178656f37a0d73b574d3dcb1165',
});
export type ClientAssetName = keyof typeof CLIENT_ASSET_HASHES;
export type ClientAssets = Readonly<Record<ClientAssetName, string>>;
export const assetHash = (bytes: string | Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

export function verifyClientAssets(assets: ClientAssets): void {
  for (const name of Object.keys(CLIENT_ASSET_HASHES) as ClientAssetName[]) {
    if (
      typeof assets[name] !== 'string' ||
      Buffer.byteLength(assets[name]) > 16000000 ||
      assetHash(assets[name]) !== CLIENT_ASSET_HASHES[name]
    )
      throw new Error('本机翻译程序资产身份不符');
  }
}

/** Read only the three allowlisted program files, never extension profile or settings files. */
export function readClientAssets(directory: string): ClientAssets {
  if (!path.isAbsolute(directory) || directory.startsWith('\\\\') || directory.includes('\0'))
    throw new Error('本机翻译程序目录无效');
  const root = path.resolve(directory);
  for (let cursor = root; ; cursor = path.dirname(cursor)) {
    const stat = fs.lstatSync(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error('本机翻译程序目录不得使用链接');
    if (path.dirname(cursor) === cursor) break;
  }
  const values = {} as Record<ClientAssetName, string>;
  let total = 0;
  for (const name of Object.keys(CLIENT_ASSET_HASHES) as ClientAssetName[]) {
    const filename = path.join(root, name);
    const before = fs.lstatSync(filename);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 16000000)
      throw new Error('本机翻译程序文件无效');
    const handle = fs.openSync(filename, 'r');
    try {
      const opened = fs.fstatSync(handle);
      if (
        !opened.isFile() ||
        opened.dev !== before.dev ||
        opened.ino !== before.ino ||
        opened.size !== before.size
      )
        throw new Error('本机翻译程序文件已变化');
      total += opened.size;
      if (total > 24000000) throw new Error('本机翻译程序资产预算耗尽');
      const bytes = Buffer.alloc(opened.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = fs.readSync(handle, bytes, offset, bytes.length - offset, offset);
        if (!count) throw new Error('本机翻译程序资产不完整');
        offset += count;
      }
      const after = fs.lstatSync(filename);
      if (
        after.isSymbolicLink() ||
        after.ino !== opened.ino ||
        after.dev !== opened.dev ||
        after.size !== opened.size ||
        assetHash(bytes) !== CLIENT_ASSET_HASHES[name]
      )
        throw new Error('本机翻译程序资产身份不符');
      values[name] = bytes.toString('utf8');
    } finally {
      fs.closeSync(handle);
    }
  }
  verifyClientAssets(values);
  return Object.freeze(values);
}

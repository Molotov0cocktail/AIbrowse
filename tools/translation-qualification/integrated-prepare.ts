import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  readClientAssets,
  assetHash,
  CLIENT_ASSET_HASHES,
} from '../../src/main/translation/client-assets';
import { buildClientScript } from '../../src/main/translation/client-script';
const [source, destination] = process.argv.slice(2);
if (!source || !destination || !path.isAbsolute(destination))
  throw new Error('需要本机程序目录和隔离输出目录');
const assets = readClientAssets(source);
const prepared = buildClientScript(assets);
new vm.Script(prepared.script);
fs.mkdirSync(destination, { recursive: true });
fs.writeFileSync(path.join(destination, 'client.js'), prepared.script);
fs.writeFileSync(path.join(destination, 'manifest.json'), assets['manifest.json']);
fs.writeFileSync(
  path.join(destination, 'assets.json'),
  JSON.stringify(
    {
      assets: CLIENT_ASSET_HASHES,
      scriptSha256: prepared.sha256,
      patches: prepared.patches,
      builderSha256: assetHash(fs.readFileSync('src/main/translation/client-script.ts')),
    },
    null,
    2,
  ),
);
process.stdout.write(
  JSON.stringify({ parsed: true, patches: prepared.patches.length, sha256: prepared.sha256 }) +
    '\n',
);

// Bind every subtitle patch to the ordinary current client assembly, without executing it.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { defaultProgramPath, sha256 } from './subtitle-original.mjs';
const bundled = await build({
  stdin: {
    contents: `export {buildClientScript} from './src/main/translation/client-script';export {patchClientSubtitle} from './src/main/translation/client-subtitle-patch';export {readClientAssets} from './src/main/translation/client-assets';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const assets = module.exports.readClientAssets(path.dirname(defaultProgramPath()));
const prepared = module.exports.buildClientScript(assets);
const integrated = prepared.patches.some((patch) => patch.name === '原字幕私有媒体及原处理链接入');
const patched = integrated
  ? prepared.script
  : module.exports.patchClientSubtitle(prepared.script, assets['content_main.js']);
new Function('return ' + patched);
for (const needle of [
  '__aibrowseSubtitle.callVz(',
  '__aibrowseSubtitle.multipleTranslate.bind(',
  '__aibrowseSubtitle.fetch(this,t)',
  '__aibrowseSubtitle.componentFor(',
  '__aibrowseSubtitle.onRoot(',
  'wA(e.ctx,i.current.map(cue=>({...cue}))',
])
  assert.ok(patched.includes(needle), needle);
assert.equal(patched.split('async request(t){if(__aibrowseSubtitle.hasOwner(this))').length, 2);
const destination = path.resolve(
  process.argv[2] ?? 'log/translation-integration-20261107/subtitle-patch-original.json',
);
fs.writeFileSync(
  destination,
  JSON.stringify(
    {
      status: 'PASS限定原接点与语法',
      integrated,
      source: sha256(assets['content_main.js']),
      priorAssembly: prepared.sha256,
      patched: sha256(patched),
      patchBytes: fs.statSync('src/main/translation/client-subtitle-patch.ts').size,
      network: 0,
      provider: 0,
      native: 0,
    },
    null,
    2,
  ) + '\n',
);
process.stdout.write(destination + '\n');

// Review the pinned installed program allowlist and generated script without executing the client.
import fs from 'node:fs';
import process from 'node:process';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { defaultProgramPath } from './subtitle-original.mjs';
const result = await build({
  stdin: {
    contents: `export {readClientAssets} from './src/main/translation/client-assets'; export {buildClientScript} from './src/main/translation/client-script';`,
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'cjs',
  bundle: true,
  write: false,
});
const mod = { exports: {} };
new Function('require', 'module', 'exports', result.outputFiles[0].text)(
  createRequire(import.meta.url),
  mod,
  mod.exports,
);
const assets = mod.exports.readClientAssets(path.dirname(defaultProgramPath()));
const built = mod.exports.buildClientScript(assets);
new Function('return ' + built.script);
for (const required of [
  'async function _5e(e){return __aibrowseSubtitle.start();',
  '__aibrowseSubtitle.fetch(this,t)',
  'wA(e.ctx,i.current.map(cue=>({...cue}))',
  '__aibrowseSubtitle.bindSentences(t,e.sentences)',
  '__aibrowseSubtitle.prepare(t,t.targetLanguage)',
  '__aibrowseSubtitle.currentOwner(t)',
  '__aibrowseSubtitle.componentFor(n,Ndt)',
  '__aibrowseSubtitle.onRoot(n,g,m)',
  '__aibrowseSubtitle.flushGenerated();',
  '__aibrowseSubtitle.markup(e,S)',
  '__aibrowseSubtitle.markup(e,C||"")',
])
  assert.ok(built.script.includes(required), required);
assert.equal(
  built.script.split('async request(t){if(__aibrowseSubtitle.hasOwner(this))').length,
  2,
);
const sources = [
  'src/shared/types/translation-subtitle.ts',
  'src/main/translation/subtitle-cue-table.ts',
  'src/main/translation/subtitle-session.ts',
  'src/main/translation/text-runtime.ts',
  'src/main/translation/request-capacity.ts',
  'src/main/translation/content-bridge.ts',
  'src/preload/translation.ts',
  'src/main/translation/client-subtitle-transport.ts',
  'src/main/translation/client-subtitle-guard.ts',
  'src/main/translation/client-subtitle-settings.ts',
  'src/main/translation/client-subtitle-patch.ts',
  'src/main/translation/client-script.ts',
  'src/main/translation/client-facade.ts',
  'src/main/translation/client-coordinator.ts',
  'src/main/translation/client-interaction-settings.ts',
  'src/main/translation/ui-interaction-settings.ts',
  'src/main/translation/subtitle-markup.ts',
  'src/main/translation/source-projection.ts',
  'src/main/translation/client-protocol.ts',
  'src/main/translation/text-protocol.ts',
  'src/main/translation/ui-facade.ts',
  'src/main/translation/client-settings.ts',
  'src/main/translation/local-backup-schema.ts',
].sort();
const hash = (value) => createHash('sha256').update(value).digest('hex');
const hashes = Object.fromEntries(sources.map((file) => [file, hash(fs.readFileSync(file))]));
process.stdout.write(
  JSON.stringify(
    {
      status: 'PASS限定整装接点和语法',
      sourceHashes: hashes,
      finalhash: hash(sources.map((file) => file + '\0' + hashes[file] + '\n').join('')),
      assemblySha256: built.sha256,
      installedContentSha256: hash(assets['content_main.js']),
      scope:
        'static pinned allowlist only; no browser bootstrap, no native/network/provider; not a media or UI verdict',
    },
    null,
    2,
  ) + '\n',
);

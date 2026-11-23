import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { readTranslationUiLocalImages } from '../../src/main/translation/ui-local-image';
import { TRANSLATION_UI_LOCAL_IMAGES } from '../../src/main/translation/ui-local-image-catalog';
import { patchTranslationUiLocalImages } from '../../src/main/translation/ui-local-image-patch';

const [originalPath, cacheDirectory] = process.argv.slice(2);
if (!originalPath || !cacheDirectory) throw Error('需要显式原options路径与离线缓存目录');
const original = fs.readFileSync(originalPath, 'utf8');
const assets = readTranslationUiLocalImages(path.resolve(cacheDirectory));
assert.equal(assets.size, 2);
let assertions = 1;
for (const available of [assets, new Map(), new Map([Array.from(assets)[0]!])]) {
  const patched = patchTranslationUiLocalImages(original, original, available);
  new vm.Script(patched);
  for (const [name, identity] of Object.entries(TRANSLATION_UI_LOCAL_IMAGES)) {
    assert.equal(patched.includes('`${z.R2_UPLOADS_BASE_URL}/' + identity.filename + '`'), false);
    assert.equal(patched.includes('aibrowse-translation-ui://client/' + name), available.has(name));
    assertions += 2;
  }
  const start = patched.indexOf('function IFe(');
  const end = patched.indexOf('function Use(', start);
  const calls: string[] = [];
  const context = vm.createContext({
    c: (kind: string, props: unknown) => {
      calls.push(kind);
      return { kind, props };
    },
    qi: 'original-preview',
    Use: 'original-menu',
  });
  const names = Array.from(assets.keys());
  const result = vm.runInContext(
    patched.slice(start, end) +
      ';IFe(' +
      JSON.stringify({
        desktopImage: available.has(names[0]!) ? names[0] : null,
        mobileImage: available.has(names[1]!) ? names[1] : null,
        description: 'kept description',
        supportSitesHtml: 'kept sites',
      }) +
      ')',
    context,
  );
  assert.equal(calls.filter((kind) => kind === 'original-preview').length, available.size);
  assert.equal(calls.filter((kind) => kind === 'original-menu').length, available.size);
  assert.equal(JSON.stringify(result).includes('当前离线不可用'), available.size !== 2);
  assert.equal(JSON.stringify(result).includes('kept description'), true);
  assertions += 4;
}
console.log(
  JSON.stringify({
    status: 'PASS',
    assertions,
    optionsSha256: createHash('sha256').update(original).digest('hex'),
    assets: Array.from(assets, ([name, bytes]) => ({
      name,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })),
    networkRequests: 0,
  }),
);

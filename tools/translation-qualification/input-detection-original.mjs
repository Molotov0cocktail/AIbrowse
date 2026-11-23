// Actual pinned Tt/yb and embedded language libraries; only external detection ports are stand-ins.
import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { build } from 'esbuild';
const source = fs.readFileSync(process.argv[2], 'utf8');
const sha = (text) => createHash('sha256').update(text).digest('hex');
assert.equal(sha(source), '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e');
const bundled = await build({
  entryPoints: ['src/main/translation/client-input-patch.ts'],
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
let lifecycleFactory;
let candidate = module.exports.patchClientInput(source);
if (process.argv.includes('--lifecycle')) {
  const load = async (file) => {
    const b = await build({
      entryPoints: [file],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    });
    const m = { exports: {} };
    new Function('require', 'module', 'exports', b.outputFiles[0].text)(
      createRequire(import.meta.url),
      m,
      m.exports,
    );
    return m.exports;
  };
  const { patchClientLifecycle } = await load('src/main/translation/client-lifecycle-patch.ts');
  lifecycleFactory = (await load('src/main/translation/client-lifecycle.ts')).createClientLifecycle;
  candidate = module.exports.patchClientInput(patchClientLifecycle(source), source);
}
function make(text) {
  const ast = ts.createSourceFile('pinned.js', text, 99, true, 1),
    functions = new Map(),
    initializers = new Map();
  const initNames = ['uG', 'dG', 'U7', 'bG', 'TG', 'SG', 'uZ', 'gZ', 'PS'];
  function scan(n) {
    if (ts.isFunctionDeclaration(n) && n.name) {
      const name = n.name.text;
      functions.set(name, functions.has(name) ? null : n);
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && initNames.includes(n.name.text))
      initializers.set(n.name.text, n.initializer);
    ts.forEachChild(n, scan);
  }
  scan(ast);
  assert.equal(initializers.size, initNames.length);
  const included = new Map(),
    skip = new Set(['T', 'Ne', 'Ct', 'PX', 'Ee', 'D0', 'xr', 'Qe', 'ln', 'iL']);
  function add(name) {
    if (skip.has(name) || included.has(name)) return;
    const n = functions.get(name);
    if (!n) return;
    included.set(name, n.getText(ast));
    refs(n);
  }
  function refs(n) {
    if (ts.isIdentifier(n) && functions.get(n.text)) add(n.text);
    ts.forEachChild(n, refs);
  }
  for (const root of ['Tt', 'yb', 'tNe', 'eNe', 'm0', 'xG', '__aibrowseInputDetect']) add(root);
  for (const name of ['yKe', 'v9']) included.set(name, functions.get(name).getText(ast));
  for (const n of initializers.values()) refs(n);
  const counts = { PX: 0, Ee: 0, D0: 0, debug: 0, error: 0 };
  const context = vm.createContext(
    {
      __aibrowseLife: lifecycleFactory?.(),
      document: { querySelector: () => ({}), body: {} },
      pageText: 'x',
      Oee: () => context.pageText,
      T() {},
      Ne() {},
      Ct() {},
      ee: (fn) => {
        let done = false;
        return () => {
          if (!done) {
            done = true;
            fn();
          }
        };
      },
      I: {
        debug() {
          counts.debug++;
        },
        error() {
          counts.error++;
        },
      },
      PX: async () => {
        counts.PX++;
        return 'auto';
      },
      Ee: async () => {
        counts.Ee++;
        return 'auto';
      },
      D0: async () => {
        counts.D0++;
        return [{ lang: 'fr' }];
      },
      xr: () => 'auto',
      Qe: () => false,
      ln: () => false,
      iL: () => false,
      rG: [],
    },
    { codeGeneration: { strings: false, wasm: false } },
  );
  vm.runInContext(
    [...included.values()].join('\n') +
      '\n' +
      [...initializers].map(([name, n]) => 'var ' + name + '=' + n.getText(ast) + ';').join('\n') +
      'SG();PS();',
    context,
    { timeout: 3000 },
  );
  return {
    context,
    counts,
    identities: Object.fromEntries([...included].map(([name, bytes]) => [name, sha(bytes)])),
    initializers: Object.fromEntries(
      [...initializers].map(([name, n]) => [name, sha(n.getText(ast))]),
    ),
  };
}
const old = make(source),
  next = make(candidate);
const pageOptions = { rule: { inputConfig: { autoLanguagePageEnable: true } } };
const oldPage = make(source);
assert.equal((await oldPage.context.yKe(pageOptions, {}, {}, 'ja')).lang, 'ja');
assert.equal(oldPage.counts.PX, 1);
assert.equal(oldPage.counts.Ee, 1);
const unknown = { text: 'x', ignorePageLang: true, serverDetect: true, logPrefix: 'fixture' };
assert.equal(await old.context.Tt(unknown), 'fr');
assert.equal(old.counts.D0, 1);
assert(old.counts.debug > 0);
const results = [];
for (const [text, expected] of [
  ['x', 'auto'],
  ['https://fixture.invalid/a', 'auto'],
  ['The green bicycle waits beside the quiet library every morning.', 'en'],
  ['这是一个用于测试本地语言识别的中文句子。', 'zh-CN'],
]) {
  const result = await next.context.__aibrowseInputDetect({ ...unknown, text });
  assert.equal(result, expected);
  results.push({ name: expected, textLength: text.length, result });
}
assert.deepEqual(next.counts, { PX: 0, Ee: 0, D0: 0, debug: 0, error: 0 });
assert.equal((await next.context.yKe(pageOptions, {}, {}, 'ja')).lang, 'ja');
assert.deepEqual(next.counts, { PX: 0, Ee: 0, D0: 0, debug: 0, error: 0 });
next.context.pageText = 'The green bicycle waits beside the quiet library every morning.';
assert.equal((await next.context.yKe(pageOptions, {}, {}, 'ja')).lang, 'en');
assert.deepEqual(next.counts, { PX: 0, Ee: 0, D0: 0, debug: 0, error: 0 });
const inputCounts = { ...next.counts };
const defaultPage = make(candidate);
assert.equal(await defaultPage.context.v9({}), 'auto');
assert.equal(defaultPage.counts.PX, 1);
assert.equal(defaultPage.counts.Ee, 1);
assert.equal(await next.context.Tt(unknown), 'fr');
assert.equal(next.counts.D0, 1);
assert.equal(next.counts.PX, 1);
assert.equal(next.counts.Ee, 1);
assert(next.counts.debug > 0);
fs.writeFileSync(
  process.argv[3],
  JSON.stringify(
    {
      sourceSha: sha(source),
      candidateSha: sha(candidate),
      originalRed: old.counts,
      originalPageRed: oldPage.counts,
      inputPageDetection: { unknownPreservesDefault: true, embeddedEnglish: true },
      unchangedDefaultPage: defaultPage.counts,
      inputCounts,
      unchangedDefault: next.counts,
      results,
      identities: next.identities,
      initializers: next.initializers,
      native: 'NOT RUN',
      externalRequests: 0,
      limitations: [
        'PX/background/server detector ports are offline counters; actual embedded m0/xG algorithms and original Tt thresholds execute.',
      ],
    },
    null,
    2,
  ) + '\n',
);
console.log(JSON.stringify({ pass: true, results, inputCounts, defaultPreserved: true }));

// Pinned c3/up language admission, offline; no Provider or native calls.
import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const source = fs.readFileSync(process.argv[2], 'utf8');
const sha = createHash('sha256').update(source).digest('hex');
assert.equal(sha, '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e');
const ast = ts.createSourceFile('original.js', source, 99, true, 1),
  pieces = {},
  identities = {};
function visit(n) {
  if (
    ts.isBinaryExpression(n) &&
    ts.isIdentifier(n.left) &&
    ['up', 'c3', 'ni', 'Nf'].includes(n.left.text) &&
    (ts.isClassExpression(n.right) || ts.isArrayLiteralExpression(n.right))
  ) {
    assert(!pieces[n.left.text]);
    pieces[n.left.text] = n.right.getText(ast);
    identities[n.left.text] = {
      start: n.right.getStart(ast),
      end: n.right.end,
      sha256: createHash('sha256').update(pieces[n.left.text]).digest('hex'),
    };
  }
  ts.forEachChild(n, visit);
}
visit(ast);
assert.equal(Object.keys(pieces).length, 4);
const languages = vm.runInNewContext(pieces.ni);
const named = vm.runInNewContext(pieces.Nf).map((row) => row[0]);
const full = [...new Set(['auto', ...languages])].join(',');
const results = [];
for (const langs of ['auto,zh-CN', 'en,zh-CN', full])
  for (const [from, to] of [
    ['en', 'zh-CN'],
    ['zh-CN', 'en'],
    ['en', 'ja'],
  ]) {
    const context = vm.createContext({ langs, from, to, calls: [], om: ['{{', '}}'], ye: Error });
    vm.runInContext(
      `class Bt{constructor(t){this.serviceConfig=t;this.requestTimeout=30000;this.retry=0;this.headerConfigs={}}handleBodyHeaders(h){return h}async request(a){calls.push(JSON.parse(a.body));return{translations:[{text:'synthetic translation'}]}}}const up=${pieces.up};const c3=${pieces.c3};var instance=new c3({url:'https://aibrowse-translation.invalid/text',langs},{},{},false);`,
      context,
    );
    let result,
      error = null;
    try {
      result = await vm.runInContext(
        `instance.translateList({text:['Synthetic input sentence.'],from,to})`,
        context,
      );
    } catch (e) {
      error = e.message;
    }
    const row = {
      catalog: langs === full ? 'fixed-original-catalog' : langs,
      from,
      to,
      requests: context.calls.length,
      error,
      returnedOriginal: result?.text?.[0] === 'Synthetic input sentence.',
    };
    if (langs === full) assert.equal(row.requests, 1);
    else if (!langs.split(',').includes(to)) {
      assert.equal(row.requests, 0);
      assert.match(error, /Unsupported language/);
    } else if (!langs.split(',').includes(from)) {
      assert.equal(row.requests, 0);
      assert.equal(row.returnedOriginal, true);
    } else assert.equal(row.requests, 1);
    results.push(row);
  }
const built = await build({
  entryPoints: ['src/main/translation/client-facade.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const hostCalls = [];
let generation = 0;
const facade = module.exports.createTranslationClientFacade({
  settings: {
    version: 2,
    revision: 1,
    values: {
      service: 'aibrowse-model',
      sourceLanguage: 'auto',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'zh-CN',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'none',
      pcFloatBall: { enable: false },
      inputTranslationService: 'aibrowse-model',
      inputTargetLanguage: 'zh-CN',
    },
  },
  manifest: { version: '1.34.4' },
  documentUrl: 'https://fixture.invalid/',
  getControlledConfig: async (_url, c) => c,
  host: {
    beginInput: async (x) => ({
      operationId: x.operationId,
      generation: ++generation,
      service: 'aibrowse-model',
      targetLanguages: [...new Set([x.requestedTargetLanguage, 'zh-CN'])],
    }),
    cancelInput: async () => true,
    cancel: async () => true,
    translate: async (x) => {
      hostCalls.push(x);
      return {
        ok: true,
        translations: x.paragraphs.map((p) => ({ id: p.id, text: 'synthetic translation' })),
      };
    },
  },
});
const config = (
  await facade.browser.runtime.sendMessage({
    from: 'content:main',
    to: 'background:main',
    payload: { method: 'getUserConfig' },
  })
).data.translationServices.custom1;
const production = [];
for (const [from, to] of [
  ['en', 'zh-CN'],
  ['zh-CN', 'en'],
  ['en', 'ja'],
]) {
  const operationId = 'language_' + production.length;
  const grant = await facade.inputTransport.begin({
    operationId,
    purpose: 'input',
    requestedTargetLanguage: to,
  });
  const before = hostCalls.length;
  const context = vm.createContext({
    config,
    from,
    to,
    om: ['{{', '}}'],
    ye: Error,
    send: (request) =>
      facade.inputTransport.fetch({
        operationId,
        generation: grant.generation,
        request: JSON.parse(JSON.stringify(request)),
      }),
  });
  vm.runInContext(
    `class Bt{constructor(t){this.serviceConfig=t;this.requestTimeout=30000;this.retry=2;this.headerConfigs={}}handleBodyHeaders(h){return h}request(a){return send(a)}}const up=${pieces.up};const c3=${pieces.c3};var instance=new c3(config,{},{},false);`,
    context,
  );
  let result,
    error = null;
  try {
    result = await vm.runInContext(
      `instance.translateList({text:['Synthetic input sentence.'],from,to})`,
      context,
    );
  } catch (e) {
    error = e.message;
  }
  production.push({
    from,
    to,
    typedCalls: hostCalls.length - before,
    error,
    returnedOriginal: result?.text?.[0] === 'Synthetic input sentence.',
  });
}
facade.dispose();
const catalog = {
  identities,
  ni: languages,
  Nf: named,
  onlyNi: languages.filter((x) => !named.includes(x)),
  onlyNf: named.filter((x) => !languages.includes(x)),
  duplicates: languages.filter((x, i) => languages.indexOf(x) !== i),
  nonLanguage: languages.filter(
    (x) => x !== 'auto' && !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/.test(x),
  ),
};
fs.writeFileSync(
  process.argv[3],
  JSON.stringify(
    {
      sha,
      originalCatalogCount: languages.length,
      namedCatalogCount: named.length,
      qualifiedCatalogCount: full.split(',').length,
      catalog,
      production,
      productionConfigLangs: config.langs,
      results,
      native: 'NOT RUN',
      externalRequests: 0,
      limitation:
        'Bt and main grant/Provider are explicit offline ports; production facade/input codec and actual up/c3 execute.',
    },
    null,
    2,
  ) + '\n',
);
console.log(
  JSON.stringify({
    originalCatalogCount: languages.length,
    namedCatalogCount: named.length,
    onlyNi: catalog.onlyNi,
    onlyNf: catalog.onlyNf,
    nonLanguage: catalog.nonLanguage,
    production,
  }),
);

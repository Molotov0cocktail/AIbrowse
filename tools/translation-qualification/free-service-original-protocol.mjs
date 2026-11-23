// Exercise the fixed original transport classes through the production facade, offline.
import fs from 'node:fs';
import crypto from 'node:crypto';
import process from 'node:process';
import vm from 'node:vm';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const source = fs.readFileSync(process.argv[2], 'utf8');
if (sha(source) !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('固定原模块摘要不符');
const ast = ts.createSourceFile(
  'client.js',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
const pieces = {};
function visit(node) {
  if (
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    ['Bt', 'np', 'xc', 'lre', 'UBe'].includes(node.left.text) &&
    (ts.isClassExpression(node.right) || ts.isArrayLiteralExpression(node.right))
  ) {
    pieces[node.left.text] = node.right.getText(ast);
  }
  if (ts.isFunctionDeclaration(node) && ['it', 'aBe', 'sBe'].includes(node.name?.text))
    pieces[node.name.text] = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
if (Object.keys(pieces).length !== 8) throw Error('固定协议原函数不完整');
const bundle = await build({
  stdin: {
    contents:
      "export {createTranslationClientFacade} from './src/main/translation/client-facade'; export {extractGoogleClientKey} from './src/main/translation/free-service-adapter';",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  require,
  module,
  module.exports,
);
const cases = [];
const publicProtocolKeyVerified = /^[A-Za-z0-9_-]{39}$/.test(
  module.exports.extractGoogleClientKey(source),
);
for (const service of ['google', 'bing']) {
  let hostCalls = 0;
  const emitted = [];
  const facade = module.exports.createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 1,
      values: {
        service,
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
      },
    },
    manifest: { version: '1.34.4' },
    documentUrl: 'https://fixture.test/',
    host: {
      translate: async (input) => {
        hostCalls++;
        return {
          ok: true,
          translations: input.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
        };
      },
      cancel: async () => true,
    },
    getControlledConfig: async (_url, config) => config,
  });
  const send = async (method, data) => {
    const reply = await facade.browser.runtime.sendMessage({
      from: 'content:main',
      to: 'background:main',
      payload: { method, data },
    });
    return reply.data;
  };
  const user = await send('getUserConfig');
  const sandbox = {
    Map,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    OBe: 'https://edge.microsoft.com/translate/translatetext',
    yK() {},
    Hy: () => false,
    ye: Error,
    Qe: () => false,
    BE: 'api.fixture.invalid',
    k0: async () => {},
    cL: async () => {},
    gC: () => undefined,
    Ee: async (_target, payload) => {
      emitted.push({
        retry: payload.data.retry,
        timeout: payload.data.timeout,
        url: payload.data.url,
        keys: Object.keys(payload.data).sort(),
      });
      return send(payload.method, payload.data);
    },
    config: user.translationServices[service],
    translationService: service,
  };
  const initialization = `const lre=${pieces.lre};const HP=new Map(${pieces.UBe});const Bt=${pieces.Bt};const np=${pieces.np};const xc=${pieces.xc};${pieces.it};${pieces.aBe};${pieces.sBe}`;
  let error = null,
    result = null;
  try {
    result = await vm.runInNewContext(
      initialization +
        `;new ${service === 'google' ? 'np' : 'xc'}(config,{}, {translationService},true).translateList({text:['Hello'],from:'en',to:'zh-CN',options:{}})`,
      sandbox,
    );
  } catch (caught) {
    error = typeof caught?.message === 'string' ? caught.message : '原函数拒绝';
  }
  facade.dispose();
  cases.push({
    service,
    emitted,
    hostCalls,
    result,
    error,
    pass: hostCalls === 1 && result?.text?.[0] === '译文',
  });
}
const report = {
  recordedAt: new Date().toISOString(),
  node: process.version,
  sourceSha256: sha(source),
  publicProtocolKeyVerified,
  candidateFacadeSha256: sha(fs.readFileSync('src/main/translation/client-facade.ts')),
  originalFunctionHashes: Object.fromEntries(
    Object.entries(pieces).map(([name, code]) => [name, sha(code)]),
  ),
  cases,
  pass: publicProtocolKeyVerified && cases.every((x) => x.pass),
  externalRequests: 0,
  scope:
    '固定原Bt/Google/Bing类、it协议桥及aBe/sBe凭据策略；配置取实际facade；fetch走有界typedbatch替身，无Electron/真实网络。',
};
fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + '\n');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (!report.pass) throw Error('原免费服务协议未通过');

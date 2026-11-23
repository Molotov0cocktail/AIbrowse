import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { build } from 'esbuild';

const source = fs.readFileSync(process.argv[2] + '/content_main.js', 'utf8');
const sourceSha256 = createHash('sha256').update(source).digest('hex');
if (sourceSha256 !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('原客户端身份不符');
const ast = ts.createSourceFile('client.js', source, ts.ScriptTarget.Latest, true);
const names = ['aK', 'fLe', 'hLe', 'Fr', 'NG', 'cy', 'zu', 'i8e', 'o8e', 'Q7', 'mx'];
const functions = ast.statements.filter(
  (node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text),
);
if (functions.length !== names.length) throw Error('原配置合并函数缺失');
const originalBall = ast.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'Zlt',
);
let callback;
const visit = (node) => {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === '$')
    callback = node.initializer.arguments[0].getText(ast);
  ts.forEachChild(node, visit);
};
visit(originalBall);
if (!callback) throw Error('原浮球点击函数缺失');
const output = await build({
  entryPoints: ['src/main/translation/client-facade.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const api = await import(
  'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64')
);
const defaultsBytes = fs.readFileSync(process.argv[2] + '/default_config.content.json');
if (
  createHash('sha256').update(defaultsBytes).digest('hex') !==
  '2e0cdb10b06198b28f76815647ca71434ce0499524f30414cc166d5b8cb93320'
)
  throw Error('原默认配置身份不符');
const defaults = JSON.parse(defaultsBytes.toString());
const cases = [];
for (const enable of [true, false]) {
  let projected;
  const client = api.createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 1,
      values: {
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        service: 'google',
        pcFloatBall: { enable },
      },
    },
    manifest: { version: '1.34.4' },
    documentUrl: 'https://fixture.invalid/',
    host: {
      translate: async () => {
        throw Error('不应外发');
      },
      cancel: async () => false,
    },
    getControlledConfig: async (_url, settings) => {
      projected = settings;
      return settings;
    },
  });
  await client.browser.runtime.sendMessage({
    from: 'content:main',
    to: 'background:main',
    payload: { method: 'getConfig', data: {} },
  });
  let toggles = 0;
  const context = vm.createContext({
    pLe: ['pcFloatBall', 'monkeyH5FloatBall'],
    I: { warn() {} },
    z3e() {},
    j() {},
    U() {},
    f() {},
    Y() {},
    q() {},
    u: { rule: {} },
    Ee: (_target, message) => {
      if (message.method === 'toggleTranslatePage') toggles++;
    },
    Pt: () => 'Original',
  });
  const merged = await vm.runInContext(
    functions.map((node) => node.getText(ast)).join(';') +
      `;aK(${JSON.stringify({ pcFloatBall: defaults.pcFloatBall })},${JSON.stringify(projected)})`,
    context,
  );
  context.w = merged.pcFloatBall;
  vm.runInContext(`(${callback})()`, context);
  cases.push({
    enable,
    mergedEnabled: merged.pcFloatBall.enable,
    clickType: merged.pcFloatBall.clickType ?? null,
    retainedKeys: Object.keys(merged.pcFloatBall).length,
    originalToggles: toggles,
  });
  client.dispose();
}
const pass = cases.every(
  (item) =>
    item.enable === item.mergedEnabled &&
    item.clickType === 'translate' &&
    item.retainedKeys === Object.keys(defaults.pcFloatBall).length &&
    item.originalToggles === 1,
);
console.log(
  JSON.stringify(
    {
      sourceSha256,
      defaultConfigSha256: createHash('sha256').update(defaultsBytes).digest('hex'),
      cases,
      pass,
      boundary: '原aK/fLe/hLe/Fr合并及Zlt实际点击回调重放；非native鼠标证据',
    },
    null,
    2,
  ),
);
process.exitCode = pass ? 0 : 1;

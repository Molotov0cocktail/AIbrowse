import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { build } from 'esbuild';

const directory = process.argv[2];
const source = fs.readFileSync(directory + '/content_main.js', 'utf8');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
if (sha256(source) !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('原客户端身份不符');
const bytes = fs.readFileSync(directory + '/locales.json');
if (sha256(bytes) !== '0e379b6133d3679222b6f5d6104b7cf560a3a77da320fb018404cc4424d4a430')
  throw Error('原语言资产身份不符');
const ast = ts.createSourceFile('client.js', source, ts.ScriptTarget.Latest, true);
const names = ['gNe', 'mNe', 'A$', 'M$', 'w$', 'AL'];
const pieces = ast.statements.filter(
  (node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text),
);
if (pieces.length !== names.length) throw Error('原语言函数接点不完整');
let code = pieces.map((node) => node.getText(ast)).join(';');
let selected = {};
if (!process.argv.includes('--original')) {
  const output = await build({
    entryPoints: ['src/main/translation/client-locales.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  const api = await import(
    'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64')
  );
  selected = api.selectClientLocales(bytes, 'zh-CN');
  code = code.replace(api.CLIENT_LOCALE_PATCH.before, api.CLIENT_LOCALE_PATCH.after);
}
let deniedUrls = 0;
const context = {
  fetch: async () => {
    throw Error('不允许网络');
  },
  __aibrowseSharedState: { locales: selected },
  tt: {
    runtime: {
      getURL() {
        deniedUrls++;
        throw Error('未授权资源');
      },
    },
  },
  cNe: 'locales.json',
};
const actual = await vm.runInNewContext(code + ';gNe("zh-CN")', context);
const expected = vm.runInNewContext(
  pieces
    .filter((node) => node.name.text !== 'gNe')
    .map((node) => node.getText(ast))
    .join(';') + ';mNe(all,"zh-CN")',
  { all: JSON.parse(bytes.toString('utf8')) },
);
const pass = JSON.stringify(actual) === JSON.stringify(expected);
console.log(
  JSON.stringify(
    {
      sourceSha256: sha256(source),
      localeSha256: sha256(bytes),
      expectedKeys: Object.keys(expected).length,
      actualKeys: Object.keys(actual).length,
      deniedUrls,
      pass,
    },
    null,
    2,
  ),
);
process.exitCode = pass ? 0 : 1;

import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import ts from 'typescript';
import { build } from 'esbuild';

const source = fs.readFileSync(process.argv[2], 'utf8');
const sha256 = createHash('sha256').update(source).digest('hex');
if (sha256 !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('固定原模块身份不符');
const ast = ts.createSourceFile('client.js', source, ts.ScriptTarget.Latest, true);
const cleanup = ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'Uc');
const send = ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'o$');
const calls = [];
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'o$')
    calls.push(node.getText(ast));
  ts.forEachChild(node, visit);
}
if (!cleanup || !send) throw Error('原清理接点缺失');
visit(cleanup);
if (calls.length !== 1) throw Error('原清理消息不唯一');
const compiled = await build({
  entryPoints: ['src/main/translation/client-facade.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { createTranslationClientFacade } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
);
let finish;
const canceled = [];
const facade = createTranslationClientFacade({
  settings: {
    version: 2,
    revision: 1,
    values: {
      service: 'aibrowse-model',
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'zh-CN',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'none',
      pcFloatBall: { enable: true },
    },
  },
  documentUrl: 'https://example.invalid/fixed',
  manifest: { version: '1.34.4' },
  getControlledConfig: async (_url, config) => config,
  host: {
    translate: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    cancel: async (input) => {
      canceled.push(input.requestId);
      return true;
    },
  },
});
const call = (payload) =>
  facade.browser.runtime.sendMessage({ from: 'content:main', to: 'background:main', payload });
const late = call({
  method: 'fetch',
  data: {
    url: 'https://aibrowse-translation.invalid/text',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text_list: ['Controlled paragraph'],
      source_lang: 'en',
      target_lang: 'zh-CN',
    }),
  },
}).then(
  () => false,
  () => true,
);
const context = { Ee: (_target, payload) => call(payload) };
let accepted = false;
try {
  await vm.runInNewContext(send.getText(ast) + ';' + calls[0], context);
  accepted = true;
} catch {
  /* Preserve the original protocol rejection. */
}
finish({ ok: true, translations: [{ id: 'p0', text: '受控译文' }] });
const lateRejected = await late;
facade.dispose();
const result = {
  originalSha256: sha256,
  sourceSha256: createHash('sha256')
    .update(fs.readFileSync('src/main/translation/client-facade.ts'))
    .digest('hex'),
  originalUcCall: calls[0],
  accepted,
  canceledBeforeRetirement: canceled.length,
  lateRejected,
  pass: accepted && canceled.length === 1 && lateRejected,
};
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.pass ? 0 : 1;

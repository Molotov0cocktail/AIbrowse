import fs from 'node:fs';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import vm from 'node:vm';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

const file = process.argv[2];
if (!file) throw Error('需要固定原客户端文件路径');
const source = fs.readFileSync(file, 'utf8');
const sha256 = createHash('sha256').update(source).digest('hex');
if (sha256 !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('原客户端身份不符');
const ast = ts.createSourceFile('client.js', source, ts.ScriptTarget.Latest, true);
const original = ast.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === '_$e',
);
if (!original) throw Error('原键盘监听接点缺失');
let code = original.getText(ast);
let policy;
let patches = [];
if (!process.argv.includes('--original')) {
  const compiled = await build({
    entryPoints: ['src/main/translation/client-interaction-patch.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  const module = await import(
    'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
  );
  for (const patch of module.CLIENT_INTERACTION_PATCHES) {
    if (code.includes(patch.before)) code = code.replace(patch.before, patch.after);
  }
  policy = module.createClientTrustedInput;
  patches = module.CLIENT_INTERACTION_PATCHES;
}
let calls = 0;
let active = true;
const document = new globalThis.EventTarget();
const context = {
  document,
  _he: () => ({}),
  R$e: () => ({ type: 'command', command: 'toggleTranslatePage' }),
  O$e: () => true,
  B$e: async () => {
    calls++;
  },
  __aibrowseTrustedInput: policy?.({ isActive: () => active }),
};
const listener = vm.runInNewContext(code + ';_$e({})', context);
document.dispatchEvent(new globalThis.Event('keydown', { cancelable: true }));
const syntheticCalls = calls;
active = false;
document.dispatchEvent(new globalThis.Event('keydown', { cancelable: true }));
listener.dispose();
const ball = ast.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'Tve',
);
let release;
function findRelease(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'U') release = node.initializer;
  ts.forEachChild(node, findRelease);
}
if (!ball) throw Error('原浮球监听接点缺失');
findRelease(ball);
if (!release || !ts.isArrowFunction(release)) throw Error('原浮球结束监听接点缺失');
let ballCode = 'U=' + release.getText(ast);
for (const patch of patches)
  if (ballCode.includes(patch.before)) ballCode = ballCode.replace(patch.before, patch.after);
let ballCalls = 0;
active = true;
const ballContext = {
  __aibrowseTrustedInput: policy?.({ isActive: () => active }),
  A: { current: 0 },
  F() {},
  u: { current: null },
  b() {},
  y: { current: false },
  f: { current: 0 },
  C: { current: true },
  R: { current: false },
  N: { current: false },
  e() {
    ballCalls++;
  },
  clearTimeout() {},
};
const releaseBall = vm.runInNewContext('let U;' + ballCode + ';U', ballContext);
await releaseBall(new globalThis.Event('mouseup'));
const syntheticBallCalls = ballCalls;
active = false;
await releaseBall(new globalThis.Event('mouseup'));
const result = {
  sourceSha256: sha256,
  original: process.argv.includes('--original'),
  syntheticCalls,
  retiredCalls: calls - syntheticCalls,
  syntheticBallCalls,
  retiredBallCalls: ballCalls - syntheticBallCalls,
  nativeTrustedPositive: 'NOT RUN',
  pass: calls === 0 && ballCalls === 0,
};
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.pass ? 0 : 1;

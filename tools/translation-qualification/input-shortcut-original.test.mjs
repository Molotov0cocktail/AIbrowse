import fs from 'node:fs';
import process from 'node:process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { build } from 'esbuild';
const file = process.env.AIBROWSE_INPUT_GUARD_SOURCE;
if (!file) throw Error('必须提供固定原content资产路径');
const source = fs.readFileSync(file, 'utf8');
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
);
const ast = ts.createSourceFile('original.js', source, 99, true, 1);
const names = ['_he', 'N$e', 'Nhe', 'X7', '$7', 'KG', 'YG', 'J7', 'hx', 'my', 'p8e', 'bx', 'QG'];
const functions = new Map(),
  initializers = new Map();
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
    assert(!functions.has(node.name.text));
    functions.set(node.name.text, node.getText(ast));
  }
  if (ts.isVariableDeclaration(node) && ['xm', 'g8e', 'm8e', 'f8e'].includes(node.name?.text)) {
    // The bundle declares symbols before assigning their initializer inside an init closure.
    if (node.initializer) initializers.set(node.name.text, node.initializer.getText(ast));
  }
  if (
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    ['xm', 'g8e', 'm8e', 'f8e'].includes(node.left.text) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    initializers.set(node.left.text, node.right.getText(ast));
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(functions.size, names.length);
assert.equal(initializers.size, 4);
const bundled = await build({
  entryPoints: ['src/main/translation/client-interaction-patch.ts'],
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
const patch = module.exports.CLIENT_INTERACTION_PATCHES.find((item) =>
  item.before.includes('!KG('),
);
assert(patch);
function mapping(patched, shortcut = 'Alt+I') {
  let code = [...functions.values()].join('\n');
  assert.equal(code.split(patch.before).length, 2);
  if (patched) code = code.replace(patch.before, patch.after);
  const context = vm.createContext({});
  // Platform ports select the real Chrome extension branch; key normalization is outside this mapping admission test.
  vm.runInContext(
    `const TV=()=>"chrome",Qe=()=>false,ln=()=>false,Hu=x=>x;${[...initializers].map(([name, value]) => `const ${name}=${value};`).join('')}${code}`,
    context,
  );
  return JSON.parse(
    vm.runInContext(
      `JSON.stringify(_he({config:{rawUserConfig:{},shortcuts:{translateInputBox:${JSON.stringify(shortcut)},toggleTranslatePage:"Alt+A",toggleSidePanel:"Alt+S",unknown:"Alt+U"},translationServices:{}}}))`,
      context,
    ),
  );
}
test('固定原Chrome默认输入快捷键交后台，未注册到content', () => {
  assert.equal(mapping(false)['Alt+I'], undefined);
});
test('受控宿主将原默认输入快捷键交给精确主文档', () => {
  assert.deepEqual(mapping(true)['Alt+I'], { type: 'command', command: 'translateInputBox' });
  assert.deepEqual(mapping(true)['Alt+A'], { type: 'command', command: 'toggleTranslatePage' });
});
test('不扩大其他后台命令、未知命令或空快捷键', () => {
  assert.equal(mapping(true)['Alt+S'], undefined);
  assert.equal(mapping(true)['Alt+U'], undefined);
  assert.equal(mapping(true, '')['Alt+I'], undefined);
});

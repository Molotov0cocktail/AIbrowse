import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import process from 'node:process';
import console from 'node:console';
const original = fs.readFileSync(process.argv[2], 'utf8');
assert.equal(
  createHash('sha256').update(original).digest('hex'),
  'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058',
);
const module = { exports: {} };
const code = ts.transpileModule(fs.readFileSync('src/main/translation/ui-byok-patch.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
vm.runInNewContext(code, { module, exports: module.exports, require: () => ({ createHash }) });
const source = process.argv.includes('--original')
  ? original
  : module.exports.patchByokUi(original, original);
const ast = ts.createSourceFile('options.js', source, ts.ScriptTarget.Latest, true);
let component, branch;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === '__aibrowseByok')
    component = node.getText(ast);
  if (ts.isBinaryExpression(node) && node.getText(ast) === 'p==="custom1"&&c(__aibrowseByok,{})')
    branch = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(component, '原服务尚无宿主凭据入口');
assert.ok(branch, '原Pae必须只在custom1分支渲染');
for (const service of ['custom1', 'google-free', 'bing-free', 'custom2']) {
  const callbacks = [];
  const realm = vm.createContext({
    p: service,
    U: () => [null, () => {}],
    $: (fn) => callbacks.push(fn),
    c: (tag, props) => (typeof tag === 'function' ? tag(props) : { tag, ...props }),
  });
  vm.runInContext(component, realm);
  const rendered = vm.runInContext(branch, realm);
  assert.equal(!!rendered, service === 'custom1');
  if (rendered) {
    assert.equal(rendered.children[1].id, 'aibrowse-byok-configure');
    assert.equal(rendered.children[1].tag, 'button');
    assert.equal(rendered.children[1].onClick, undefined);
    assert.equal(JSON.stringify(rendered).includes('password'), false);
  }
}
console.log(
  JSON.stringify({
    status: 'PASS',
    originalSha256: createHash('sha256').update(original).digest('hex'),
    services: 4,
    keyEditor: false,
    pageOpenCallback: false,
  }),
);

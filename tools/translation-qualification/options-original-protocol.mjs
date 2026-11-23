import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import ts from 'typescript';

const source = fs.readFileSync(process.argv[2] + '/content_main.js', 'utf8');
const sourceSha256 = createHash('sha256').update(source).digest('hex');
if (sourceSha256 !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('原客户端身份不符');
const ast = ts.createSourceFile('client.js', source, ts.ScriptTarget.Latest, true);
const functionText = (name) => {
  const found = ast.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  if (!found) throw Error('原函数缺失');
  return found.getText(ast);
};
let code = ['Jlt', 'sc', 'klt', 'Ilt', 'Elt'].map(functionText).join(';');
if (!process.argv.includes('--original')) {
  const patches = ts.createSourceFile(
    'patch.ts',
    fs.readFileSync('src/main/translation/client-script.ts', 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(patches) === 'patch' &&
      node.arguments.length === 3 &&
      node.arguments.every(ts.isStringLiteral)
    ) {
      const [, before, after] = node.arguments.map((arg) => arg.text);
      if (code.includes(before)) code = code.replace(before, after);
    }
    ts.forEachChild(node, visit);
  };
  visit(patches);
}
let deniedUrls = 0,
  opened = 0,
  prevented = 0;
const trustedEvent = Object.freeze({ preventDefault: () => prevented++, stopPropagation() {} });
const context = {
  xe: () => ({ t: (key) => key }),
  rs: () => [{}, () => {}],
  Nb: () => ({}),
  ke: (fn) => fn(),
  Jve: () => ({}),
  we: (fn) => fn,
  sl() {},
  d: (tag, props) => ({ tag: typeof tag === 'function' ? tag.name : tag, ...props }),
  Ge: 'fragment',
  Hg: 'imt-fb',
  Wn: 'imt-fb',
  Rr: 'icon',
  _ve: 'modal',
  t8: () => ({}),
  Qe: () => false,
  ln: () => false,
  W: { OPTIONS_URL: 'https://forbidden.invalid/options' },
  tt: {
    runtime: {
      getURL() {
        deniedUrls++;
        throw Error('资源未授权');
      },
    },
  },
  __aibrowseTrustedInput: (event) => event === trustedEvent,
  __aibrowseOpenOptions: (event) => {
    if (event === trustedEvent) opened++;
  },
  Ot: () => opened++,
};
const realm = vm.createContext(context);
vm.runInContext(code, realm);
let settingUrl = null;
try {
  const rendered = vm.runInContext('Jlt({ctx:{config:{}},active:false})', realm);
  settingUrl = rendered.children.find((node) => node.tag === 'modal')?.settingUrl ?? null;
} catch {
  /* The denied original settings resource prevents the whole component from rendering. */
}
const patchedAst = ts.createSourceFile('patched.js', code, ts.ScriptTarget.Latest, true);
let linkCallback;
const findCallback = (node) => {
  if (ts.isPropertyAssignment(node) && node.name.getText(patchedAst) === 'onLinkClick')
    linkCallback = node.initializer.getText(patchedAst);
  ts.forEachChild(node, findCallback);
};
findCallback(patchedAst);
if (!linkCallback) throw Error('原设置链接回调缺失');
const onLinkClick = vm.runInContext('(' + linkCallback + ')', realm);
const tree = realm.klt({
  title: 'Original title',
  description: '<a href="#aibrowse-translation-options#floating">设置页</a>',
  onLinkClick,
});
const anchor = tree.children[1].children[1].children[0];
anchor.onClick({ preventDefault: () => prevented++, stopPropagation() {} });
const syntheticOpened = opened;
anchor.onClick(trustedEvent);
const nativeShapeOpened = opened - syntheticOpened;
const pass =
  settingUrl === '#aibrowse-translation-options#floating' &&
  deniedUrls === 0 &&
  syntheticOpened === 0 &&
  nativeShapeOpened === 1 &&
  prevented === 2;
console.log(
  JSON.stringify(
    {
      sourceSha256,
      settingUrl,
      deniedUrls,
      syntheticOpened,
      nativeShapeOpened,
      prevented,
      pass,
      boundary:
        '原Jlt/klt/Elt实际回调离线重放；可信标记仅为函数反例，真实isTrusted另由native门验证',
    },
    null,
    2,
  ),
);
process.exitCode = pass ? 0 : 1;

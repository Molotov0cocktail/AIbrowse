// Qualify pinned original glossary selection and custom transport with synthetic data only.
import fs from 'node:fs';
import crypto from 'node:crypto';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import { URL } from 'node:url';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

const source = fs.readFileSync(process.argv[2], 'utf8');
const sha256 = crypto.createHash('sha256').update(source).digest('hex');
assert.equal(sha256, '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e');
const ast = ts.createSourceFile('original.js', source, 99, true, 1);
const names = [
  'zze',
  'jze',
  'Hse',
  'bR',
  'Ih',
  'Ib',
  'Db',
  'HNe',
  'B0',
  'kb',
  'tee',
  'RC',
  'gt',
  'dy',
  'FG',
  'a8e',
  's8e',
  'lx',
  'pi',
];
const pieces = {};
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text))
    pieces[node.name.text] = node.getText(ast);
  if (
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    ['up', 'c3'].includes(node.left.text) &&
    ts.isClassExpression(node.right)
  )
    pieces[node.left.text] = node.right.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(Object.keys(pieces).length, names.length + 2);
const cases = [];
const libraries = [
  {
    id: 'custom-a',
    name: 'Engineering',
    author: 'self',
    active: true,
    matches: ['fixture.test'],
    useTermNameAsDomain: true,
    glossaries: [
      { k: 'C++', v: 'C加加', tl: 'zh-CN' },
      { k: 'cat', v: '猫', tl: 'zh-CN' },
      { k: 'bad', v: 'other-language', tl: 'fr' },
    ],
  },
  { id: 'custom-inactive', active: false, glossaries: [{ k: 'secret', v: 'inactive' }] },
  {
    id: 'custom-other',
    active: true,
    matches: ['other.test'],
    glossaries: [{ k: 'secret', v: 'other-site' }],
  },
];
let readIds = [];
const sandbox = vm.createContext({
  URL,
  location: { href: 'https://fixture.test/a' },
  Hl: async () => libraries,
  lc: async (id) => {
    readIds.push(id);
    return libraries.find((item) => item.id === id);
  },
  I: { debug() {} },
});
vm.runInContext(
  `const BG=['*://*/*','*','*://*'],UG='immersive-translate-wildcard-placeholder.com';let Pse={},Dse={},Lse={},w3,M5;const bs=['zh-CN','zh-TW','ja','ko'];${names.map((n) => pieces[n]).join('\n')}`,
  sandbox,
);
const selected = await vm.runInContext('zze("en","zh-CN",[],false)', sandbox);
assert.deepEqual(readIds, ['custom-a']);
assert.deepEqual(
  Array.from(selected, (item) => [item.k, item.domain]),
  [
    ['C++', 'Engineering'],
    ['cat', 'Engineering'],
  ],
);
cases.push({ name: '原active网站目标语种与domain选择', pass: true });
sandbox.selected = selected;
const hits = vm.runInContext('kb("C++ and cats",selected,Ih(selected,"en"),true)', sandbox);
assert.deepEqual(
  Array.from(hits, (item) => item.k),
  ['C++', 'cat'],
);
assert.equal(vm.runInContext('lx({withTerms:true})', sandbox), true);
assert.equal(vm.runInContext('lx({})', sandbox), undefined);
cases.push({ name: '原AI匹配保留字面符号与英语复数，不依赖Pro', pass: true });
assert.equal(
  vm.runInContext('gt("https://fixture.test/aaaaab",["https://fixture.test/(a+)+*"])', sandbox),
  true,
);
cases.push({
  name: '原网站通配路径把括号加号解释为正则，主进程不可直接信任',
  reproduced: true,
  pass: false,
  expectedFailure: true,
});
let oldRejected = false;
try {
  vm.runInContext(
    'tee({glossaries:[{k:"C++",v:"C加加"}],text:"C++",from:"en",delimiters:["{{","}}"],variables:{},counter:0})',
    sandbox,
  );
} catch {
  oldRejected = true;
}
assert.equal(oldRejected, true);
cases.push({
  name: '原MT未转义C++正则失败原件',
  reproduced: true,
  pass: false,
  expectedFailure: true,
});
const mockBase = `class Bt{constructor(t){this.serviceConfig=t;this.requestTimeout=30000;this.retry=0;this.headerConfigs={}}handleBodyHeaders(h){return h}async request(a){emitted.push(JSON.parse(a.body));return{translations:[{text:'译文'}]}}}`;
const transport = vm.createContext({ emitted: [], om: ['{{', '}}'], ye: Error });
vm.runInContext(
  `${mockBase};const up=${pieces.up};const c3=${pieces.c3};globalThis.instance=new c3({url:'https://aibrowse-translation.invalid/text',langs:'en,zh-CN',withTerms:true},{},{},false)`,
  transport,
);
transport.input = { text: ['C++ and cats'], from: 'en', to: 'zh-CN', glossaries: hits };
await vm.runInContext('instance.translateList(input)', transport);
assert.deepEqual(Object.keys(transport.emitted[0]).sort(), [
  'source_lang',
  'target_lang',
  'text_list',
]);
cases.push({
  name: '原custom1即使withTerms仍不发送词条',
  reproduced: true,
  pass: false,
  expectedFailure: true,
});
// This is a feasibility prototype, not a production patch. Alter only the request handoff.
const before =
  'let o=await this.checkLang(r,n.join(" "));if(!o)return{text:n,from:r,to:i};r=o;let a=this.handleRequest(n,r,i),s=await super.request(a);';
const after = before.replace(
  's=await super.request(a)',
  's=await super.request(this instanceof c3&&a.url==="https://aibrowse-translation.invalid/text"?{...a,body:JSON.stringify({...JSON.parse(a.body),termRefs:(t.glossaries||[]).map(g=>({glossaryId:g.articleTerminologyIdentity.glossaryId,entryIndex:g.articleTerminologyIdentity.entryIndex}))})}:a)',
);
assert.equal(source.split(before).length, 2);
const patched = vm.createContext({
  emitted: [],
  om: ['{{', '}}'],
  ye: Error,
  input: transport.input,
});
vm.runInContext(
  `${mockBase};const up=${pieces.up.replace(before, after)};const c3=${pieces.c3};globalThis.instance=new c3({url:'https://aibrowse-translation.invalid/text',langs:'en,zh-CN',withTerms:true},{},{},false)`,
  patched,
);
await vm.runInContext('instance.translateList(input)', patched);
assert.deepEqual(JSON.parse(JSON.stringify(patched.emitted[0].termRefs)), [
  { glossaryId: 'custom-a', entryIndex: 0 },
  { glossaryId: 'custom-a', entryIndex: 1 },
]);
assert.equal(Object.hasOwn(patched.emitted[0], 'glossaries'), false);
cases.push({ name: '候选窄接点只发送原命中身份，值和domain留主进程重建', pass: true });
await vm.runInContext(
  `Promise.all([instance.translateList({...input,glossaries:[input.glossaries[0]]}),instance.translateList({...input,glossaries:[input.glossaries[1]]})])`,
  patched,
);
assert.deepEqual(
  JSON.parse(JSON.stringify(patched.emitted.slice(1).map((item) => item.termRefs))),
  [[{ glossaryId: 'custom-a', entryIndex: 0 }], [{ glossaryId: 'custom-a', entryIndex: 1 }]],
);
await vm.runInContext(
  `new c3({url:'https://other.invalid/text',langs:'en,zh-CN'},{},{},false).translateList(input)`,
  patched,
);
assert.equal(Object.hasOwn(patched.emitted[3], 'termRefs'), false);
cases.push({ name: '候选并发不串批，非固定内部地址保持原协议', pass: true });
const bundled = await build({
  entryPoints: ['src/main/translation/glossary-context.ts'],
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
let compared = 0;
for (const url of [
  'https://fixture.test/',
  'https://fixture.test/a',
  'http://fixture.test/a?x=1',
  'https://sub.fixture.test/x/y',
  'https://fixture.test:8443/a',
  'https://other.test/x',
]) {
  for (const pattern of [
    '*',
    '*://*/*',
    'fixture.test',
    '*.fixture.test',
    'https://fixture.test',
    'https://fixture.test/',
    'https://fixture.test/a',
    '*://fixture.test/x/*',
    'https://fixture.test:8443',
    'fixture.test/*',
  ]) {
    sandbox.url = url;
    sandbox.pattern = pattern;
    assert.equal(
      module.exports.matchesGlossaryUrl(url, [pattern]),
      vm.runInContext('gt(url,[pattern])', sandbox),
      `${url} ${pattern}`,
    );
    compared++;
  }
}
assert.equal(
  module.exports.matchesGlossaryUrl('https://fixture.test/aaaaab', ['https://fixture.test/(a+)+*']),
  false,
);
cases.push({ name: '生产主进程安全匹配与原URL正常语义对照', compared, pass: true });
console.log(
  JSON.stringify(
    {
      sha256,
      scope: '离线原函数与候选窄接点可行性，非产品绿态、非native或真实Provider验收',
      cases,
      qualificationPass: true,
    },
    null,
    2,
  ),
);

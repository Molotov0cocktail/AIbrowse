// Exercise fixed original initialization and teardown with deterministic platform stubs.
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
const lifeSource = fs.readFileSync('src/main/translation/client-lifecycle.ts', 'utf8');
const bundle = await build({
  entryPoints: ['src/main/translation/client-lifecycle-patch.ts'],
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
const lifeModule = {};
new Function(
  'exports',
  ts.transpileModule(lifeSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText,
)(lifeModule);
const names = new Set(['R9e', '_9e', 'AH', 'Bj', 'cwe']);
const fragments = [];
const ast = ts.createSourceFile(
  'client.js',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.has(node.name?.text)) {
    fragments.push({
      name: node.name.text,
      offset: node.getStart(ast),
      end: node.end,
      original: node.getText(ast),
    });
  }
  ts.forEachChild(node, visit);
}
visit(ast);
if (fragments.length !== names.size) throw Error('固定原函数不完整');
const script = fragments
  .map((x) => module.exports.patchClientLifecycle(source, x.original))
  .join('\n');
const retained = new Set();
const document = {
  createElement() {
    return {
      parentNode: null,
      setAttribute() {},
      attachShadow: () => ({}),
      remove() {
        this.parentNode?.removeChild(this);
      },
    };
  },
  getElementById: (id) => [...retained].find((node) => node.id === id) || null,
  documentElement: {
    appendChild(node) {
      retained.add(node);
      node.parentNode = this;
    },
    removeChild(node) {
      retained.delete(node);
      node.parentNode = null;
    },
  },
};
const context = {
  config: { debug: false },
  rule: { pageType: 'normal', imageRule: {} },
  isBlockByUrl: true,
};
const rounds = [];
for (let round = 0; round < 3; round++) {
  const life = lifeModule.createClientLifecycle();
  const siteSentinel = document.createElement();
  siteSentinel.id = 'imt-popup';
  document.documentElement.appendChild(siteSentinel);
  let renders = 0;
  const sandbox = {
    __aibrowseLife: life,
    V: 'imt',
    Opt: false,
    context,
    document,
    location: { href: 'https://fixture.test/' },
    Gr: () => ({ supportedMangaSites: new Array(10) }),
    bt: async () => context.config,
    ir: async () => ({}),
    Lr: async () => context,
    BL: async () => ({ enable: false }),
    Tee: () => false,
    Ii: async () => ({}),
    Xe: () => false,
    y1() {},
    h9e: async () => {},
    Qbe: async () => {},
    I: { debug() {}, error() {}, setLevel() {} },
    rut: () => {
      renders++;
    },
  };
  vm.runInNewContext(script + ';R9e(context)', sandbox);
  for (let i = 0; i < 80; i++) await Promise.resolve();
  const afterBoot = [...retained].filter((node) => node !== siteSentinel).length;
  vm.runInNewContext('cwe()', sandbox);
  life.dispose();
  const siteSentinelPreserved = retained.has(siteSentinel);
  siteSentinel.remove();
  rounds.push({ round, renders, afterBoot, afterDispose: retained.size, siteSentinelPreserved });
}
const report = {
  recordedAt: new Date().toISOString(),
  node: process.version,
  sourceSha256: sha(source),
  candidateLifecycleSha256: sha(lifeSource),
  candidatePatchSha256: sha(fs.readFileSync('src/main/translation/client-lifecycle-patch.ts')),
  candidatePlanSha256: sha(fs.readFileSync('src/main/translation/client-lifecycle-plan.ts')),
  functions: fragments.map(({ name, offset, end, original }) => ({
    name,
    offset,
    end,
    sha256: sha(original),
  })),
  rounds,
  retainedIds: [...retained].map((node) => node.id),
  oracle: '原正常非漫画初始化所创建的 browser-popup 在实例退役后释放，同文档新实例不累积旧根节点',
  scope: '固定原 R9e→_9e→AH→Bj 与 cwe 函数；配置、平台与下游渲染为确定性替身，实际整包组合另验',
  pass: rounds.every(
    (x) => x.renders === 1 && x.afterBoot === 1 && x.afterDispose === 0 && x.siteSentinelPreserved,
  ),
};
fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + '\n');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (!report.pass) throw Error('原popup根节点生命周期未通过');

// Replay the fixed original iframe function; inputs and evidence stay outside Git.
import fs from 'node:fs';
import process from 'node:process';
import crypto from 'node:crypto';
import ts from 'typescript';
import vm from 'node:vm';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url),
  sha = (x) => crypto.createHash('sha256').update(x).digest('hex'),
  root = process.argv[3];
const source = fs.readFileSync(process.argv[2], 'utf8');
const lifeSource = fs.readFileSync('src/main/translation/client-lifecycle.ts', 'utf8');
const exports = {};
new Function(
  'exports',
  ts.transpileModule(lifeSource, { compilerOptions: { target: 9, module: 1 } }).outputText,
)(exports);
const create = exports.createClientLifecycle;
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
const patch = module.exports.patchClientLifecycle;
const ast = ts.createSourceFile('client.js', source, 99, true, 1);
let node;
function visit(n) {
  if (ts.isFunctionDeclaration(n) && n.name?.text === 'fq') node = n;
  ts.forEachChild(n, visit);
}
visit(ast);
async function run(retire, patched) {
  const life = create();
  const retained = new Set();
  let resolveWork;
  let entered = false;
  let removed = 0;
  const body = {
    appendChild(n) {
      n.parentNode = body;
      retained.add(n);
    },
    removeChild(n) {
      n.parentNode = null;
      retained.delete(n);
      removed++;
    },
  };
  const iframe = {
    style: { setProperty() {} },
    contentWindow: { document: { readyState: 'complete', body: {} } },
    parentNode: null,
  };
  const context = {
    __aibrowseLife: life,
    document: { body, createElement: () => iframe },
    Cx: async () => {},
    setTimeout: life.resource(globalThis, 'setTimeout'),
    e: () => {
      entered = true;
      return new Promise((r) => (resolveWork = r));
    },
  };
  const actual = patched ? patch(source, node.getText(ast)) : node.getText(ast);
  const pending = vm.runInNewContext(actual + ';fq(e)', context);
  void pending.catch(() => {});
  for (let i = 0; i < 10 && !entered; i++) await Promise.resolve();
  if (!entered) throw Error('function did not reach callback');
  if (retire) life.dispose();
  resolveWork(true);
  for (let i = 0; i < 12; i++) await Promise.resolve();
  return { retire, patched, retainedIframes: retained.size, removed, active: life.isActive() };
}
const cases = [];
for (const patched of [false, true])
  for (const retire of [false, true]) cases.push(await run(retire, patched));
const report = {
  recordedAt: new Date().toISOString(),
  sourceSha256: sha(source),
  function: {
    name: 'fq',
    offset: node.getStart(ast),
    end: node.end,
    sha256: sha(node.getText(ast)),
  },
  candidateHashes: {
    'client-lifecycle.ts': sha(lifeSource),
    'client-lifecycle-patch.ts': sha(
      fs.readFileSync('src/main/translation/client-lifecycle-patch.ts'),
    ),
  },
  cases,
  oracle: '原函数所创建的iframe应在任务结束或退役后释放，且不允许旧业务DOM写入。',
  runtimeReachability:
    '原函数静态存在且由fonts测量及字体偏好测量调用；生产受控配置中的实际可达性未证实。',
};
fs.writeFileSync(root, JSON.stringify(report, null, 2) + '\n');
if (cases.some((x) => x.retainedIframes !== 0)) throw Error('iframe资源回收未通过');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');

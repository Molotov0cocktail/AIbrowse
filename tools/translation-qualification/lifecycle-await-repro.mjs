import fs from 'node:fs';
import process from 'node:process';
import crypto from 'node:crypto';
import ts from 'typescript';
import vm from 'node:vm';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const root = 'log/translation-integration-20261107';
const original = fs.readFileSync(
  process.env.LOCALAPPDATA +
    '/Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
  'utf8',
);
const files = [
  'src/main/translation/client-lifecycle.ts',
  'src/main/translation/client-lifecycle-patch.ts',
  'src/main/translation/client-lifecycle-plan.ts',
  'src/main/translation/client-script.ts',
  'src/main/translation/client-coordinator.ts',
  'src/preload/translation.ts',
  'src/main/translation/content-bridge.ts',
];
const hashes = Object.fromEntries(files.map((file) => [file, sha(fs.readFileSync(file))]));
const lifecycleCode = ts.transpileModule(fs.readFileSync(files[0], 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const sandbox = { exports: {}, Promise, Reflect, Object, Map, Set, WeakMap, Array, Error };
vm.runInNewContext(lifecycleCode, sandbox);
const create = sandbox.exports.createClientLifecycle;
const bundled = await build({
  entryPoints: ['src/main/translation/client-lifecycle-patch.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  require,
  module,
  module.exports,
);
const patch = module.exports.patchClientLifecycle;
const ast = ts.createSourceFile(
  'client.js',
  original,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
let node;
function visit(n) {
  if (ts.isFunctionDeclaration(n) && n.name?.text === 'Bj') node = n;
  ts.forEachChild(n, visit);
}
visit(ast);
if (!node) throw Error('actual function absent');
const fragment = node.getText(ast);
const patched = patch(original, fragment);
async function actualCase(retireBeforeSettlement) {
  const life = create();
  let resolveConfig;
  let requested = false;
  const writes = [];
  const target = {
    setAttribute() {
      writes.push({ kind: 'setAttribute', active: life.isActive() });
    },
    attachShadow() {
      return {};
    },
  };
  const context = {
    __aibrowseLife: life,
    bt: async () => ({}),
    Lr: () => {
      requested = true;
      return new Promise((r) => (resolveConfig = r));
    },
    V: 'imt',
    rut: () => writes.push({ kind: 'renderPopup', active: life.isActive() }),
    document: {
      createElement() {
        writes.push({ kind: 'createElement', active: life.isActive() });
        return target;
      },
      documentElement: {
        appendChild() {
          writes.push({ kind: 'appendChild', active: life.isActive() });
        },
      },
    },
    location: { href: 'https://fixture.test/' },
  };
  const pending = vm.runInNewContext(patched + ';Bj()', context);
  void pending.catch(() => {});
  for (let i = 0; i < 8 && !requested; i++) await Promise.resolve();
  if (!requested) throw Error('second await not reached');
  if (retireBeforeSettlement) life.dispose();
  resolveConfig({});
  if (retireBeforeSettlement === false) globalThis.queueMicrotask(() => life.dispose());
  for (let i = 0; i < 12; i++) await Promise.resolve();
  return { retireBeforeSettlement, writes, staleDomWrites: writes.filter((x) => !x.active).length };
}
const negative = await actualCase(true);
const queued = await actualCase(false);
const active = await actualCase(null);
let databaseNode;
function findDatabase(n) {
  if (ts.isFunctionDeclaration(n) && n.name?.text === 'wOe') databaseNode = n;
  ts.forEachChild(n, findDatabase);
}
findDatabase(ast);
if (!databaseNode) throw Error('catch/finally fixture absent');
async function catchFinallyCase(rejected, retire) {
  const life = create();
  const writes = [];
  const db = {
    objectStoreNames: [],
    close() {
      writes.push({ kind: 'finally-close', active: life.isActive() });
    },
  };
  const request = Object.assign(new globalThis.EventTarget(), {
    result: db,
    error: Error('synthetic'),
    onsuccess: null,
    onerror: null,
  });
  const context = {
    __aibrowseLife: life,
    indexedDB: { open: () => request },
    I: {
      error() {
        writes.push({ kind: 'catch-log', active: life.isActive() });
      },
    },
  };
  const pending = vm.runInNewContext(
    patch(original, databaseNode.getText(ast)) + ";wOe('synthetic')",
    context,
  );
  void pending.catch(() => {});
  const eventType = rejected ? 'error' : 'success';
  request.dispatchEvent(new globalThis.Event(eventType));
  request['on' + eventType]?.();
  if (retire) globalThis.queueMicrotask(() => life.dispose());
  for (let i = 0; i < 12; i++) await Promise.resolve();
  return {
    rejected,
    retire,
    writes,
    staleBusinessWrites: writes.filter((x) => !x.active && x.kind !== 'finally-close').length,
    physicalCloses: writes.filter((x) => x.kind === 'finally-close').length,
  };
}
const catchFinally = [];
for (const rejected of [false, true])
  for (const retire of [false, true]) catchFinally.push(await catchFinallyCase(rejected, retire));
const summary = {
  kind: 'independent-lifecycle-counterexample',
  baseline: '6698616c90022a791535ecc92af710a3fa5b4ea6',
  recordedAt: new Date().toISOString(),
  sourceSha256: sha(original),
  function: {
    name: 'Bj',
    offset: node.getStart(ast),
    end: node.end,
    originalSha256: sha(fragment),
    patchedSha256: sha(patched),
  },
  candidateHashes: hashes,
  negativeControl: negative,
  queuedResolution: queued,
  activeControl: active,
  oracle: '退役后原异步函数不得创建/渲染/挂载新popup节点',
  pass: negative.writes.length === 0 && queued.writes.length === 0 && active.writes.length === 4,
};
summary.kind = 'lifecycle-repair-reproduction';
summary.catchFinally = catchFinally;
summary.pass =
  summary.pass &&
  catchFinally.every(
    (x) =>
      x.staleBusinessWrites === 0 &&
      (x.rejected ? x.physicalCloses === 0 : x.physicalCloses === 1) &&
      (x.retire ? x.writes.every((w) => w.kind === 'finally-close') : x.writes.length === 1),
  );
fs.writeFileSync(
  process.argv[2] || root + '/lifecycle-await-repaired.json',
  JSON.stringify(summary, null, 2) + '\n',
);
process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
if (!summary.pass) throw Error('原异步函数退役验证失败');

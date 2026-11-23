import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import ts from 'typescript';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
const { locatePreact } = createRequire(import.meta.url)('./content-preact-diagnostic.cjs');

const file =
  process.env.AIBROWSE_PANEL_ENTRY_ORIGINAL ??
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
  );
const source = fs.readFileSync(file, 'utf8');
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
);
async function load(entry) {
  const bundle = await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  return import(
    'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
  );
}
const { createClientLifecycle } = await load('src/main/translation/client-lifecycle.ts');
const { patchClientLifecycle } = await load('src/main/translation/client-lifecycle-patch.ts');
const { buildClientScript } = await load('src/main/translation/client-script.ts');
const assets = Object.fromEntries(
  ['content_main.js', 'default_config.content.json', 'manifest.json'].map((name) => [
    name,
    fs.readFileSync(path.join(path.dirname(file), name), 'utf8'),
  ]),
);
const assembled = buildClientScript(assets).script;
test('实际装配原effect链九个只读接点唯一，条件限定Zlt或固定目标effect', () => {
  const points = locatePreact(assembled);
  assert.equal(Object.keys(points).length, 9);
  for (const [kind, point] of Object.entries(points)) {
    assert(point.end > point.start);
    assert(point.condition.includes('Zlt') || kind === 'preact-effect');
    new vm.Script(point.condition);
    new vm.Script(point.expression);
  }
  const render = vm.runInNewContext(points['preact-render-before'].expression, {
    e: { __c: {} },
    cI: null,
    bY: [],
  });
  assert.equal(render.pending, null);
  const flush = vm.runInNewContext(points['preact-flush-component'].expression, {
    e: { __P: null, __H: { __h: [] } },
    bY: [],
  });
  assert.equal(flush.mounted, false);
  assert.equal(flush.pending, 0);
});
const ast = ts.createSourceFile(
  'original.js',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
function unique(predicate) {
  const found = [];
  function walk(node) {
    if (predicate(node)) found.push(node);
    ts.forEachChild(node, walk);
  }
  walk(ast);
  assert.equal(found.length, 1);
  return found[0];
}
const pieces = ['Oy', 'K', 'MDe', 'EDe', 'nS', 'dI', 'gI'].map((name) =>
  unique((node) => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(ast),
);
const initialize = unique(
  (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'vY',
).initializer.arguments[0].getText(ast);

test('离线重放函数与实际buildClientScript装配字节一致', () => {
  for (const fragment of [...pieces, initialize]) {
    const transformed = patchClientLifecycle(source, fragment);
    assert.equal(assembled.split(transformed).length, 2);
  }
});

function scene(candidate, first, doubleWrapped = false) {
  const life = createClientLifecycle();
  const html = new Map(),
    raf = new Map(),
    events = [];
  let nextHtml = 0,
    nextRaf = 0;
  const native = {
    setTimeout(callback, delay = 0) {
      const id = ++nextHtml;
      html.set(id, callback);
      events.push(['timeout', id, delay]);
      return id;
    },
    clearTimeout(id) {
      html.delete(id);
      events.push(['clear', id]);
    },
    requestAnimationFrame(callback) {
      const id = ++nextRaf;
      raf.set(id, callback);
      events.push(['raf', id]);
      return id;
    },
    cancelAnimationFrame(id) {
      raf.delete(id);
      events.push(['cancelRaf', id]);
    },
  };
  const locals = Object.fromEntries(
    Object.keys(native).map((key) => [key, candidate ? life.resource(native, key) : native[key]]),
  );
  if (doubleWrapped)
    for (const key of Object.keys(native)) locals[key] = life.resource({ ...locals }, key);
  const context = vm.createContext({
    ...locals,
    __aibrowseLife: life,
    T() {},
    km() {},
    qt: {},
    effects: [],
    events,
  });
  const transform = (fragment) => (candidate ? patchClientLifecycle(source, fragment) : fragment);
  vm.runInContext(
    'var Ny,bY,tS,gY,mY,pY,fY,hY,Wr,Xf,cI,dY,yY;' +
      pieces.map(transform).join('\n') +
      ';(' +
      transform(initialize) +
      ')();',
    context,
  );
  function render(value) {
    context.input = value;
    vm.runInContext(
      `if(typeof component==='undefined')component={__P:true};Wr=component;Xf=0;K(()=>{effects.push(input);return()=>events.push(['cleanup'])},[input]);qt.diffed({__c:component});`,
      context,
    );
  }
  function tick(queue) {
    const [id, callback] = queue.entries().next().value;
    queue.delete(id);
    callback();
  }
  function flush() {
    if (first === 'raf' && raf.size) tick(raf);
    else if (html.size) tick(html);
    for (let count = 0; html.size && count < 10; count++) tick(html);
    assert.equal(html.size, 0);
    assert.equal(raf.size, 0);
  }
  render(1);
  flush();
  render(2);
  flush();
  const effects = Array.from(context.effects);
  life.dispose();
  life.dispose();
  return { effects, events: JSON.parse(JSON.stringify(events)) };
}
for (const first of ['raf', 'timeout'])
  test(`固定原K→diffed→EDe→MDe ${first}先完成，候选与原版effect一致`, () => {
    const original = scene(false, first),
      candidate = scene(true, first);
    assert.deepEqual(original.effects, [1, 2]);
    assert.deepEqual(candidate.effects, original.effects);
    assert.deepEqual(candidate.events, original.events);
  });
test('双层生命周期wrapper仍执行原after-paint effect（仅反证该候选假设）', () => {
  assert.deepEqual(scene(true, 'raf', true).effects, [1, 2]);
});

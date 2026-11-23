/* global process */
// Independent observer-scope model; does not claim Chromium/native event qualification.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { setImmediate, setTimeout } from 'node:timers';
import { build } from 'esbuild';
import ts from 'typescript';
import fixtureModel from './selection-icon-native-scope-fixture.cjs';

const parse = (source) => ts.createSourceFile('fixture.js', source, 99, true, ts.ScriptKind.JS);
function find(ast, accept) {
  const found = [];
  const visit = (node) => {
    if (accept(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.equal(found.length, 1);
  return found[0];
}
const original = fs.readFileSync(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
  ),
  'utf8',
);
assert.equal(
  createHash('sha256').update(original).digest('hex'),
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
);
async function load(name) {
  const built = await build({
    entryPoints: ['src/main/translation/' + name + '.ts'],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return { exports: module.exports, code: built.outputFiles[0].text };
}
const [guardModule, input, hover, selection] = await Promise.all([
  load('client-selection-guard'),
  load('client-input-patch'),
  load('client-hover-patch'),
  load('client-selection-patch'),
]);
const patched = selection.exports.patchClientSelection(
  hover.exports.patchClientHover(input.exports.patchClientInput(original, original), original),
  original,
);
const ast = parse(patched);
const originalFunctions = ['fhe', 'w1', 'uF', 'tT']
  .map((name) =>
    find(ast, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(ast),
  )
  .join('\n');

async function setup() {
  const context = {
    module: { exports: {} },
    setTimeout,
    WeakMap,
    WeakSet,
    Map,
    Set,
    Reflect,
    Object,
    Array,
    Promise,
    Error,
  };
  context.exports = context.module.exports;
  context.context = context;
  vm.createContext(context);
  vm.runInContext(guardModule.code, context);
  const f = fixtureModel(context);
  f.emit();
  const selected = f.select();
  assert.equal(f.guard.claim(selected), true);
  const host = new f.Node(),
    shadow = new f.Shadow(host),
    button = new f.Node(),
    label = new f.Node('translate');
  host.openRoot = shadow;
  host.parent = f.doc;
  f.doc.list.push(host);
  button.parent = shadow;
  shadow.list.push(button);
  label.parent = button;
  button.list.push(label);
  const handlers = new Map();
  button.style = {};
  button.addEventListener = (name, handler) => handlers.set(name, handler);
  button.removeEventListener = () => {};
  host.remove = () => {
    if (!host.parent) return;
    const parent = host.parent;
    parent.list = parent.list.filter((node) => node !== host);
    host.parent = null;
    f.routeMutation({ type: 'childList', target: parent, removedNodes: [host], addedNodes: [] });
  };
  const errors = [];
  let mounted = 0;
  Object.assign(context, {
    __aibrowseSelection: f.guard,
    S1: 'original-icon',
    as: 'original-modal',
    lt: (selector) => (selector.includes('->') ? button : host.isConnected ? host : null),
    M0: () => false,
    I: { error: (...args) => errors.push(args.map(String)) },
    document: {
      getElementById: () => (host.isConnected ? host : null),
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    },
    q0e: () => {
      mounted++;
    },
    xhe() {},
    Dg: (value) => value,
    x$e: async () => false,
    rn: () => false,
    W0e() {},
    qc: { x: 1, y: 1 },
    v$e: () => ({ x: 1, y: 1 }),
    Wc: [],
  });
  vm.runInContext(originalFunctions, context);
  await context.fhe({
    lastSelection: selected,
    skipSameLanguageCheck: true,
    ctx: {
      targetLanguage: 'zh-CN',
      config: {},
      rule: { selectionTranslation: { triggerMode: 'icon', triggerModeForIcon: 'click' } },
    },
  });
  assert.equal(typeof handlers.get('click'), 'function');
  const click = async () => {
    handlers.get('click')(f.emit('click', button));
    await new Promise(setImmediate);
  };
  return {
    f,
    context,
    selected,
    host,
    shadow,
    button,
    label,
    errors,
    click,
    mounted: () => mounted,
    begins: () => f.timeline.filter((entry) => entry.startsWith('begin:')).length,
  };
}

test('独立scope模型：真实shadow图标原fhe/uF/w1/tT组合允许一次正常同步交接', async () => {
  const x = await setup();
  await x.click();
  assert.equal(x.begins(), 1);
  assert.equal(x.mounted(), 1);
  assert.equal(x.host.isConnected, false);
  assert.deepEqual(x.errors, []);
});
test('独立scope模型：open shadow文本改后还原必须使原图标失效', async () => {
  const x = await setup();
  x.label.text = 'foreign';
  x.f.mutate(x.label);
  x.label.text = 'translate';
  x.f.mutate(x.label);
  await x.click();
  assert.equal(x.begins(), 0);
  assert.equal(x.mounted(), 0);
});
test('独立scope模型：open shadow子节点移出后放回必须使原图标失效', async () => {
  const x = await setup();
  x.label.parent = null;
  x.button.list = [];
  x.f.generatedMutation(x.button, [], [x.label]);
  x.label.parent = x.button;
  x.button.list = [x.label];
  x.f.generatedMutation(x.button, [x.label]);
  await x.click();
  assert.equal(x.begins(), 0);
  assert.equal(x.mounted(), 0);
});
test('独立scope模型：关闭期间shadow文本ABA不能借唯一document移除记录获豁免', async () => {
  const x = await setup();
  const remove = x.host.remove;
  x.host.remove = () => {
    x.label.text = 'foreign';
    x.f.mutate(x.label);
    x.label.text = 'translate';
    x.f.mutate(x.label);
    remove();
  };
  await x.click();
  assert.equal(x.begins(), 0);
  assert.equal(x.mounted(), 0);
});
test('独立scope模型：关闭期间额外document mutation仍拒绝', async () => {
  const x = await setup();
  const remove = x.host.remove;
  x.host.remove = () => {
    const extra = new x.f.Node();
    extra.parent = x.f.doc;
    x.f.doc.list.push(extra);
    x.f.routeMutation({
      type: 'childList',
      target: x.f.doc,
      removedNodes: [],
      addedNodes: [extra],
    });
    remove();
  };
  await x.click();
  assert.equal(x.begins(), 0);
  assert.equal(x.mounted(), 0);
});
test('独立scope模型：source文本ABA、原host先移除重插均拒绝', async () => {
  for (const kind of ['source', 'host']) {
    const x = await setup();
    if (kind === 'source') {
      x.f.first.text = 'changed';
      x.f.mutate(x.f.first);
      x.f.first.text = 'same text';
      x.f.mutate(x.f.first);
    } else {
      x.host.remove();
      x.host.parent = x.f.doc;
      x.f.doc.list.push(x.host);
      x.f.generatedMutation(x.f.doc, [x.host]);
    }
    await x.click();
    assert.equal(x.begins(), 0, kind);
    assert.equal(x.mounted(), 0, kind);
  }
});
test('独立scope模型：合成输入与微任务后handoff不获授权', async () => {
  let x = await setup();
  assert.equal(x.f.guard.control(x.f.emit('click', x.button, false), x.selected), false);
  assert.equal(
    x.f.guard.retireIcon(x.selected, () => x.context.w1()),
    false,
  );
  x = await setup();
  assert.equal(x.f.guard.control(x.f.emit('click', x.button), x.selected), true);
  await Promise.resolve();
  assert.equal(
    x.f.guard.retireIcon(x.selected, () => x.context.w1()),
    false,
  );
  assert.equal(x.begins(), 0);
});

test('独立scope模型：注册图标拓扑预算失败后必须撤销来源投影', async () => {
  const x = await setup();
  const host = new x.f.Node(),
    button = new x.f.Node();
  host.parent = x.f.doc;
  x.f.doc.list.push(host);
  button.parent = host;
  host.list.push(button);
  for (let i = 0; i < 20001; i++) {
    const label = new x.f.Node('generated');
    label.parent = button;
    button.list.push(label);
  }
  assert.throws(() => x.f.guard.bindControl(x.selected, button, host));
  assert.equal(x.f.revoked() > 0, true);
  assert.equal(x.begins(), 0);
});

test('独立scope模型：失败handoff经公开原uF仍不能重放残留许可', async () => {
  const x = await setup();
  x.label.text = 'foreign';
  x.f.mutate(x.label);
  x.label.text = 'translate';
  x.f.mutate(x.label);
  await x.click();
  x.context.uF({ lastSelection: x.selected, ctx: { targetLanguage: 'zh-CN' }, trigger: 'icon' });
  await new Promise(setImmediate);
  assert.equal(x.begins(), 0);
  assert.equal(x.mounted(), 0);
});

test('独立scope模型：累计观察预算耗尽同样撤销来源投影', async () => {
  const x = await setup();
  const host = new x.f.Node(),
    button = new x.f.Node();
  host.parent = x.f.doc;
  x.f.doc.list.push(host);
  button.parent = host;
  host.list.push(button);
  // This tree is below 20,000 nodes; the prior source/control registrations exhaust the cumulative cap.
  for (let i = 0; i < 19994; i++) {
    const label = new x.f.Node('generated');
    label.parent = button;
    button.list.push(label);
  }
  assert.throws(() => x.f.guard.bindControl(x.selected, button, host));
  assert.equal(x.f.revoked() > 0, true);
  assert.equal(x.begins(), 0);
});

test('独立scope模型：移除的生成根保留后继节点标记；重挂旧按钮不能再次授权', async () => {
  const x = await setup();
  await x.click();
  const generated = new x.f.Node('late generated');
  generated.parent = x.button;
  x.button.list.push(generated);
  x.f.generatedMutation(x.button, [generated]);
  generated.parent = x.f.paragraph;
  x.button.list = x.button.list.filter((node) => node !== generated);
  x.f.paragraph.list.push(generated);
  x.f.generatedMutation(x.button, [], [generated]);
  x.f.guard.flushGenerated();
  assert.equal(x.f.marked.has(generated), true);
  x.host.parent = x.f.doc;
  x.f.doc.list.push(x.host);
  x.f.generatedMutation(x.f.doc, [x.host]);
  await x.click();
  assert.equal(x.begins(), 1);
  x.f.guard.dispose();
  x.f.guard.dispose();
  assert(x.f.observers.every((observer) => observer.targets.size === 0));
});

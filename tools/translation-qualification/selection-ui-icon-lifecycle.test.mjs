/* global process */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';
import { setImmediate, setTimeout } from 'node:timers';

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
function find(ast, accept) {
  let found;
  const visit = (node) => {
    if (accept(node)) {
      assert.equal(found, undefined);
      found = node;
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert(found);
  return found;
}
const parse = (source) =>
  ts.createSourceFile('tool.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const originalAst = parse(original),
  patchSource = fs.readFileSync('src/main/translation/client-selection-patch.ts', 'utf8'),
  patchAst = parse(patchSource),
  fixtureSource = fs.readFileSync(
    'tools/translation-qualification/selection-original-guard.mjs',
    'utf8',
  ),
  fixtureAst = parse(fixtureSource);
const uF = find(
    originalAst,
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'uF',
  ).getText(originalAst),
  w1 = find(
    originalAst,
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'w1',
  ).getText(originalAst),
  patchedTT = find(
    patchAst,
    (node) => ts.isStringLiteral(node) && node.text.startsWith('async function tT({'),
  ).text,
  fixtureExpression = find(
    fixtureAst,
    (node) => ts.isVariableDeclaration(node) && node.name.getText(fixtureAst) === 'fixture',
  ).initializer.getText(fixtureAst),
  built = await build({
    entryPoints: ['src/main/translation/client-selection-guard.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
async function loadPatch(file) {
  const code = await build({
      entryPoints: ['src/main/translation/' + file + '.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    }),
    module = { exports: {} };
  new Function('require', 'module', 'exports', code.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return module.exports;
}
const [{ patchClientInput }, { patchClientHover }, { patchClientSelection }] = await Promise.all([
  loadPatch('client-input-patch'),
  loadPatch('client-hover-patch'),
  loadPatch('client-selection-patch'),
]);
const prepared = patchClientSelection(
    patchClientHover(patchClientInput(original, original), original),
    original,
  ),
  preparedAst = parse(prepared),
  actualFhe = find(
    preparedAst,
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'fhe',
  ).getText(preparedAst);

// Route only records covered by observe(). A document's subtree never crosses open shadow.
const modeledAst = parse('const fixture=' + fixtureExpression);
const observerModel = find(
  modeledAst,
  (node) => ts.isClassDeclaration(node) && node.name?.text === 'Observer',
).getText(modeledAst);
const scopedFixtureExpression = fixtureExpression
  .replace(
    observerModel,
    `
  const scopeObservers = [];
  function routeMutation(record) {
    for (const observer of scopeObservers) {
      const included = [...observer.targets].some(([node, options]) => {
        if (!options[record.type]) return false;
        for (let current = record.target; current; current = options.subtree ? current.parent : null)
          if (current === node) return true;
        return false;
      });
      if (included) observer.queue.push(record);
    }
  }
  class Observer {
    constructor(callback) { this.callback = callback; this.targets = new Map(); this.queue = [];
      scopeObservers.push(this); }
    observe(node, options) { this.targets.set(node, options); }
    disconnect() { this.targets.clear(); this.queue = []; }
    takeRecords() { const result = this.queue; this.queue = []; return result; }
  }
`,
  )
  .replaceAll('records.push({', 'routeMutation({')
  .replaceAll('generatedRecords.push({', 'routeMutation({')
  .replace('n = n.parent) out.push(n);', 'n = n.parent || n.hostNode) out.push(n);')
  .replace('strongMaps,', 'strongMaps, scopeObservers,');

function setup({ shadowSupport = false } = {}) {
  const context = {
    module: { exports: {} },
    exports: {},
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
  vm.runInContext(built.outputFiles[0].text, context);
  const modeledFixture = shadowSupport
    ? scopedFixtureExpression.replace(
        'Object.assign(context, { Node, Range, Event, ShadowRoot: Shadow, MutationObserver: Observer });',
        'Object.defineProperty(Node.prototype,"shadowRoot",{get(){return this.openRoot??null}});Object.assign(context, { Node, Range, Event, ShadowRoot: Shadow, MutationObserver: Observer, Element: Node });',
      )
    : scopedFixtureExpression;
  const fixture = vm.runInContext(modeledFixture, context),
    f = fixture();
  f.emit();
  const selected = f.select();
  assert.equal(f.guard.claim(selected), true);
  const host = new f.Node(),
    button = new f.Node(),
    label = new f.Node('translate'),
    shadow = shadowSupport ? new f.Shadow(host) : null;
  host.parent = f.doc;
  f.doc.list.push(host);
  if (shadow) {
    host.openRoot = shadow;
    button.parent = shadow;
    shadow.list.push(button);
  } else {
    button.parent = host;
    host.list.push(button);
  }
  label.parent = button;
  button.list.push(label);
  f.guard.bindControl(selected, button, host);
  const click = f.emit('click', button);
  assert.equal(f.guard.control(click, selected), true);
  host.remove = () => {
    f.doc.list = f.doc.list.filter((node) => node !== host);
    host.parent = null;
    f.mutate(f.doc, [host]);
  };
  let mounted = 0;
  const errors = [];
  Object.assign(context, {
    __aibrowseSelection: f.guard,
    S1: 'original-icon',
    lt: (selector) => (selector.includes('->') ? button : host.isConnected ? host : null),
    M0: () => false,
    I: { error: (...args) => errors.push(args.map(String)) },
    document: {
      querySelector: () => null,
      getElementById: () => (host.isConnected ? host : null),
      removeEventListener() {},
      addEventListener() {},
    },
    as: 'original-modal',
    xhe() {},
    q0e: () => {
      mounted++;
    },
  });
  vm.runInContext(w1 + ';' + patchedTT + ';' + uF, context);
  return { f, selected, host, button, label, shadow, errors, context, mounted: () => mounted };
}

test('固定原uF先w1移除原图标后，生产guard仍允许同次可信点击打开原浮层', async () => {
  const fixture = setup();
  // The guard-owned release is the only changed step. Keep real original uF/w1 order.
  if (fixture.f.guard.retireIcon)
    assert.equal(
      fixture.f.guard.retireIcon(fixture.selected, () => fixture.context.w1()),
      true,
    );
  fixture.context.uF({
    lastSelection: fixture.selected,
    ctx: { targetLanguage: 'zh-CN' },
    trigger: 'icon',
  });
  await new Promise(setImmediate);
  assert.equal(fixture.host.isConnected, false);
  assert.deepEqual(fixture.errors, []);
  assert.equal(fixture.mounted(), 1);
  assert.equal(fixture.f.timeline.filter((value) => value.startsWith('begin:')).length, 1);
});

test('实际patched原fhe注册的click回调经生产guard同步handoff再调用原uF，非手工替代原按钮逻辑', async () => {
  const fixture = setup();
  let click;
  fixture.button.style = {};
  fixture.button.addEventListener = (name, handler) => {
    assert.equal(name, 'click');
    click = handler;
  };
  fixture.button.removeEventListener = () => {};
  Object.assign(fixture.context, {
    Dg: (value) => value,
    x$e: async () => false,
    rn: () => false,
    W0e() {},
    qc: { x: 1, y: 2 },
    v$e: () => ({ x: 1, y: 2 }),
    Wc: [],
  });
  vm.runInContext(actualFhe, fixture.context);
  await fixture.context.fhe({
    lastSelection: fixture.selected,
    skipSameLanguageCheck: true,
    ctx: {
      targetLanguage: 'zh-CN',
      config: {},
      rule: {
        selectionTranslation: {
          triggerMode: 'icon',
          triggerModeForIcon: 'click',
        },
      },
    },
  });
  assert.equal(typeof click, 'function');
  click(fixture.f.emit('click', fixture.button));
  await new Promise(setImmediate);
  assert.deepEqual(fixture.errors, []);
  assert.equal(fixture.mounted(), 1);
  assert.equal(fixture.host.isConnected, false);
});

test('未经过私有同步图标handoff的页面移除仍使原uF安全失败', async () => {
  const fixture = setup();
  fixture.host.remove();
  fixture.context.uF({
    lastSelection: fixture.selected,
    ctx: { targetLanguage: 'zh-CN' },
    trigger: 'icon',
  });
  await new Promise(setImmediate);
  assert.equal(fixture.mounted(), 0);
  assert.equal(fixture.f.timeline.filter((value) => value.startsWith('begin:')).length, 0);
  assert.equal(fixture.errors.length, 1);
});

test('图标handoff只能消费同一同步可信control一次，异步/合成/其它selection均不能关闭', async () => {
  let fixture = setup(),
    called = 0;
  await Promise.resolve();
  assert.equal(
    fixture.f.guard.retireIcon(fixture.selected, () => {
      called++;
    }),
    false,
  );
  assert.equal(called, 0);
  fixture = setup();
  assert.equal(
    fixture.f.guard.control(fixture.f.emit('click', fixture.button, false), fixture.selected),
    false,
  );
  assert.equal(
    fixture.f.guard.retireIcon(fixture.selected, () => {
      called++;
    }),
    false,
  );
  fixture = setup();
  assert.equal(
    fixture.f.guard.retireIcon({ ...fixture.selected }, () => {
      called++;
    }),
    false,
  );
  assert.equal(called, 0);
  fixture = setup();
  assert.equal(
    fixture.f.guard.retireIcon(fixture.selected, () => fixture.context.w1()),
    true,
  );
  assert.equal(
    fixture.f.guard.retireIcon(fixture.selected, () => {
      called++;
    }),
    false,
  );
  assert.equal(called, 0);
});

test('页面先移除/换父再回原处/改动后还原text的ABA不成为原控件合法卸载', () => {
  for (const mutation of ['removed', 'move-aba', 'text-aba']) {
    const fixture = setup();
    if (mutation === 'removed') fixture.host.remove();
    if (mutation === 'move-aba') fixture.f.mutate(fixture.f.doc, [fixture.host]);
    if (mutation === 'text-aba') fixture.f.mutate(fixture.label);
    let called = false;
    assert.equal(
      fixture.f.guard.retireIcon(fixture.selected, () => {
        called = true;
      }),
      false,
      mutation,
    );
    assert.equal(called, false, mutation);
  }
});

test('固定关闭回调期间不能顺带改source、换host、异步返回或改卸载子树', () => {
  for (const mutation of ['source', 'wrong-host', 'async', 'detached-child', 'remove-aba']) {
    const fixture = setup();
    const result = fixture.f.guard.retireIcon(fixture.selected, () => {
      if (mutation === 'source') {
        fixture.f.first.text += '!';
        fixture.f.mutate(fixture.f.first);
      }
      if (mutation === 'wrong-host') {
        fixture.f.mutate(fixture.f.doc, [new fixture.f.Node()]);
        return;
      }
      fixture.context.w1();
      if (mutation === 'detached-child') fixture.button.text = 'changed';
      if (mutation === 'remove-aba') {
        fixture.host.parent = fixture.f.doc;
        fixture.f.doc.list.push(fixture.host);
        fixture.f.mutate(fixture.f.doc, [fixture.host]);
      }
      if (mutation === 'async') return Promise.resolve();
    });
    assert.equal(result, false, mutation);
    assert.equal(fixture.f.guard.claim(fixture.selected), false, mutation);
  }
});

test('后来新增open shadow即使没有MutationRecord也不能交接原图标身份', () => {
  const fixture = setup({ shadowSupport: true });
  fixture.button.openRoot = new fixture.f.Shadow(fixture.button);
  let called = false;
  assert.equal(
    fixture.f.guard.retireIcon(fixture.selected, () => {
      called = true;
    }),
    false,
  );
  assert.equal(called, false);
});

test('host及open shadow完整节点都实际观察childList/characterData；合法卸载后仍可观察，dispose断开', () => {
  const fixture = setup({ shadowSupport: true }),
    main = fixture.f.scopeObservers[1];
  for (const node of [fixture.host, fixture.shadow, fixture.button, fixture.label]) {
    assert.equal(main.targets.get(node)?.childList, true);
    assert.equal(main.targets.get(node)?.characterData, true);
  }
  assert.equal(
    fixture.f.guard.retireIcon(fixture.selected, () => fixture.context.w1()),
    true,
  );
  fixture.label.text = 'foreign';
  fixture.f.mutate(fixture.label);
  fixture.label.text = 'translate';
  fixture.f.mutate(fixture.label);
  assert.equal(main.takeRecords().length, 2);
  fixture.f.guard.dispose();
  assert(
    fixture.f.scopeObservers.every(
      (observer) => observer.targets.size === 0 && observer.queue.length === 0,
    ),
  );
});

// Pinned program assets only; no profile, settings, credentials or network access.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import ts from 'typescript';
import vm from 'node:vm';
const load = async (file) => {
  const result = await build({
    entryPoints: [file],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return module.exports;
};
const source = fs.readFileSync(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
  ),
  'utf8',
);
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
);
const { patchClientInput } = await load('src/main/translation/client-input-patch.ts');
const { patchClientHover } = await load('src/main/translation/client-hover-patch.ts');
const { patchClientLifecycle } = await load('src/main/translation/client-lifecycle-patch.ts');
for (const lifecycle of [false, true]) {
  const result = patchClientHover(
    patchClientInput(lifecycle ? patchClientLifecycle(source) : source, source),
    source,
  );
  const ast = ts.createSourceFile('hover.js', result, 99, true, 1);
  assert.equal(
    ast.parseDiagnostics.length,
    0,
    ast.parseDiagnostics.map((x) => x.messageText).join('\n'),
  );
  assert.ok(result.includes('()=>__aibrowseHover.check(e)'));
  if (!lifecycle) {
    const functions = {};
    const visit = (node) => {
      if (
        ts.isFunctionDeclaration(node) &&
        ['Qw', 'sJe', 'MO', 'T1', 'bO'].includes(node.name?.text)
      )
        functions[node.name.text] = node.getText(ast);
      ts.forEachChild(node, visit);
    };
    visit(ast);
    const handlers = new Map(),
      timers = [];
    const trusted = new WeakSet(),
      owners = [];
    const document = {
      addEventListener: (name, fn) => handlers.set(name, fn),
      removeEventListener() {},
    };
    const window = {
      document,
      location: { href: 'https://example.test/' },
      getSelection: () => '',
    };
    const context = {
      window,
      console: {},
      I: { debug() {} },
      Gc: [],
      W2: 0,
      Q2: 0,
      Eg: false,
      xl: null,
      Ww: [],
      Qpe: 0,
      wf: 'public-hover-toggle',
      u7: [],
      z4: {},
      rn: () => false,
      Ke: () => null,
      Zi: (fn) => Object.assign(fn, { cancel() {} }),
      q2: (name, fn) => handlers.set(name, fn),
      Si: () => ({}),
      $pe: () => ({}),
      OB: () => false,
      BB() {},
      Zpe() {},
      Mi: Object.assign(() => {}, { setScope() {}, getPressedKeyCodes: () => [] }),
      setTimeout: (fn) => (timers.push(fn), timers.length),
      clearTimeout() {},
      __aibrowseHover: {
        trusted: (e) => trusted.has(e),
        capture: (e, ctx) => (trusted.has(e) ? { ...ctx, private: true } : null),
        admit: () => false,
        hasOwner: (ctx) => ctx.private === true,
        inherit: (from, to) => owners.push([from, to]),
      },
      T1: (ctx) => owners.push(ctx),
    };
    vm.createContext(context);
    vm.runInContext(functions.Qw + ';' + functions.sJe, context);
    const config = {
      rule: { mouseHoverHoldKey: 'Auto' },
      state: {},
      config: { generalRule: { mousePressHoldTranslateDelay: 1000 } },
    };
    context.Qw(config, window);
    handlers.get('mousemove')({ clientX: 30, clientY: 0 });
    assert.equal(owners.length, 0);
    const event = { clientX: 30, clientY: 0 };
    trusted.add(event);
    handlers.get('mousemove')(event);
    assert.equal(owners.length, 1);
    assert.equal(owners[0].private, true);
    handlers.get('public-hover-toggle')({});
    assert.equal(config.state.isTranslateDirectlyOnHover, undefined);
    owners.length = 0;
    context.sJe(config, window);
    handlers.get('mousedown')({ button: 0 });
    assert.equal(timers.length, 0);
    const down = { button: 0 };
    trusted.add(down);
    handlers.get('mousedown')(down);
    assert.equal(timers.length, 1);
    timers.shift()();
    assert.equal(owners.length, 1);
    assert.equal(owners[0].private, true);
    vm.runInContext(functions.T1, context);
    // No restore, segmentation, or service helper exists: an unauthorised retry must stop first.
    await context.T1({}, true, window, {}, {});
    Object.assign(context, {
      Mn: { createEngine: () => 1 },
      kO() {},
      $9() {},
      qd() {},
      $s: () => null,
      wc: () => false,
    });
    vm.runInContext(functions.MO, context);
    const hoverContext = {
      private: true,
      mouseHoverTranslationService: 'google',
      rule: {},
      state: {},
      config: { translationServices: {} },
    };
    const engine = context.MO({}, hoverContext, 'retry');
    assert.equal(engine.ctx.usageScene, 'mouse_hover');
    assert.equal(engine.engineCtx.translationService, 'google');
    assert.equal(owners.at(-1)[0], hoverContext);
    assert.equal(owners.at(-1)[1], engine.ctx);
    const paragraphOwners = new WeakMap(),
      pending = [],
      rendered = [];
    const operationOwners = new WeakSet();
    const originalContext = {
      ...hoverContext,
      rule: { mouseHoverExcludeSelectors: [] },
      targetLanguage: 'zh-CN',
      state: { translationMode: 'dual' },
    };
    const paragraph = (text) => ({
      text,
      flatNodes: [text],
      commonAncestorContainer: { setAttribute() {} },
      rootNodes: [],
    });
    const first = paragraph('first paragraph'),
      second = paragraph('second paragraph');
    Object.assign(context, {
      __aibrowseHover: {
        admit: (c) => c === originalContext,
        point: () => ({ x: 30, y: 0 }),
        begin: (c) => (operationOwners.add(c), c),
        check: (c) => operationOwners.has(c),
        hasOwner: (c) => operationOwners.has(c),
        inherit: (a, b) => {
          assert.ok(operationOwners.has(a));
          operationOwners.add(b);
        },
      },
      qw() {},
      RB: () => null,
      Vpe: () => false,
      Gpe: () => 'translate',
      hge() {},
      Gp: () => ({ id: 'engine' }),
      kg: undefined,
      ca: () => 'retry',
      Go: () => ({ invalidate() {} }),
      Np: ({ onParagraph }) => {
        pending.push(onParagraph(first), onParagraph(second));
      },
      lo: async () => ({ allowed: true }),
      VC: () => 'dual',
      ql() {},
      lJe() {},
      Rn() {},
      WE: 1,
      de() {},
      Qr: () => false,
      ShadowRoot: class {},
      oce: () => null,
      rce: (p, check) => paragraphOwners.set(p, check),
      i2: () => 1,
      gc: () => ({}),
      n1: () => [],
      t1: (_root, nodes) => ({ text: nodes.join(' ') }),
      s2: async (_ctx, p) => p,
      S9() {},
      _o: () => [],
      Fle() {},
      $We() {},
      t2: (engine, p) => {
        assert.ok(operationOwners.has(engine.ctx));
        assert.equal(paragraphOwners.get(p)(), true);
        rendered.push(p.text);
      },
    });
    originalContext.config = { generalRule: {}, translationServices: { google: {} } };
    vm.runInContext(functions.bO, context);
    await context.T1(originalContext, false, window, {}, {});
    await Promise.all(pending);
    assert.deepEqual(rendered, ['first paragraph', 'second paragraph']);
    assert.equal(paragraphOwners.get(first)(), true);
    operationOwners.delete(originalContext);
    assert.equal(paragraphOwners.get(first)(), false);
    assert.equal(paragraphOwners.get(second)(), false);
  }
}
process.stdout.write(
  JSON.stringify({
    ok: true,
    scope: '原Qw/sJe/T1/MO/bO双段及双装配；非native或网络验收',
    count: 9,
  }) + '\n',
);

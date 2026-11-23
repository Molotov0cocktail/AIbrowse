import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { build } from 'esbuild';
import ts from 'typescript';
import { setImmediate } from 'node:timers/promises';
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
const bundle = await build({
  entryPoints: ['src/main/translation/client-panel-patch.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const api = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
);
function parts(candidate) {
  let code = source;
  if (candidate && !process.argv.includes('--baseline'))
    for (const patch of api.CLIENT_PANEL_PATCHES) {
      assert.equal(code.split(patch.before).length, 2);
      code = code.replace(patch.before, patch.after);
    }
  const ast = ts.createSourceFile(
    'original.js',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  function unique(root, predicate) {
    const found = [];
    function walk(node) {
      if (predicate(node)) found.push(node);
      ts.forEachChild(node, walk);
    }
    walk(root);
    assert.equal(found.length, 1);
    return found[0];
  }
  const fn = (name) =>
    unique(ast, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  const close = unique(
    fn('Rve'),
    (node) =>
      ts.isPropertyAssignment(node) &&
      node.name.getText(ast) === 'onClick' &&
      node.initializer.getText(ast).includes('e.onDismiss()'),
  );
  return { hook: fn('Sve').getText(ast), close: close.initializer.getText(ast) };
}
function documentState() {
  let dismissed = false;
  return {
    readGuideDismissed: () => dismissed,
    dismissGuide: () => {
      dismissed = true;
      return true;
    },
  };
}
function mount(candidate, shared) {
  const raw = parts(candidate);
  let visible = false,
    active = true,
    listener;
  const native = { stopPropagation() {} };
  const panel = api.createClientPanelActions(
    { isActive: () => active },
    (event) => event === native,
    { query: async () => false, set: async () => false, ...shared },
  );
  const context = vm.createContext({
    __aibrowsePanel: panel,
    H: () => [
      false,
      (value) => {
        visible = value;
      },
    ],
    ie: (value) => ({ current: value }),
    we: (value) => value,
    K: () => {},
    Qn: async (_key, fallback) => fallback,
    Rn: async () => {
      throw Error('unsupported');
    },
    I: { error() {} },
    pve: 'floatBallGuideDismissedAt',
    Ij: 'showCount',
    X1: null,
    D4: 'forceGuide',
    document: {
      addEventListener(_name, fn) {
        listener = fn;
      },
      removeEventListener() {},
    },
  });
  vm.runInContext(
    raw.hook +
      ';var result=Sve({},{});var e={onDismiss:result.handleDismissGuide};var close=' +
      raw.close,
    context,
  );
  return {
    async show() {
      listener();
      await setImmediate();
      return visible;
    },
    close: (event) => context.close(event ?? native),
    retire: () => {
      active = false;
    },
    visible: () => visible,
  };
}
test('当前原组件重装会丢dismiss，候选同Document重装必须保留且新Document不继承', async () => {
  const original = documentState(),
    old = mount(false, original);
  assert.equal(await old.show(), true);
  old.close();
  assert.equal(old.visible(), false);
  assert.equal(await mount(false, original).show(), true);
  const shared = documentState(),
    first = mount(true, shared);
  assert.equal(await first.show(), true);
  first.close();
  assert.equal(first.visible(), false);
  first.retire();
  assert.equal(await mount(true, shared).show(), false);
  assert.equal(await mount(true, documentState()).show(), true);
});
test('合成与退役旧回调不能写共享dismiss或隐藏新原组件', async () => {
  const shared = documentState(),
    view = mount(true, shared);
  await view.show();
  view.close({ stopPropagation() {}, isTrusted: true });
  assert.equal(shared.readGuideDismissed(), false);
  assert.equal(view.visible(), true);
  view.retire();
  view.close();
  assert.equal(shared.readGuideDismissed(), false);
});

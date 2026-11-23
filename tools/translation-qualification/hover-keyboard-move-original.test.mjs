import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const load = async (entry) => {
  const built = await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    require,
    module,
    module.exports,
  );
  return module.exports;
};
test('真实键盘事件无坐标：实际o2→zp的加载节点必须在首个离开鼠标事件清理', async () => {
  const assetsRoot = process.env.AIBROWSE_INPUT_TRACE_ASSETS;
  assert(assetsRoot);
  const { buildClientScript } = await load('src/main/translation/client-script.ts');
  const { createClientHoverGuard } = await load('src/main/translation/client-hover-guard.ts');
  const assets = Object.fromEntries(
    ['content_main.js', 'manifest.json', 'default_config.content.json'].map((name) => [
      name,
      fs.readFileSync(path.join(assetsRoot, name), 'utf8'),
    ]),
  );
  const source = buildClientScript(assets).script,
    ast = ts.createSourceFile('prepared.js', source, 99, true, 1),
    functions = {};
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && ['o2', '__aibrowseRawzp', 'zp'].includes(node.name?.text))
      functions[node.name.text] = node.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(Object.keys(functions).length, 3);
  const listeners = new Map(),
    trusted = new WeakSet(),
    generated = new WeakSet(),
    tracked = [],
    cancelled = [];
  class Node {
    parent = null;
    nodes = [];
    text = null;
    get parentNode() {
      return this.parent;
    }
    get ownerDocument() {
      return doc;
    }
    get isConnected() {
      return this === doc || this.parent?.isConnected === true;
    }
    get nodeValue() {
      return this.text;
    }
    get childNodes() {
      return this.nodes;
    }
    get lastChild() {
      return this.nodes.at(-1);
    }
    get nodeType() {
      return this.text === null ? 1 : 3;
    }
    get textContent() {
      return this.text ?? this.nodes.map((node) => node.textContent).join('');
    }
    addEventListener(type, callback) {
      listeners.set(type, callback);
    }
    removeEventListener(type) {
      listeners.delete(type);
    }
    appendChild(node) {
      node.parent?.removeChild(node);
      node.parent = this;
      this.nodes.push(node);
      return node;
    }
    removeChild(node) {
      const at = this.nodes.indexOf(node);
      assert(at >= 0);
      this.nodes.splice(at, 1);
      node.parent = null;
      return node;
    }
    cloneNode() {
      const copy = new Node();
      copy.text = this.text;
      for (const node of this.nodes) copy.appendChild(node.cloneNode());
      return copy;
    }
  }
  const doc = new Node(),
    body = new Node(),
    element = new Node(),
    original = new Node(),
    template = new Node(),
    spinner = new Node(),
    site = new Node();
  original.text = 'Original';
  spinner.text = 'loading';
  doc.appendChild(body);
  body.appendChild(element);
  element.appendChild(original);
  template.appendChild(spinner);
  const context = {
    Node,
    MutationObserver: class {
      observe() {}
      takeRecords() {
        return [];
      }
      disconnect() {}
    },
  };
  vm.createContext(context);
  const factory = vm.runInContext('(' + createClientHoverGuard.toString() + ')', context);
  const guard = factory({
    document: doc,
    life: { isActive: () => true },
    isTrustedInput: (event) => trusted.has(event),
    inspectOriginal: (node) => ({
      excluded: generated.has(node),
      replacement: false,
      text: node.text,
    }),
    transport: {
      cancel: async (value) => {
        cancelled.push(value);
        return true;
      },
    },
  });
  const emit = (event) => {
    trusted.add(event);
    listeners.get(event.type)(event);
    return event;
  };
  emit({ type: 'mousemove', target: element, clientX: 100, clientY: 80 });
  emit({ type: 'keydown', target: body, key: 'Alt' });
  const up = emit({ type: 'keyup', target: body, key: 'Alt' });
  assert.equal('clientX' in up, false, 'KeyboardEvent does not carry mouse coordinates');
  const owner = guard.begin(guard.capture(up, {}), element);
  assert(owner);
  Object.assign(owner, {
    usageScene: 'mouse_hover',
    rule: {},
    config: { translationPosition: 'after' },
    state: {},
  });
  let reached = false,
    release;
  Object.assign(context, {
    Qr: () => false,
    ar: () => 'id',
    I: { debug() {} },
    Et() {},
    Jb: () => ({}),
    Soe: () => false,
    kWe: () => false,
    Qm: () => template,
    Mn: { createBatch: () => ({}), forBatch() {} },
    Up: null,
    u1: () => null,
    oQe: (p) => ({ id: p.id, text: 'Original' }),
    FN() {},
    yh: () => false,
    aQe: async () => false,
    q3: (sentences) => sentences,
    du: () => null,
    H9: () => false,
    __aibrowseLife: { wait: (value) => value, resume: (value) => value },
    __aibrowseAddTarget() {},
    __aibrowseMark: (nodes) => nodes.forEach((node) => generated.add(node)),
    __aibrowseHover: {
      ...guard,
      trackLoading: (ctx, node) => {
        tracked.push(node);
        guard.trackLoading(ctx, node);
      },
    },
    Cr: async () => {
      reached = true;
      await new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  vm.runInContext(Object.values(functions).join(';'), context);
  const paragraph = { id: '1', rootNodes: [original], commonAncestorContainer: element };
  const running = context.o2({ paragraphs: [paragraph], ctx: owner, translationMode: 'dual' });
  for (let n = 0; !reached && n < 10; n++) await Promise.resolve();
  assert.equal(reached, true);
  assert.equal(tracked.length, 1);
  assert.equal(tracked[0], paragraph.loadingElement);
  assert.equal(element.childNodes[1], tracked[0]);
  site.text = 'website';
  element.appendChild(site);
  emit({ type: 'mousemove', target: body, clientX: 10, clientY: 10 });
  const first = {
    loadingConnected: tracked[0].isConnected,
    cancellations: cancelled.length,
    text: element.textContent,
    ownerCurrent: guard.check(owner),
  };
  emit({ type: 'mousemove', target: body, clientX: 639, clientY: 320 });
  const second = {
    loadingConnected: tracked[0].isConnected,
    cancellations: cancelled.length,
    text: element.textContent,
  };
  process.stdout.write(JSON.stringify({ first, second }) + '\n');
  assert.equal(tracked[0].parentNode, null);
  assert.equal(element.textContent, 'Originalwebsite');
  assert.equal(cancelled.length, 1);
  release();
  await running;
  assert.equal(element.textContent, 'Originalwebsite');
  guard.dispose();
  assert.deepEqual(first, {
    loadingConnected: false,
    cancellations: 1,
    text: 'Originalwebsite',
    ownerCurrent: false,
  });
});

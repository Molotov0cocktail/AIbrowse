import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { createClientHoverGuard } from '../../src/main/translation/client-hover-guard';
import { patchClientInput } from '../../src/main/translation/client-input-patch';
import { patchClientHover } from '../../src/main/translation/client-hover-patch';

const require = createRequire(import.meta.url);
const { readAtomicSettings } = require('./input-ui-diagnostic.cjs') as {
  readAtomicSettings(directory: string): { settings: { revision: number }; generation: number };
};
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// A model trust port checks capability identity; it is not native input evidence.
function fixture() {
  const listeners = new Map<string, EventListener>();
  class ModelNode {
    parent: ModelNode | null = null;
    nodes: ModelNode[] = [];
    text: string | null = null;
    get parentNode() {
      return this.parent;
    }
    get ownerDocument() {
      return doc;
    }
    get childNodes() {
      return this.nodes;
    }
    get nodeValue() {
      return this.text;
    }
    get nodeType() {
      return this.text === null ? 1 : 3;
    }
    get isConnected(): boolean {
      return this === doc || this.parent?.isConnected === true;
    }
    addEventListener(name: string, listener: EventListener) {
      listeners.set(name, listener);
    }
    removeEventListener(name: string) {
      listeners.delete(name);
    }
    removeChild(node: ModelNode) {
      node.parent = null;
      return node;
    }
  }
  const doc = new ModelNode(),
    element = new ModelNode(),
    text = new ModelNode();
  element.parent = doc;
  doc.nodes = [element];
  text.parent = element;
  element.nodes = [text];
  text.text = 'Original';
  let records: MutationRecord[] = [];
  vi.stubGlobal('Node', ModelNode);
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe() {}
      disconnect() {}
      takeRecords() {
        const old = records;
        records = [];
        return old;
      }
    },
  );
  const trusted = new WeakSet<object>();
  let active = true;
  const guard = createClientHoverGuard({
    document: doc as unknown as Document,
    life: { isActive: () => active },
    isTrustedInput: (event) => !!event && trusted.has(event as object),
    transport: {
      begin: async (input) => ({
        operationId: input.operationId,
        generation: 1,
        service: 'google',
        targetLanguages: ['zh-CN'],
      }),
      fetch: async () => ({}),
      cancel: async () => true,
    },
    inspectOriginal: (node) => ({
      excluded: false,
      replacement: false,
      text: (node as unknown as ModelNode).text,
    }),
  });
  const event = (type: string, x = 17, y = 23, allowed = true) => {
    const value = {
      type,
      target: type.startsWith('key') ? doc : element,
      clientX: x,
      clientY: y,
    } as unknown as Event;
    if (allowed) trusted.add(value);
    listeners.get(type)?.(value);
    return value;
  };
  const capture = () => guard.capture(event('mousemove'), {})!;
  const aba = () => {
    records.push({
      type: 'childList',
      target: doc,
      removedNodes: [element],
      addedNodes: [element],
    } as unknown as MutationRecord);
  };
  return {
    guard,
    event,
    capture,
    element,
    aba,
    stop: () => {
      active = false;
    },
  };
}

it('独立坐标：键盘坐标和伪move不能覆盖私有pointer，返回副本及ctx克隆都不能扩权', () => {
  const f = fixture();
  const old = f.event('mousemove', 280, 40);
  f.event('mousemove', 900, 800, false);
  f.event('keydown', 99, 88);
  const context = f.guard.capture(f.event('keyup', 99, 88), {})!;
  expect(f.guard.capture(old, {})).toBeNull();
  expect(f.guard.trusted(old)).toBe(false);
  expect(f.guard.point(context)).toEqual({ x: 280, y: 40 });
  const returned = f.guard.point(context)!;
  returned.x = Number.NaN;
  returned.y = 900;
  expect(f.guard.point(context)).toEqual({ x: 280, y: 40 });
  expect(f.guard.point({ ...context, x: 280, y: 40 })).toBeNull();
  const owner = f.guard.begin(context, f.element as unknown as Element)!;
  expect(f.guard.point(context)).toBeNull();
  expect(f.guard.point(owner)).toEqual({ x: 280, y: 40 });
  const inherited = {};
  f.guard.inherit(owner, inherited);
  expect(f.guard.point(inherited)).toEqual({ x: 280, y: 40 });
});

it.each(['age', 'epoch', 'aba', 'detached', 'retired', 'disposed', 'life'])(
  '独立坐标：%s使pending和已begin坐标都拒绝',
  (kind) => {
    for (const begun of [false, true]) {
      vi.useFakeTimers();
      const f = fixture(),
        capture = f.capture();
      const context = begun ? f.guard.begin(capture, f.element as unknown as Element)! : capture;
      if (kind === 'age') vi.advanceTimersByTime(30001);
      if (kind === 'epoch') f.event('keydown');
      if (kind === 'aba') f.aba();
      if (kind === 'detached') f.element.parent = null;
      if (kind === 'retired') f.guard.retire();
      if (kind === 'disposed') f.guard.dispose();
      if (kind === 'life') f.stop();
      expect(f.guard.point(context)).toBeNull();
      vi.useRealTimers();
    }
  },
);

it('独立坐标：同epoch的小步移动保持各自冻结坐标，后继begin后旧capture不可倒序提交', () => {
  const f = fixture(),
    old = f.capture();
  const newer = f.guard.capture(f.event('mousemove', 18, 23), {})!;
  expect(f.guard.point(old)).toEqual({ x: 17, y: 23 });
  expect(f.guard.point(newer)).toEqual({ x: 18, y: 23 });
  const owner = f.guard.begin(newer, f.element as unknown as Element)!;
  expect(f.guard.point(old)).toBeNull();
  expect(f.guard.point(owner)).toEqual({ x: 18, y: 23 });
});

it('独立原资产：hover适配保持$pe完整原函数及原T1选段调用', () => {
  const source = fs.readFileSync(
    path.join(
      process.env.LOCALAPPDATA!,
      'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
    ),
    'utf8',
  );
  expect(hash(source)).toBe('18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e');
  const patched = patchClientHover(patchClientInput(source, source), source);
  const functions = (value: string) => {
    const ast = ts.createSourceFile(
        'source.js',
        value,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      ),
      found = new Map<string, string>();
    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name && ['$pe', 'T1'].includes(node.name.text))
        found.set(node.name.text, node.getText(ast));
      ts.forEachChild(node, visit);
    };
    visit(ast);
    return found;
  };
  const before = functions(source),
    after = functions(patched);
  expect(before.get('$pe')).toBeTruthy();
  expect(after.get('$pe')).toBe(before.get('$pe'));
  expect(after.get('T1')).toContain('if(!__aibrowseHover.admit(e))return;');
  expect(after.get('T1')).toContain(
    'W2=__hoverPoint.x,Q2=__hoverPoint.y;let a=r||$pe(e.rule,o,n);',
  );
});

function settingsFixture(run: (root: string, file: string, manifest: string) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-pointer-review-'));
  try {
    const id = '12345678-1234-4234-8234-123456789abc',
      store = path.join(root, 'atomic-state-v1'),
      blocks = path.join(store, 'blocks');
    fs.mkdirSync(blocks, { recursive: true });
    const bytes = JSON.stringify({
        version: 1,
        kind: 'settings',
        genesis: false,
        state: { version: 2, revision: 3, values: { confirmSupportMouse: true } },
      }),
      digest = hash(bytes),
      name = `settings-${id}-${digest}.json`;
    const file = path.join(blocks, name),
      manifest = path.join(store, 'manifest.json');
    fs.writeFileSync(file, bytes);
    fs.writeFileSync(
      path.join(root, 'atomic-state-v1.marker.json'),
      JSON.stringify({ version: 1, phase: 'active', storeId: id }),
    );
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        version: 1,
        storeId: id,
        generation: 3,
        settings: { name, sha256: digest },
        glossary: { name: `glossary-${id}-${digest}.json`, sha256: digest },
        operation: { id: `2:${id}`, intent: digest },
      }),
    );
    run(root, file, manifest);
  } finally {
    vi.restoreAllMocks();
    expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
    expect(path.basename(root)).toMatch(/^hover-pointer-review-/);
    fs.rmSync(root, { recursive: true });
  }
}

it('独立设置观测：硬链接块和junction目录拒绝且不更改现有块', () => {
  settingsFixture((root, file) => {
    expect(readAtomicSettings(root).settings.revision).toBe(3);
    const bytes = fs.readFileSync(file);
    const link = path.join(root, 'extra.json');
    fs.linkSync(file, link);
    expect(() => readAtomicSettings(root)).toThrow('身份无效');
    fs.unlinkSync(link);
    expect(fs.readFileSync(file)).toEqual(bytes);
    const alias = path.join(root, 'alias');
    fs.symlinkSync(root, alias, 'junction');
    expect(() => readAtomicSettings(alias)).toThrow('身份无效');
    fs.unlinkSync(alias);
  });
});

it('独立设置观测：读块期间manifest换代不能拼接为有效快照', () => {
  settingsFixture((root, file, manifest) => {
    const read = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(
      (...args: Parameters<typeof fs.readFileSync>) => {
        const result = read(...args);
        if (args[0] === file) fs.appendFileSync(manifest, ' ');
        return result;
      },
    );
    expect(() => readAtomicSettings(root)).toThrow('snapshot读取期间变化');
  });
});

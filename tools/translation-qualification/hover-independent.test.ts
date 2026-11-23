import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { createClientHoverGuard } from '../../src/main/translation/client-hover-guard';
import { patchClientInput } from '../../src/main/translation/client-input-patch';
import { patchClientHover } from '../../src/main/translation/client-hover-patch';
import { HoverTranslationSession } from '../../src/main/translation/hover-session';
import { createTranslationHoverProtocol } from '../../src/shared/types/translation-hover';
import type { WebContents, WebFrameMain } from 'electron';
import {
  DocumentLeases,
  type UserDocumentBinding,
} from '../../src/main/translation/document-leases';
import { TranslationTextRuntime } from '../../src/main/translation/text-runtime';

const closes: Array<() => void> = [];
afterEach(() => {
  for (const close of closes.splice(0)) close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// Model DOM and trust port: this is a source-function replay, not native UI evidence.
function fixture() {
  let records: MutationRecord[] = [];
  const listeners = new Map<string, EventListener>();
  class ModelNode {
    parent: ModelNode | null = null;
    nodes: ModelNode[] = [];
    data: string | null = null;
    id = '';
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
      return this.data;
    }
    get nodeType() {
      return this.data === null ? 1 : 3;
    }
    get isConnected(): boolean {
      return this === doc || !!this.parent?.isConnected;
    }
    get nextSibling(): ModelNode | null {
      return this.parent?.nodes[this.parent.nodes.indexOf(this) + 1] ?? null;
    }
    get lastChild(): ModelNode | null {
      return this.nodes.at(-1) ?? null;
    }
    addEventListener(type: string, callback: EventListener) {
      listeners.set(type, callback);
    }
    removeEventListener(type: string) {
      listeners.delete(type);
    }
    cloneNode() {
      return new ModelNode();
    }
    appendChild(node: ModelNode) {
      node.parent = this;
      this.nodes.push(node);
      records.push({
        type: 'childList',
        target: this,
        addedNodes: [node],
        removedNodes: [],
      } as unknown as MutationRecord);
      return node;
    }
    removeChild(node: ModelNode) {
      const index = this.nodes.indexOf(node);
      if (index < 0) throw Error('节点不存在');
      this.nodes.splice(index, 1);
      node.parent = null;
      records.push({
        type: 'childList',
        target: this,
        addedNodes: [],
        removedNodes: [node],
      } as unknown as MutationRecord);
      return node;
    }
  }
  const doc = new ModelNode(),
    container = new ModelNode(),
    original = new ModelNode();
  container.parent = doc;
  doc.nodes.push(container);
  original.parent = container;
  original.data = 'Original paragraph';
  container.nodes.push(original);
  class Observer {
    observe() {}
    disconnect() {}
    takeRecords() {
      const pending = records;
      records = [];
      return pending;
    }
  }
  vi.stubGlobal('Node', ModelNode);
  vi.stubGlobal('MutationObserver', Observer);
  const generated = new WeakSet<object>(),
    rendered = new Map<object, string>();
  const trusted = new WeakSet<object>();
  const transport = {
    begin: vi.fn(async (input: { operationId: string }) => ({
      operationId: input.operationId,
      generation: 1,
      service: 'aibrowse-model',
      targetLanguages: ['zh-CN'],
    })),
    fetch: vi.fn(async () => 'translation'),
    cancel: vi.fn(async () => true),
  };
  const guard = createClientHoverGuard({
    document: doc as unknown as Document,
    life: { isActive: () => true },
    isTrustedInput: (event) => !!event && trusted.has(event as object),
    transport,
    inspectOriginal: (node) => ({
      excluded: generated.has(node),
      replacement: false,
      text: rendered.get(node) ?? (node as unknown as ModelNode).data,
    }),
    ownsRenderedText: (node, text) => rendered.get(node) === text,
  });
  closes.push(guard.dispose);
  const event = (target = container, x = 40) => {
    const value = { type: 'mousemove', target, clientX: x, clientY: 0 } as unknown as Event;
    trusted.add(value);
    listeners.get('mousemove')!(value);
    return value;
  };
  const start = (ctx: object = {}) =>
    guard.begin(guard.capture(event(), ctx)!, container as unknown as Element)!;
  const mutation = (
    target: ModelNode,
    removed: ModelNode[] = [],
    added: ModelNode[] = [],
    type = 'childList',
  ) => {
    records.push({
      type,
      target,
      addedNodes: added,
      removedNodes: removed,
    } as unknown as MutationRecord);
  };
  return {
    guard,
    event,
    start,
    doc,
    container,
    original,
    ModelNode,
    transport,
    generated,
    rendered,
    mutation,
  };
}

function pinnedFunctions() {
  const original = fs.readFileSync(
    path.join(
      process.env.LOCALAPPDATA!,
      'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
    ),
    'utf8',
  );
  expect(createHash('sha256').update(original).digest('hex')).toBe(
    '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  );
  const patched = patchClientHover(patchClientInput(original, original), original);
  const ast = ts.createSourceFile(
    'original.js',
    patched,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const functions = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name)
      functions.set(node.name.text, node.getText(ast));
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return functions;
}

it('HR-R1 原o2加载节点插入必须保持当前悬停授权并到达Cr', async () => {
  const f = fixture(),
    functions = pinnedFunctions();
  const ctx = f.start({
    usageScene: 'mouse_hover',
    rule: {},
    config: {},
    state: {},
    targetLanguage: 'zh-CN',
  });
  const prepared: boolean[] = [];
  const targets = new WeakSet<object>();
  const source = fs.readFileSync('src/main/translation/client-script.ts', 'utf8');
  const mark = source.match(/const __aibrowseMark=nodes=>[^\r\n]+/)?.[0];
  const wrapper = source.match(/function zp\(\.\.\.args\)[^\r\n]+/)?.[0];
  expect(mark).toBeTruthy();
  expect(wrapper).toBeTruthy();
  const context = vm.createContext({
    __aibrowseHover: f.guard,
    __aibrowseLedger: { markGenerated: (node: object) => f.generated.add(node) },
    __aibrowseConnected: (node: { isConnected: boolean }) => node.isConnected,
    __aibrowseHasTarget: (node: object) => targets.has(node),
    __aibrowseAddTarget: (node: object) => targets.add(node),
    Qr: () => false,
    ar: () => 'translation',
    I: { debug() {}, warn() {} },
    Et() {},
    Jb: () => ({}),
    mp: () => false,
    K_: () => false,
    Soe: () => false,
    kWe: () => false,
    Qm: () => new f.ModelNode(),
    Mn: { createBatch: () => 1, forBatch() {} },
    Up: null,
    FN() {},
    yh: () => false,
    H9: () => false,
    du: () => null,
    oQe: (paragraph: { id: string }) => ({ id: paragraph.id, text: 'Original paragraph' }),
    aQe: async () => false,
    q3: (sentences: unknown) => sentences,
    Cr: async (_input: unknown, owner: object) => {
      prepared.push(f.guard.check(owner));
      await f.guard.prepare(owner, 'zh-CN');
    },
    B9() {},
  });
  vm.runInContext(
    functions.get('u1')! +
      ';' +
      functions.get('zp')!.replace('function zp(', 'function __aibrowseRawzp(') +
      ';' +
      mark +
      ';' +
      wrapper +
      ';' +
      functions.get('o2'),
    context,
  );
  const run = vm.runInContext('o2', context) as (input: unknown) => Promise<void>;
  await run({
    paragraphs: [
      {
        id: '1',
        text: 'Original paragraph',
        rootNodes: [f.original],
        commonAncestorContainer: f.container,
      },
    ],
    ctx,
    translationMode: 'dual',
    isLongImmediateHtml: false,
    inArticleContext: false,
    userDiffContext: false,
  });
  expect(prepared).toEqual([true]);
  expect(f.transport.begin).toHaveBeenCalledTimes(1);
  expect(f.guard.check(ctx)).toBe(true);
  const ownedLoading = f.container.nodes.at(-1)!;
  const foreignLoading = ownedLoading.cloneNode();
  f.doc.appendChild(foreignLoading);
  f.guard.retire();
  expect(ownedLoading.parent).toBeNull();
  expect(foreignLoading.parent).toBe(f.doc);
  expect(f.original.parent).toBe(f.container);
  f.guard.retire();
  expect(foreignLoading.parent).toBe(f.doc);
});

it.each([false, true])('HR-R3 原nge最终提交复核退役=%s且不误清新loading', (retired) => {
  const f = fixture(),
    functions = pinnedFunctions(),
    ctx = f.start({
      usageScene: 'mouse_hover',
      config: { enableSilentTranslation: true },
      rule: {},
    });
  const queued: Array<{ execute(): void }> = [],
    painted: object[] = [],
    cleanup = vi.fn(() => null);
  const paragraph = {
    id: '1',
    text: 'Original paragraph',
    commonAncestorContainer: f.container,
    rootNodes: [f.original],
    shouldDeferTranslationCommit: true,
  };
  const ports = {
    __aibrowseHover: f.guard,
    nce: new WeakMap(),
    Mn: { has: () => false, mark() {} },
    Et() {},
    i2: () => 1,
    CWe: (job: { execute(): void }) => queued.push(job),
    EWe: () => 'user-blocking',
    performance,
    Qr: () => false,
    I: { debug() {} },
    mc: cleanup,
    Fc() {},
    u5: (_name: string, fn: () => unknown) => fn(),
    a1() {},
    N9: () => 'dual',
    r2: () => ({}),
    gQe: () => false,
    c1: (_ctx: object, p: object) => {
      painted.push(p);
      return true;
    },
    Yde() {},
    Ic() {},
    yae() {},
    Zle() {},
    Wce() {},
    B9() {},
    Yue: () => 'rendered',
    document: { dispatchEvent() {} },
    CustomEvent: class {},
    ei: 'paragraph',
    _a: () => ({ started: false }),
  };
  const context = vm.createContext(ports);
  vm.runInContext(['rce', 'G3', 'nge'].map((name) => functions.get(name)!).join(';'), context);
  const register = vm.runInContext('rce', context) as (
    paragraph: object,
    check: () => boolean,
  ) => void;
  register(paragraph, () => f.guard.check(ctx));
  const receive = vm.runInContext('nge', context) as (...args: unknown[]) => void;
  receive(null, { text: '译文' }, { id: '1' }, paragraph, ctx, 'dual');
  expect(queued).toHaveLength(1);
  if (retired) f.guard.retire();
  queued[0].execute();
  expect(painted).toHaveLength(retired ? 0 : 1);
  expect(cleanup).toHaveBeenCalledTimes(retired ? 0 : 1);
});

it('HR-R4 原OQe/MO非请求初始化可以完成且不能凭空获得悬停票据', () => {
  const f = fixture(),
    functions = pinnedFunctions();
  const sourceContext = {
    mouseHoverTranslationService: 'google',
    rule: {},
    state: {},
    config: { translationServices: {} },
  };
  const ports = {
    __aibrowseHover: f.guard,
    ze: undefined,
    Mn: { createEngine: () => 1 },
    ol: () => 'id',
    iC() {},
    window: { location: { href: 'https://example.test/' }, switchTranslateState: undefined },
    $9() {},
    qd() {},
    kO() {},
    $s: () => null,
    wc: () => false,
  };
  const context = vm.createContext(ports);
  vm.runInContext(functions.get('MO')! + ';' + functions.get('OQe')!, context);
  const initialize = vm.runInContext('OQe', context) as (ctx: object) => void;
  expect(() => initialize(sourceContext)).not.toThrow();
  const engine = vm.runInContext('ze', context) as { ctx: object };
  expect(f.guard.check(engine.ctx)).toBe(false);
  expect(f.transport.begin).not.toHaveBeenCalled();
  const owned = f.start(sourceContext);
  f.guard.retire();
  const inherited = vm.runInContext('MO', context) as (engine: object, ctx: object) => object;
  expect(() => inherited({}, owned)).toThrow('已失效');
});

it.each(['text', 'ancestor', 'new-content'])('独立反例：%s变化撤销原capture/操作', (kind) => {
  const f = fixture(),
    ctx = f.start();
  if (kind === 'text') f.mutation(f.original, [], [], 'characterData');
  else if (kind === 'ancestor') f.mutation(f.doc, [f.container]);
  else f.container.appendChild(new f.ModelNode());
  expect(f.guard.check(ctx)).toBe(false);
});

it('旧事件捕获不能借后继目标；私有继承是唯一ctx转移通道', () => {
  const f = fixture(),
    old = f.guard.capture(f.event(), {})!;
  const second = new f.ModelNode();
  second.parent = f.doc;
  f.doc.nodes.push(second);
  f.event(second, 41);
  expect(f.guard.begin(old, second as unknown as Element)).toBeNull();
  const ctx = f.start(),
    clone = { ...ctx };
  expect(f.guard.check(clone)).toBe(false);
  f.guard.inherit(ctx, clone);
  expect(f.guard.check(clone)).toBe(true);
});

it('HR-R2 同元素微移累计触发新操作时必须取消旧主通道', async () => {
  const f = fixture(),
    first = f.start();
  await f.guard.prepare(first, 'zh-CN');
  // The original Qw throttle compares with its last invocation; the guard sees all intermediate moves.
  f.event(f.container, 41);
  f.event(f.container, 42);
  f.event(f.container, 43);
  const next = f.guard.capture(f.event(f.container, 44), {})!;
  const second = f.guard.begin(next, f.container as unknown as Element)!;
  expect(second).not.toBeNull();
  expect(f.guard.check(first)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledWith({ operationId: 'hover-1', generation: 1 });
});

it('后继操作已提交后，较旧同epoch capture不能反向覆盖', () => {
  const f = fixture();
  const older = f.guard.capture(f.event(f.container, 40), {})!;
  const later = f.guard.capture(f.event(f.container, 41), {})!;
  const accepted = f.guard.begin(later, f.container as unknown as Element)!;
  expect(f.guard.begin(older, f.container as unknown as Element)).toBeNull();
  expect(f.guard.admit(older)).toBe(false);
  expect(f.guard.check(accepted)).toBe(true);
});

it('过期捕获与更换目标语种均不能产生后继请求', async () => {
  vi.useFakeTimers();
  const f = fixture(),
    capture = f.guard.capture(f.event(), {})!;
  vi.advanceTimersByTime(30001);
  expect(f.guard.begin(capture, f.container as unknown as Element)).toBeNull();
  const ctx = f.start();
  await f.guard.prepare(ctx, 'zh-CN');
  await expect(f.guard.prepare(ctx, 'en')).rejects.toThrow('已失效');
  expect(f.transport.begin).toHaveBeenCalledTimes(1);
});

it('独立main实际runtime：跨用途混用拒绝，悬停取消不归还4物理槽', async () => {
  const sender = {} as WebContents,
    frame = {} as WebFrameMain,
    controller = new AbortController();
  const binding: UserDocumentBinding = {
    identity: {
      tabId: 'review',
      webContentsId: 1,
      generation: 1,
      navigationSerial: 1,
      loadSerial: 1,
    },
    webContents: sender,
    mainFrame: frame,
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
    release() {},
  };
  const leases = new DocumentLeases({ observeUserDocument: () => binding });
  const nonce = 'a'.repeat(32),
    challenge = leases.prepare('review')!;
  const lease = leases.acquire(challenge.id, nonce, sender, frame)!;
  const pending: Array<() => void> = [];
  const translate = vi.fn(
    () =>
      new Promise<unknown>((resolve) => pending.push(() => resolve([{ id: 'p', text: '译文' }]))),
  );
  const hover = new HoverTranslationSession({
    signal: controller.signal,
    service: 'bing',
    targetLanguage: 'zh-CN',
    isCurrent: () => true,
    supportsLanguage: () => true,
    resolveAdapter: async () => ({ translate }),
  });
  const runtime = new TranslationTextRuntime(leases);
  runtime.grant(lease, { translate }, undefined, hover);
  closes.push(() => {
    runtime.dispose();
    leases.dispose();
  });
  const event = { sender, senderFrame: frame },
    auth = { leaseId: lease.id, nonce };
  const grant = await runtime.beginHover(event, {
    ...auth,
    operationId: 'hover',
    requestedTargetLanguage: 'zh-CN',
  });
  const token = { operationId: 'hover', generation: grant!.generation };
  const payload = {
    ...auth,
    requestId: 'r',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p', text: 'review' }],
  };
  expect(
    (await runtime.translate(event, { ...payload, hoverOperation: token, inputOperation: token }))
      .ok,
  ).toBe(false);
  expect(translate).not.toHaveBeenCalled();
  const work = Array.from({ length: 4 }, (_, index) =>
    runtime.translate(event, { ...payload, requestId: 'r' + index, hoverOperation: token }),
  );
  await Promise.resolve();
  expect(translate).toHaveBeenCalledTimes(4);
  expect(runtime.cancelHover(event, { ...auth, ...token })).toBe(true);
  expect((await Promise.all(work)).every((reply) => !reply.ok && reply.code === 'cancelled')).toBe(
    true,
  );
  expect(await runtime.translate(event, { ...payload, requestId: 'page-blocked' })).toEqual({
    ok: false,
    code: 'budget',
  });
  for (const done of pending) done();
  await new Promise((resolve) => setImmediate(resolve));
  const page = runtime.translate(event, { ...payload, requestId: 'page-after-settle' });
  await Promise.resolve();
  expect(translate).toHaveBeenCalledTimes(5);
  pending.at(-1)!();
  expect((await page).ok).toBe(true);
});

it('悬停schema拒绝purpose混入与数组getter，且访问器零执行', () => {
  const protocol = createTranslationHoverProtocol(),
    getter = vi.fn(() => 'zh-CN');
  expect(
    protocol.parseBegin({ operationId: 'h', requestedTargetLanguage: 'zh-CN', purpose: 'input' }),
  ).toBeNull();
  const targets = ['zh-CN'];
  Object.defineProperty(targets, '0', { get: getter, enumerable: true });
  expect(
    protocol.parseGrant({
      operationId: 'h',
      generation: 1,
      service: 'bing',
      targetLanguages: targets,
    }),
  ).toBeNull();
  expect(getter).not.toHaveBeenCalled();
});

it('相同id不能跨用途字段扩权，退役路由与错误目标零adapter', async () => {
  const controller = new AbortController(),
    resolveAdapter = vi.fn(async () => ({ translate: async () => [] }));
  let current = true;
  const session = new HoverTranslationSession({
    signal: controller.signal,
    service: 'bing',
    targetLanguage: 'zh-CN',
    isCurrent: () => current,
    supportsLanguage: () => true,
    resolveAdapter,
  });
  closes.push(() => session.dispose());
  expect(await session.begin({ operationId: 'h', requestedTargetLanguage: 'en' })).toBeNull();
  expect(
    await session.begin({ operationId: 'h', requestedTargetLanguage: 'zh-CN', inputOperation: {} }),
  ).toBeNull();
  expect(resolveAdapter).not.toHaveBeenCalled();
  const grant = await session.begin({ operationId: 'h', requestedTargetLanguage: 'zh-CN' });
  expect(grant).not.toBeNull();
  const token = { operationId: 'h', generation: grant!.generation };
  expect(session.resolve(token, 'en')).toBeNull();
  current = false;
  expect(session.resolve(token, 'zh-CN')).toBeNull();
  current = true;
  expect(session.resolve(token, 'zh-CN')).toBeNull();
});

import { afterEach, expect, it, vi } from 'vitest';
import {
  createClientHoverGuard,
  type ClientHoverTransport,
} from '../../src/main/translation/client-hover-guard';

afterEach(() => vi.unstubAllGlobals());

// The trust and DOM ports are models; this suite makes no native-input claim.
function fixture() {
  const listeners = new Map<string, EventListener>();
  class ModelNode {
    parent: ModelNode | null = null;
    nodes: ModelNode[] = [];
    text: string | null = null;
    className = '';
    get parentNode() {
      return this.parent;
    }
    get ownerDocument() {
      return document;
    }
    get isConnected(): boolean {
      return this === document || this.parent?.isConnected === true;
    }
    get nodeType() {
      return this.text === null ? 1 : 3;
    }
    get nodeValue() {
      return this.text;
    }
    get childNodes() {
      return this.nodes;
    }
    addEventListener(name: string, listener: EventListener) {
      listeners.set(name, listener);
    }
    removeEventListener(name: string) {
      listeners.delete(name);
    }
    append(child: ModelNode) {
      child.parent = this;
      this.nodes.push(child);
    }
    removeChild(child: ModelNode) {
      const index = this.nodes.indexOf(child);
      if (index < 0) throw Error('节点不存在');
      this.nodes.splice(index, 1);
      child.parent = null;
      return child;
    }
  }
  const document = new ModelNode(),
    body = new ModelNode(),
    paragraph = new ModelNode(),
    text = new ModelNode(),
    focus = new ModelNode();
  document.append(body);
  body.append(paragraph);
  paragraph.append(text);
  body.append(focus);
  text.text = 'Original paragraph';
  let records: MutationRecord[] = [];
  vi.stubGlobal('Node', ModelNode);
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe() {}
      disconnect() {}
      takeRecords() {
        const batch = records;
        records = [];
        return batch;
      }
    },
  );
  const trusted = new WeakSet<object>(),
    generated = new Set<ModelNode>();
  const transport: ClientHoverTransport = {
    begin: vi.fn(async (input) => ({
      operationId: input.operationId,
      generation: 7,
      service: 'google',
      targetLanguages: ['zh-CN'],
    })),
    fetch: vi.fn(async () => ({ text: '译文' })),
    cancel: vi.fn(async () => true),
  };
  const guard = createClientHoverGuard({
    document: document as unknown as Document,
    life: { isActive: () => true },
    isTrustedInput: (event) => !!event && trusted.has(event as object),
    transport,
    inspectOriginal: (node) => ({
      excluded: generated.has(node as unknown as ModelNode),
      replacement: false,
      text: (node as unknown as ModelNode).text,
    }),
  });
  const dispatch = <T extends { type: string }>(value: T, allowed = true): Event => {
    if (allowed) trusted.add(value);
    const event = value as unknown as Event;
    listeners.get(value.type)?.(event);
    return event;
  };
  const pointer = (x = 100, y = 80, target = paragraph, type = 'mousemove', allowed = true) =>
    dispatch({ type, target, clientX: x, clientY: y }, allowed);
  const key = (type = 'keyup', target = body, allowed = true) =>
    dispatch({ type, target, key: 'Alt' }, allowed);
  const start = (focusTarget = body) => {
    pointer();
    key('keydown', focusTarget);
    const capture = guard.capture(key('keyup', focusTarget), {});
    expect(capture).not.toBeNull();
    const owner = guard.begin(capture!, paragraph as unknown as Element);
    expect(owner).not.toBeNull();
    return owner!;
  };
  const loading = (owner: object) => {
    const node = new ModelNode();
    node.className = 'immersive-translate-loading';
    guard.trackLoading(owner, node as unknown as Node);
    generated.add(node);
    paragraph.append(node);
    return node;
  };
  return {
    guard,
    transport,
    dispatch,
    pointer,
    key,
    start,
    loading,
    body,
    paragraph,
    focus,
    text,
    ModelNode,
    aba: () => {
      records.push({
        type: 'childList',
        target: body,
        removedNodes: [paragraph],
        addedNodes: [paragraph],
      } as unknown as MutationRecord);
    },
  };
}

it.each(['body', 'paragraph', 'focus'] as const)(
  '独立键盘取消：键盘焦点为%s时首个大幅move取消一次，保留同class网页节点',
  async (focusTarget) => {
    const f = fixture(),
      owner = f.start(f[focusTarget]);
    await f.guard.prepare(owner, 'zh-CN');
    const loader = f.loading(owner),
      site = new f.ModelNode();
    site.className = loader.className;
    f.paragraph.append(site);
    f.pointer(10, 10, f.body);
    expect(f.guard.check(owner)).toBe(false);
    expect(f.transport.cancel).toHaveBeenCalledExactlyOnceWith({
      operationId: 'hover-1',
      generation: 7,
    });
    expect(loader.parent).toBeNull();
    expect(site.parent).toBe(f.paragraph);
    expect(f.paragraph.nodes).toEqual([f.text, site]);
    f.pointer(700, 200, f.body);
    f.key('keydown');
    f.guard.retire();
    f.guard.dispose();
    f.guard.dispose();
    expect(f.transport.cancel).toHaveBeenCalledTimes(1);
  },
);

it('独立键盘取消：指针坐标相同但目标离开仍在首次move退役', () => {
  const f = fixture(),
    owner = f.start();
  f.pointer(100, 80, f.body);
  expect(f.guard.check(owner)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledTimes(1);
});

it('独立键盘取消：同target键盘后的首个大幅move按真实pointer坐标退役', () => {
  const f = fixture(),
    owner = f.start(f.paragraph);
  f.pointer(104, 80);
  expect(f.guard.check(owner)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledTimes(1);
});

it('独立键盘取消：不读取键盘坐标getter，保留私有pointer与精确3px门', () => {
  const f = fixture();
  f.pointer();
  const event = f.dispatch({
    type: 'keyup',
    target: f.body,
    get clientX(): number {
      throw Error('不得读取键盘clientX');
    },
    get clientY(): number {
      throw Error('不得读取键盘clientY');
    },
  });
  const captured = f.guard.capture(event, {})!;
  expect(f.guard.point(captured)).toEqual({ x: 100, y: 80 });
  const owner = f.guard.begin(captured, f.paragraph as unknown as Element)!;
  f.pointer(101, 82);
  expect(f.guard.check(owner)).toBe(true);
  f.pointer(102, 85);
  expect(f.guard.check(owner)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledTimes(1);
});

it('独立键盘取消：连续小步保持旧阈值语义，新begin单调撤销旧操作', async () => {
  const f = fixture(),
    owner = f.start();
  await f.guard.prepare(owner, 'zh-CN');
  const older = f.guard.capture(f.pointer(103), {})!;
  f.pointer(106);
  const latest = f.guard.capture(f.pointer(109), {})!;
  expect(f.guard.check(owner)).toBe(true);
  expect(f.transport.cancel).not.toHaveBeenCalled();
  const next = f.guard.begin(latest, f.paragraph as unknown as Element)!;
  expect(f.guard.check(next)).toBe(true);
  expect(f.guard.begin(older, f.paragraph as unknown as Element)).toBeNull();
  expect(f.transport.cancel).toHaveBeenCalledTimes(1);
});

it('独立键盘取消：mousedown建立新pointer基准，键盘焦点不会替换它', () => {
  const f = fixture();
  f.pointer(400, 240, f.paragraph, 'mousedown');
  const captured = f.guard.capture(f.key(), {})!;
  expect(f.guard.point(captured)).toEqual({ x: 400, y: 240 });
  const owner = f.guard.begin(captured, f.paragraph as unknown as Element)!;
  f.pointer(402, 241);
  expect(f.guard.check(owner)).toBe(true);
  f.pointer(403, 245);
  expect(f.guard.check(owner)).toBe(false);
});

it('独立键盘取消：伪键盘与伪move不污染当前会话或真实pointer基准', () => {
  const f = fixture(),
    owner = f.start();
  const forgedKey = f.key('keydown', f.focus, false),
    forgedMove = f.pointer(500, 500, f.body, 'mousemove', false);
  expect(f.guard.capture(forgedKey, {})).toBeNull();
  expect(f.guard.capture(forgedMove, {})).toBeNull();
  expect(f.guard.check(owner)).toBe(true);
  f.pointer(102, 81);
  expect(f.guard.check(owner)).toBe(true);
  f.pointer(106, 81);
  expect(f.guard.check(owner)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledTimes(1);
});

it('独立键盘取消：后继键盘仍推进epoch，旧事件与旧capture不能重新使用', () => {
  const f = fixture(),
    oldMove = f.pointer(),
    captured = f.guard.capture(oldMove, {})!;
  f.key('keydown');
  expect(f.guard.trusted(oldMove)).toBe(false);
  expect(f.guard.begin(captured, f.paragraph as unknown as Element)).toBeNull();
  const owner = f.guard.begin(f.guard.capture(f.key(), {})!, f.paragraph as unknown as Element)!;
  f.key('keydown');
  expect(f.guard.check(owner)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledTimes(1);
});

it('独立键盘取消：无pointer或NaN不发键盘票据，ABA不能借保留pointer复活', () => {
  const f = fixture();
  expect(f.guard.capture(f.key(), {})).toBeNull();
  const invalid = f.pointer(Number.NaN);
  expect(f.guard.capture(invalid, {})).toBeNull();
  expect(f.guard.capture(f.key(), {})).toBeNull();
  f.pointer();
  const captured = f.guard.capture(f.key(), {})!;
  f.aba();
  expect(f.guard.begin(captured, f.paragraph as unknown as Element)).toBeNull();
  expect(f.transport.begin).not.toHaveBeenCalled();
});

it('独立键盘取消：首move拒绝在途晚回复且不会清理新操作的loading', async () => {
  const f = fixture(),
    owner = f.start();
  await f.guard.prepare(owner, 'zh-CN');
  const oldLoading = f.loading(owner);
  let reply: (value: unknown) => void = () => {
    throw Error('请求未启动');
  };
  vi.mocked(f.transport.fetch).mockImplementation(
    () => new Promise((resolve) => (reply = resolve)),
  );
  const pending = f.guard.fetch(owner, {});
  await Promise.resolve();
  expect(f.transport.fetch).toHaveBeenCalledTimes(1);
  f.pointer(20, 10, f.body);
  expect(oldLoading.parent).toBeNull();
  const next = f.start();
  await f.guard.prepare(next, 'zh-CN');
  const nextLoading = f.loading(next);
  reply({ text: '旧结果' });
  await expect(pending).rejects.toThrow('已失效');
  expect(f.guard.check(next)).toBe(true);
  expect(nextLoading.parent).toBe(f.paragraph);
  expect(f.transport.cancel).toHaveBeenCalledExactlyOnceWith({
    operationId: 'hover-1',
    generation: 7,
  });
});

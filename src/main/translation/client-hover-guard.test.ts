import { afterEach, expect, it, vi } from 'vitest';
import { createClientHoverGuard, type ClientHoverTransport } from './client-hover-guard';
afterEach(() => vi.unstubAllGlobals());
// Model ports exercise identity and races; native event trust is a separate qualification.
function fixture() {
  const listeners = new Map<string, EventListener>();
  class ModelNode {
    parent: ModelNode | null = null;
    nodes: ModelNode[] = [];
    text: string | null = null;
    foreign: ModelNode | null = null;
    get parentNode() {
      return this.parent;
    }
    get ownerDocument() {
      return this.foreign ?? doc;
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
      return this === doc || !!this.parent?.isConnected;
    }
    addEventListener(name: string, listener: EventListener) {
      listeners.set(name, listener);
    }
    removeEventListener(name: string) {
      listeners.delete(name);
    }
    removeChild(child: ModelNode) {
      const index = this.nodes.indexOf(child);
      if (index < 0) throw Error('unknown child');
      this.nodes.splice(index, 1);
      child.parent = null;
      return child;
    }
  }
  const doc = new ModelNode(),
    element = new ModelNode(),
    text = new ModelNode();
  element.parent = doc;
  doc.nodes = [element];
  text.parent = element;
  element.nodes = [text];
  text.text = 'Original paragraph';
  let records: MutationRecord[] = [];
  class Observer {
    observe() {}
    disconnect() {}
    takeRecords() {
      const out = records;
      records = [];
      return out;
    }
  }
  vi.stubGlobal('Node', ModelNode);
  vi.stubGlobal('MutationObserver', Observer);
  const trusted = new WeakSet<object>();
  let active = true;
  const transport: ClientHoverTransport = {
    begin: vi.fn(async (input) => ({
      operationId: input.operationId,
      generation: 1,
      service: 'custom1',
      targetLanguages: ['zh-CN'],
    })),
    fetch: vi.fn(async () => ({ text: '译文' })),
    cancel: vi.fn(async () => true),
  };
  let excluded = false,
    projection: string | null = null;
  const originals = new Map<ModelNode, string>(),
    detached = new Map<ModelNode, ModelNode>(),
    generated = new Set<ModelNode>();
  const guard = createClientHoverGuard({
    document: doc as unknown as Document,
    life: { isActive: () => active },
    isTrustedInput: (event) => !!event && trusted.has(event as object),
    transport,
    inspectOriginal: (node) => ({
      excluded: excluded || generated.has(node as unknown as ModelNode),
      text:
        originals.get(node as unknown as ModelNode) ??
        projection ??
        (node as unknown as ModelNode).text,
      replacement: false,
    }),
    inspectDetachedOriginal: (node) =>
      (detached.get(node as unknown as ModelNode) ?? null) as Node | null,
    ownsRenderedText: (node, expected) => originals.get(node as unknown as ModelNode) === expected,
  });
  const event = (type = 'mousemove', target = element, x = 10, isTrusted = true) => {
    const e = {
      type,
      target,
      ...(type === 'mousemove' || type === 'mousedown' ? { clientX: x, clientY: 0 } : {}),
    } as unknown as Event;
    if (isTrusted) trusted.add(e);
    listeners.get(type)?.(e);
    return e;
  };
  const begin = () => {
    const captured = guard.capture(event(), {});
    return captured && guard.begin(captured, element as unknown as Element);
  };
  return {
    guard,
    transport,
    event,
    begin,
    element,
    text,
    doc,
    ModelNode,
    originals,
    detached,
    generated,
    stop: () => {
      active = false;
    },
    exclude: () => {
      excluded = true;
    },
    project: (v: string) => {
      projection = v;
    },
    mutate: (
      target: ModelNode,
      removed: ModelNode[] = [],
      type = 'childList',
      added: ModelNode[] = [],
    ) => {
      records.push({
        type,
        target,
        removedNodes: removed,
        addedNodes: added,
      } as unknown as MutationRecord);
    },
  };
}
it('伪事件、未记录原事件与伪ctx不能取得悬停票据', () => {
  const f = fixture();
  expect(f.guard.capture(f.event('mousemove', f.element, 10, false), {})).toBeNull();
  expect(f.guard.begin({}, f.element as unknown as Element)).toBeNull();
  expect(f.guard.check({ usageScene: 'mouse_hover' })).toBe(false);
});
it('快速修饰键捕获冻结原鼠标坐标，不依赖延迟mousemove或键盘target', () => {
  const f = fixture(),
    move = f.event('mousemove', f.element, 280);
  f.event('keydown', f.doc);
  const captured = f.guard.capture(f.event('keyup', f.doc), {})!;
  expect(f.guard.trusted(move)).toBe(false);
  expect(f.guard.point(captured)).toEqual({ x: 280, y: 0 });
  const copy = f.guard.point(captured)!;
  copy.x = 900;
  expect(f.guard.point(captured)).toEqual({ x: 280, y: 0 });
  const owner = f.guard.begin(captured, f.element as unknown as Element)!;
  expect(f.guard.point(owner)).toEqual({ x: 280, y: 0 });
  f.event('mousemove', f.element, 320);
  expect(f.guard.point(owner)).toBeNull();
});
it('真实键盘事件不擦鼠标基准；移到键盘target的首个move立即撤销并清理精确loading', async () => {
  const f = fixture();
  f.event('mousemove', f.element, 280);
  const down = f.event('keydown', f.doc),
    up = f.event('keyup', f.doc);
  expect('clientX' in down).toBe(false);
  expect('clientY' in up).toBe(false);
  const captured = f.guard.capture(up, {})!;
  const owner = f.guard.begin(captured, f.element as unknown as Element)!;
  await f.guard.prepare(owner, 'zh-CN');
  const loading = new f.ModelNode();
  f.guard.trackLoading(owner, loading as unknown as Node);
  f.generated.add(loading);
  loading.parent = f.element;
  f.element.nodes.push(loading);
  f.event('mousemove', f.doc, 10);
  expect(f.guard.check(owner)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledTimes(1);
  expect(loading.parent).toBeNull();
  expect(f.element.nodes).toEqual([f.text]);
});
it('键盘不重置同target小步基准，移动阈值和新键盘epoch继续生效', () => {
  const f = fixture();
  f.event('mousemove', f.element, 280);
  f.event('keydown', f.doc);
  const owner = f.guard.begin(
    f.guard.capture(f.event('keyup', f.doc), {})!,
    f.element as unknown as Element,
  )!;
  f.event('mousemove', f.element, 282);
  expect(f.guard.check(owner)).toBe(true);
  expect(f.transport.cancel).not.toHaveBeenCalled();
  f.event('mousemove', f.element, 286);
  expect(f.guard.check(owner)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledTimes(1);
  const next = f.guard.begin(
    f.guard.capture(f.event('keyup', f.doc), {})!,
    f.element as unknown as Element,
  )!;
  expect(f.guard.check(next)).toBe(true);
  f.event('keydown', f.doc);
  expect(f.guard.check(next)).toBe(false);
  expect(f.transport.cancel).toHaveBeenCalledTimes(2);
});
it('坐标只属于同一可信capture；hold可用而无鼠标、无效坐标、伪owner和ABA拒绝', () => {
  const f = fixture();
  expect(f.guard.capture(f.event('keydown', f.doc), {})).toBeNull();
  expect(f.guard.point({})).toBeNull();
  expect(f.guard.capture(f.event('mousemove', f.element, Number.NaN), {})).toBeNull();
  const hold = f.guard.capture(f.event('mousedown', f.element, 90), {})!;
  expect(f.guard.point(hold)).toEqual({ x: 90, y: 0 });
  f.mutate(f.doc, [f.element]);
  expect(f.guard.point(hold)).toBeNull();
});
it('新移动使旧timer捕获与旧reply失效', async () => {
  const f = fixture(),
    old = f.event(),
    captured = f.guard.capture(old, {});
  f.event('mousemove', f.element, 80);
  expect(f.guard.begin(captured!, f.element as unknown as Element)).toBeNull();
  const ctx = f.begin()!;
  await f.guard.prepare(ctx, 'zh-CN');
  let release!: (v: unknown) => void;
  vi.mocked(f.transport.fetch).mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const pending = f.guard.fetch(ctx, {});
  await Promise.resolve();
  f.event('mousemove', f.element, 90);
  release({ text: 'old' });
  await expect(pending).rejects.toThrow('已失效');
});
it('真实捕获可跨有界hold但不能被重复消费', async () => {
  const f = fixture(),
    e = f.event('mousedown'),
    capture = f.guard.capture(e, {});
  expect(f.guard.capture(e, {})).toBeNull();
  const ctx = f.guard.begin(capture!, f.element as unknown as Element)!;
  await f.guard.prepare(ctx, 'zh-CN');
  expect(await f.guard.fetch(ctx, {})).toEqual({ text: '译文' });
  expect(f.transport.begin).toHaveBeenCalledWith({
    operationId: 'hover-1',
    purpose: 'hover',
    requestedTargetLanguage: 'zh-CN',
  });
});
it('移除重插ABA在begin前后均不能复活身份', () => {
  const f = fixture(),
    c = f.guard.capture(f.event(), {})!;
  f.mutate(f.doc, [f.element]);
  expect(f.guard.begin(c, f.element as unknown as Element)).toBeNull();
  const ctx = f.begin()!;
  f.mutate(f.doc, [f.element]);
  expect(f.guard.check(ctx)).toBe(false);
});
it('同值文本ABA与重新挂载后原ctx失效', () => {
  const f = fixture(),
    ctx = f.begin()!;
  f.mutate(f.text, [], 'characterData');
  expect(f.guard.check(ctx)).toBe(false);
});
it('移动节点、退役、关闭、实例失效均拒绝晚结果', () => {
  for (const action of ['move', 'retire', 'dispose', 'stop']) {
    const f = fixture(),
      ctx = f.begin()!;
    if (action === 'move') f.element.parent = null;
    else if (action === 'stop') f.stop();
    else f.guard[action as 'retire' | 'dispose']();
    expect(f.guard.check(ctx)).toBe(false);
  }
});
it('原文账本排除节点及未还原译文不可再次翻译', () => {
  const f = fixture();
  f.exclude();
  expect(f.begin()).toBeNull();
  const g = fixture();
  g.project('other original');
  expect(g.begin()).toBeNull();
});
it('ctx克隆只有私有继承才能携带权限', async () => {
  const f = fixture(),
    ctx = f.begin()!,
    copy = { ...ctx };
  expect(f.guard.check(copy)).toBe(false);
  f.guard.inherit(ctx, copy);
  expect(f.guard.check(copy)).toBe(true);
  await f.guard.prepare(copy, 'zh-CN');
  await expect(f.guard.prepare(ctx, 'de')).rejects.toThrow('已失效');
});
it('延迟begin grant在新意图后必须取消且不供fetch', async () => {
  const f = fixture();
  let resolve!: (v: Awaited<ReturnType<ClientHoverTransport['begin']>>) => void;
  vi.mocked(f.transport.begin).mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const ctx = f.begin()!,
    pending = f.guard.prepare(ctx, 'zh-CN');
  f.guard.retire();
  resolve({
    operationId: 'hover-1',
    generation: 2,
    service: 'custom1',
    targetLanguages: ['zh-CN'],
  });
  await expect(pending).rejects.toThrow('已失效');
  expect(f.transport.cancel).toHaveBeenCalledWith({ operationId: 'hover-1', generation: 2 });
  expect(f.transport.fetch).not.toHaveBeenCalled();
});
it('同次多段的原账本Text渲染保持后续段，而网页同值写入撤销', async () => {
  const f = fixture(),
    second = new f.ModelNode();
  second.text = 'second';
  second.parent = f.element;
  f.element.nodes.push(second);
  const ctx = f.begin()!;
  await f.guard.prepare(ctx, 'zh-CN');
  f.originals.set(f.text, f.text.text!);
  f.text.text = '第一段译文';
  f.mutate(f.text, [], 'characterData');
  expect(f.guard.check(ctx)).toBe(true);
  expect(await f.guard.fetch(ctx, { paragraph: 'second' })).toEqual({ text: '译文' });
  f.originals.delete(f.text);
  f.mutate(f.text, [], 'characterData');
  expect(f.guard.check(ctx)).toBe(false);
});
it('仅译文原结构oracle允许首段离树但目标ABA退役整个操作', async () => {
  const f = fixture(),
    ctx = f.begin()!;
  await f.guard.prepare(ctx, 'zh-CN');
  const target = new f.ModelNode();
  target.parent = f.element;
  f.generated.add(target);
  f.element.nodes = [target];
  f.text.parent = null;
  f.detached.set(f.text, target);
  f.mutate(f.element, [f.text]);
  expect(f.guard.check(ctx)).toBe(true);
  expect(await f.guard.fetch(ctx, { paragraph: 'second' })).toEqual({ text: '译文' });
  f.mutate(f.element, [target]);
  expect(f.guard.check(ctx)).toBe(false);
});
it('真实modifier捕获最近原鼠标节点，不把键盘焦点body当段落', () => {
  const f = fixture();
  f.event();
  const key = f.event('keyup', f.doc);
  const capture = f.guard.capture(key, {});
  expect(capture).not.toBeNull();
  expect(f.guard.begin(capture!, f.element as unknown as Element)).not.toBeNull();
});
it('外部frame目标及伪generated新增内容不能借用票据', () => {
  const f = fixture();
  f.element.foreign = new f.ModelNode();
  expect(f.begin()).toBeNull();
  const g = fixture(),
    ctx = g.begin()!,
    forged = new g.ModelNode();
  forged.text = 'injected';
  forged.parent = g.element;
  g.element.nodes.push(forged);
  Object.assign(forged, { className: 'immersive-translate-target-wrapper' });
  g.mutate(g.element, [], 'childList', [forged]);
  expect(g.guard.check(ctx)).toBe(false);
});
it('受控同字节写入保留操作，网页同字节ABA撤销', () => {
  const f = fixture(),
    ctx = f.begin()!;
  f.originals.set(f.text, f.text.text!);
  f.mutate(f.text, [], 'characterData');
  expect(f.guard.check(ctx)).toBe(true);
  f.originals.delete(f.text);
  f.mutate(f.text, [], 'characterData');
  expect(f.guard.check(ctx)).toBe(false);
});
it('小步鼠标移动的新操作取消旧main票据，倒序延迟capture不得覆盖新操作', async () => {
  const f = fixture();
  const first = f.guard.capture(f.event('mousemove', f.element, 40), {})!;
  const a = f.guard.begin(first, f.element as unknown as Element)!;
  await f.guard.prepare(a, 'zh-CN');
  const older = f.guard.capture(f.event('mousemove', f.element, 41), {})!;
  f.event('mousemove', f.element, 42);
  f.event('mousemove', f.element, 43);
  const newer = f.guard.capture(f.event('mousemove', f.element, 44), {})!;
  const b = f.guard.begin(newer, f.element as unknown as Element)!;
  expect(f.transport.cancel).toHaveBeenCalledExactlyOnceWith({
    operationId: 'hover-1',
    generation: 1,
  });
  expect(f.guard.check(a)).toBe(false);
  expect(f.guard.admit(older)).toBe(false);
  expect(f.guard.begin(older, f.element as unknown as Element)).toBeNull();
  expect(f.guard.check(b)).toBe(true);
  await f.guard.prepare(b, 'zh-CN');
  expect(f.transport.begin).toHaveBeenCalledTimes(2);
  f.guard.dispose();
});
it('退役只移除本操作登记的新loading节点；同class网站节点保留且清理幂等', () => {
  const f = fixture(),
    ctx = f.begin()!;
  const loading = new f.ModelNode(),
    site = new f.ModelNode();
  Object.assign(loading, { className: 'loading' });
  Object.assign(site, { className: 'loading' });
  f.guard.trackLoading(ctx, loading as unknown as Node);
  for (const node of [loading, site]) {
    node.parent = f.element;
    f.element.nodes.push(node);
  }
  expect(() => f.guard.trackLoading(ctx, site as unknown as Node)).toThrow();
  f.guard.retire();
  f.guard.retire();
  expect(loading.parent).toBeNull();
  expect(site.parent).toBe(f.element);
  expect(f.element.nodes).toContain(f.text);
  expect(f.guard.hasOwner(ctx)).toBe(true);
  expect(f.guard.check(ctx)).toBe(false);
  expect(() => f.guard.inherit(ctx, {})).toThrow();
  f.guard.dispose();
});

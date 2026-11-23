import { afterEach, expect, it, vi } from 'vitest';
import { createClientInputGuard, type ClientInputTransport } from './client-input-guard';

afterEach(() => vi.unstubAllGlobals());
// Explicit DOM-brand and observer ports; this does not claim native Chromium qualification.
function shadowFixture() {
  class ModelNode extends EventTarget {
    parent: ModelNode | null = null;
    get parentNode() {
      return this.parent;
    }
    get isConnected(): boolean {
      return Object.is(this, doc) || !!this.parent?.isConnected;
    }
    get ownerDocument() {
      return doc;
    }
  }
  class ModelElement extends ModelNode {
    root: ModelShadow | null = null;
    get shadowRoot() {
      return this.root?.mode === 'open' ? this.root : null;
    }
  }
  class ModelDocument extends ModelNode {
    focused: ModelElement | null = null;
    get activeElement() {
      return this.focused;
    }
  }
  class ModelShadow extends ModelNode {
    focused: ModelElement | null = null;
    mode = 'open';
    constructor(readonly owner: ModelElement) {
      super();
    }
    get host() {
      return this.owner;
    }
    get activeElement() {
      return this.focused;
    }
    override get isConnected() {
      return this.owner.isConnected;
    }
  }
  class ModelInput extends ModelElement {
    data = 'abc';
    start = 0;
    end = 3;
    direction = 'forward';
    type = 'text';
    disabled = false;
    readOnly = false;
    autocomplete = '';
    isContentEditable = false;
    get value() {
      return this.data;
    }
    set value(value: string) {
      this.data = value;
    }
    get selectionStart() {
      return this.start;
    }
    get selectionEnd() {
      return this.end;
    }
    get selectionDirection() {
      return this.direction;
    }
    focus() {
      focus(this);
    }
  }
  class ModelEvent extends Event {
    route: EventTarget[] = [];
    override composedPath() {
      return this.route;
    }
  }
  const observers: ModelObserver[] = [];
  class ModelObserver {
    records: MutationRecord[] = [];
    disconnected = false;
    constructor() {
      observers.push(this);
    }
    observe() {}
    takeRecords() {
      return this.records.splice(0);
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  for (const [name, value] of Object.entries({
    Node: ModelNode,
    Element: ModelElement,
    HTMLElement: ModelElement,
    Document: ModelDocument,
    ShadowRoot: ModelShadow,
    HTMLInputElement: ModelInput,
    HTMLTextAreaElement: ModelInput,
    Event: ModelEvent,
    MutationObserver: ModelObserver,
  }))
    vi.stubGlobal(name, value);
  const doc = new ModelDocument();
  const outer = new ModelElement();
  outer.parent = doc;
  const first = new ModelShadow(outer);
  outer.root = first;
  const inner = new ModelElement();
  inner.parent = first;
  const second = new ModelShadow(inner);
  inner.root = second;
  const element = new ModelInput();
  element.parent = second;
  const bar = new ModelElement();
  bar.parent = doc;
  const button = new ModelElement();
  button.parent = bar;
  const external = new ModelInput();
  external.parent = doc;
  function focus(target: ModelElement) {
    let current: ModelNode = target;
    let candidate: ModelElement = target;
    for (;;) {
      const parent = current.parent;
      if (parent instanceof ModelShadow) {
        parent.focused = candidate;
        current = parent.host;
        candidate = parent.host;
      } else if (parent === doc) {
        doc.focused = candidate;
        return;
      } else if (parent) current = parent;
      else return;
    }
  }
  focus(element);
  const trusted = new WeakSet<object>();
  const begin = vi.fn(async (value: { operationId: string; requestedTargetLanguage: string }) => ({
    operationId: value.operationId,
    generation: 1,
    service: 'google',
    targetLanguages: [value.requestedTargetLanguage, 'en'],
  }));
  const cancel = vi.fn(async () => true);
  const guard = createClientInputGuard({
    document: doc as unknown as Document,
    life: { isActive: () => true },
    isTrustedInput: (event) => typeof event === 'object' && event !== null && trusted.has(event),
    transport: { begin, cancel, fetch: async () => 'translated' },
  });
  const event = (type: string, target: ModelNode, brand = true) => {
    const result = new ModelEvent(type);
    for (
      let node: ModelNode | null = target;
      node;
      node = node instanceof ModelShadow ? node.host : node.parent
    )
      result.route.push(node);
    if (brand) trusted.add(result);
    Object.defineProperty(result, 'target', { value: outer });
    return result;
  };
  const emit = (type: string, target: ModelNode, brand = true) => {
    const value = event(type, target, brand);
    doc.dispatchEvent(value);
    return value;
  };
  const start = () => {
    const result = guard.begin(event('keydown', element), {}, element as unknown as Element);
    if (result?.kind !== 'value') throw Error('shadow fixture start');
    return result.ctx;
  };
  const remove = (node: ModelNode) => {
    const record = { removedNodes: [node] } as unknown as MutationRecord;
    for (const observer of observers) observer.records.push(record);
  };
  const attachBar = (owner: object) => {
    guard.remember(owner);
    guard.bindBar(owner, bar as unknown as Element, [button as unknown as Element]);
    emit('pointerdown', button);
    emit('focusout', element);
    focus(button);
  };
  return {
    guard,
    element,
    outer,
    inner,
    first,
    second,
    bar,
    button,
    external,
    doc,
    observers,
    begin,
    cancel,
    start,
    event,
    emit,
    focus,
    remove,
    attachBar,
  };
}

it('open双层shadow原生焦点链与retargeted事件定位同一个leaf', async () => {
  const f = shadowFixture(),
    owner = f.start();
  await f.guard.prepare(owner, 'ja');
  expect(f.guard.check(owner)).toBe(true);
  f.emit('compositionstart', f.element);
  expect(f.guard.check(owner)).toBe(false);
});
it('焦点仍在输入时来自另一控件的真实事件不能新建输入票据', () => {
  const f = shadowFixture();
  expect(
    f.guard.begin(f.event('keydown', f.external), {}, f.element as unknown as Element),
  ).toBeNull();
});
it('真实Tab移入已注册控件保留收据，伪Tab不保留', () => {
  for (const trusted of [true, false]) {
    const f = shadowFixture(),
      owner = f.start();
    f.guard.remember(owner);
    f.guard.bindBar(owner, f.bar as unknown as Element, [f.button as unknown as Element]);
    const event = f.event('keydown', f.element, trusted);
    Object.defineProperty(event, 'key', { value: 'Tab' });
    f.doc.dispatchEvent(event);
    f.emit('focusout', f.element);
    f.focus(f.button);
    expect(f.guard.control(f.event('click', f.button), owner) !== null).toBe(trusted);
  }
});
it('拓扑采集超预算撤销现票且不再写回', () => {
  const f = shadowFixture(),
    owner = f.start();
  for (let i = 0; i < 2049; i++) f.remove(f.external);
  expect(f.guard.check(owner)).toBe(false);
});
it('同一个输入的多轮普通捕获不耗尽拓扑预算', () => {
  const f = shadowFixture();
  for (let i = 0; i < 520; i++)
    expect(
      f.guard.capture(f.event('input', f.element), {}, f.element as unknown as Element),
    ).not.toBeNull();
  expect(f.guard.check(f.start())).toBe(true);
});
it.each(['detach-reattach', 'host-replace', 'closed', 'focus-aba', 'edit-aba'])(
  'shadow写前拒绝%s',
  (change) => {
    const f = shadowFixture(),
      owner = f.start();
    if (change === 'detach-reattach') f.remove(f.outer);
    if (change === 'host-replace') f.remove(f.inner);
    if (change === 'closed') f.first.mode = 'closed';
    if (change === 'focus-aba') {
      f.emit('focusout', f.element);
      f.focus(f.external);
      f.focus(f.element);
    }
    if (change === 'edit-aba') {
      f.emit('input', f.element);
    }
    expect(f.guard.check(owner)).toBe(false);
  },
);
it('同步编辑重入的同host移除再插回由takeRecords拒绝', () => {
  const f = shadowFixture(),
    owner = f.start();
  expect(() => f.guard.step(owner, 'observe', () => f.remove(f.outer))).toThrow(
    '输入翻译操作已失效',
  );
});
it('owned控件移焦点后新建本地Undo票据且旧请求不可借票', async () => {
  const f = shadowFixture(),
    owner = f.start();
  await f.guard.prepare(owner, 'ja');
  f.attachBar(owner);
  const next = f.guard.control(f.event('click', f.button), owner)!;
  expect(next).not.toBeNull();
  expect(next).not.toBe(owner);
  expect(f.guard.check(owner)).toBe(false);
  f.guard.step(
    next,
    'replace',
    () => {
      f.element.value = 'restored';
    },
    'restored',
  );
  expect(f.begin).toHaveBeenCalledTimes(1);
  expect(f.element.value).toBe('restored');
});
it.each(['synthetic', 'edited', 'outside-focus', 'removed-host'])('owned控件拒绝%s', (change) => {
  const f = shadowFixture(),
    owner = f.start();
  f.attachBar(owner);
  if (change === 'edited') f.element.value = 'external';
  if (change === 'outside-focus') {
    f.focus(f.external);
    f.emit('focusin', f.external);
    f.focus(f.button);
  }
  if (change === 'removed-host') f.bar.parent = null;
  expect(f.guard.control(f.event('click', f.button, change !== 'synthetic'), owner)).toBeNull();
});
it('后一次控件票据撤前票；本次grant冻结fallback；dispose清理所有观察器', async () => {
  const f = shadowFixture(),
    owner = f.start();
  f.attachBar(owner);
  const first = f.guard.control(f.event('click', f.button), owner)!;
  const second = f.guard.control(f.event('click', f.button), owner)!;
  expect(f.guard.check(first)).toBe(false);
  await f.guard.prepare(second, 'ja');
  expect(f.guard.fallback(second, 'ja')).toBe('en');
  expect(f.guard.check(second)).toBe(true);
  f.guard.dispose();
  expect(f.observers.every((o) => o.disconnected)).toBe(true);
});
function fixture(commitTarget?: ClientInputTransport['commitTarget']) {
  class Control extends EventTarget {
    data = 'abc';
    start = 0;
    end = 3;
    direction = 'forward';
    type = 'text';
    disabled = false;
    readOnly = false;
    autocomplete = '';
    isConnected = true;
    isContentEditable = false;
    ownerDocument: unknown;
    get value() {
      return this.data;
    }
    set value(value: string) {
      this.data = value;
    }
    get selectionStart() {
      return this.start;
    }
    get selectionEnd() {
      return this.end;
    }
    get selectionDirection() {
      return this.direction;
    }
  }
  vi.stubGlobal('HTMLInputElement', Control);
  vi.stubGlobal('HTMLTextAreaElement', Control);
  vi.stubGlobal('HTMLElement', Control);
  const doc = new EventTarget() as EventTarget & { activeElement: Control | null };
  const element = new Control();
  element.ownerDocument = doc;
  doc.activeElement = element;
  let active = true;
  const trusted = new WeakSet<object>();
  const event = new Event('keydown');
  trusted.add(event);
  const begin = vi.fn(async (input: { operationId: string }) => ({
    operationId: input.operationId,
    generation: 1,
    service: 'google',
    targetLanguages: ['en'],
  }));
  const fetch = vi.fn(async () => 'translated');
  const cancel = vi.fn(async () => true);
  const guard = createClientInputGuard({
    document: doc as unknown as Document,
    life: { isActive: () => active, own() {} },
    isTrustedInput: (e) => typeof e === 'object' && e !== null && trusted.has(e),
    transport: { begin, fetch, cancel, commitTarget },
  });
  const start = (newEvent = false) => {
    const intent = newEvent ? new Event('keydown') : event;
    trusted.add(intent);
    const result = guard.begin(intent, {}, element as unknown as Element);
    if (result?.kind !== 'value') throw Error('fixture');
    return result.ctx;
  };
  return {
    guard,
    start,
    element,
    doc,
    event,
    begin,
    fetch,
    cancel,
    trust: (event: Event) => trusted.add(event),
    retire: () => {
      active = false;
    },
  };
}
it('目标提交携实际私有票据，旧owner或晚回执不能继续采用', async () => {
  const commit = vi.fn<NonNullable<ClientInputTransport['commitTarget']>>(async (input) => ({
    ...input,
    baseRevision: 1,
    previousRevision: 1,
    revision: 2,
  }));
  const f = fixture(commit),
    owner = f.start();
  expect(await f.guard.commitTarget(owner, 'en')).toBe(false);
  expect(commit).not.toHaveBeenCalled();
  await f.guard.prepare(owner, 'en');
  expect(await f.guard.commitTarget(owner, 'en')).toBe(true);
  expect(commit).toHaveBeenCalledExactlyOnceWith({
    operationId: 'input_1',
    generation: 1,
    targetLanguage: 'en',
  });
  let resolve!: (
    value: Awaited<ReturnType<NonNullable<ClientInputTransport['commitTarget']>>>,
  ) => void;
  commit.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const pending = f.guard.commitTarget(owner, 'en');
  f.element.data = '用户新编辑';
  resolve({
    operationId: 'input_1',
    generation: 1,
    targetLanguage: 'en',
    baseRevision: 1,
    previousRevision: 1,
    revision: 2,
  });
  expect(await pending).toBe(false);
  expect(await f.guard.commitTarget(owner, 'en')).toBe(false);
  expect(commit).toHaveBeenCalledTimes(2);
  f.guard.dispose();
});

it('保留原值编辑结果，私有身份传播且传输不携原值或DOM', async () => {
  const f = fixture(),
    owner = f.start(),
    translator = {};
  f.guard.inherit(owner, translator);
  await f.guard.prepare(owner, 'en');
  expect(await f.guard.fetch(translator, { fixed: true })).toBe('translated');
  expect(f.begin.mock.calls[0][0]).toEqual({
    operationId: 'input_1',
    purpose: 'input',
    requestedTargetLanguage: 'en',
  });
  f.guard.step(
    owner,
    'replace',
    () => {
      f.element.value = 'translated';
    },
    'translated',
  );
  expect(f.guard.check(owner)).toBe(true);
});
it.each(['edit', 'selection', 'focus', 'detach', 'retire'] as const)(
  '请求期间%s撤销旧写回',
  async (kind) => {
    const f = fixture(),
      owner = f.start();
    await f.guard.prepare(owner, 'en');
    if (kind === 'edit') f.element.value = 'new';
    if (kind === 'selection') f.element.start = 1;
    if (kind === 'focus') f.doc.activeElement = null;
    if (kind === 'detach') f.element.isConnected = false;
    if (kind === 'retire') f.retire();
    expect(f.guard.check(owner)).toBe(false);
    expect(() =>
      f.guard.step(
        owner,
        'replace',
        () => {
          f.element.value = 'bad';
        },
        'bad',
      ),
    ).toThrow();
  },
);
it('同步focus或beforeinput重入不能重新认可网页新值', () => {
  const f = fixture(),
    owner = f.start();
  expect(() =>
    f.guard.step(owner, 'select', () => {
      f.element.value = 'page reentry';
    }),
  ).toThrow();
  expect(f.element.value).toBe('page reentry');
  expect(f.guard.check(owner)).toBe(false);
});
it('新操作不把新身份借给旧实例，晚begin只撤旧操作', async () => {
  const f = fixture();
  let resolve!: (reply: {
    operationId: string;
    generation: number;
    service: string;
    targetLanguages: string[];
  }) => void;
  f.begin.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const old = f.start(),
    translator = {};
  f.guard.inherit(old, translator);
  const waiting = f.guard.prepare(old, 'en');
  const next = f.start(true);
  resolve({ operationId: 'input_1', generation: 1, service: 'google', targetLanguages: ['en'] });
  await expect(waiting).rejects.toThrow();
  await expect(f.guard.fetch(translator, {})).rejects.toThrow();
  expect(f.guard.check(next)).toBe(true);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.cancel).toHaveBeenCalledWith({ operationId: 'input_1', generation: 1 });
});
it('合成事件、敏感字段、IME与未资格CE不接通', () => {
  const f = fixture();
  expect(f.guard.begin(new Event('keydown'), {}, f.element as unknown as Element)).toBeNull();
  f.element.type = 'password';
  expect(() => f.start()).toThrow();
  f.element.type = 'email';
  expect(() => f.start()).toThrow();
  f.element.type = 'text';
  Object.defineProperty(f.event, 'isComposing', { value: true });
  expect(() => f.start()).toThrow();
});
it('请求开始后的compositionstart、生命退役与晚结果都不能恢复票据', async () => {
  const f = fixture(),
    owner = f.start();
  await f.guard.prepare(owner, 'en');
  let resolve!: (value: string) => void;
  f.fetch.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const pending = f.guard.fetch(owner, {});
  await Promise.resolve();
  const event = new Event('compositionstart');
  Object.defineProperty(event, 'target', { value: f.element });
  f.doc.dispatchEvent(event);
  resolve('late');
  await expect(pending).rejects.toThrow();
  expect(f.guard.check(owner)).toBe(false);
  f.guard.dispose();
  f.guard.dispose();
});
it('同一个延迟事件只能继续原快照，不能在编辑后获得新票据', () => {
  const f = fixture(),
    owner = f.start();
  expect(f.start()).toBe(owner);
  f.element.value = 'new';
  expect(() => f.start()).toThrow();
});
it('延迟capture不占配额，匹配意图后只能promote一次', async () => {
  const f = fixture();
  for (let i = 0; i < 520; i++) {
    const e = new Event('input');
    f.trust(e);
    expect(f.guard.capture(e, {}, f.element as unknown as Element)).not.toBeNull();
  }
  expect(f.begin).not.toHaveBeenCalled();
  const captured = f.guard.capture(f.event, {}, f.element as unknown as Element)!;
  expect(f.guard.has(captured)).toBe(false);
  expect(f.guard.promote(captured)).toBe(true);
  expect(f.guard.promote(captured)).toBe(false);
  await f.guard.prepare(captured, 'en');
  expect(f.begin.mock.calls[0][0]).toMatchObject({ operationId: 'input_1' });
  expect(f.guard.begin(f.event, {}, f.element as unknown as Element)).toBeNull();
});
it.each(['value', 'selection', 'trusted-aba', 'focus-aba', 'ime-end', 'retire'] as const)(
  '延迟capture遇%s不读新值补发',
  async (change) => {
    const f = fixture(),
      captured = f.guard.capture(f.event, {}, f.element as unknown as Element)!;
    const emit = (type: string) => {
      const event = new Event(type);
      Object.defineProperty(event, 'target', { value: f.element });
      f.trust(event);
      f.doc.dispatchEvent(event);
    };
    if (change === 'value') f.element.value = 'new';
    if (change === 'selection') f.element.start = 1;
    if (change === 'trusted-aba') {
      f.element.value = 'other';
      emit('input');
      f.element.value = 'abc';
    }
    if (change === 'focus-aba') {
      f.doc.activeElement = null;
      emit('focusout');
      f.doc.activeElement = f.element;
    }
    if (change === 'ime-end') {
      emit('compositionstart');
      emit('compositionend');
    }
    if (change === 'retire') f.retire();
    expect(f.guard.promote(captured)).toBe(false);
    expect(f.guard.promote(captured)).toBe(false);
    expect(f.begin).not.toHaveBeenCalled();
  },
);

import { afterEach, expect, it, vi } from 'vitest';
import { createClientInputGuard } from '../../src/main/translation/client-input-guard';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { patchClientInput } from '../../src/main/translation/client-input-patch';
import { assetHash } from '../../src/main/translation/client-assets';
import { CLIENT_LIFECYCLE_SHA } from '../../src/main/translation/client-lifecycle-plan';

afterEach(() => vi.unstubAllGlobals());

// Independent synthetic DOM ports. Trusted events are explicitly branded; no native claim.
function fixture() {
  class Tree extends EventTarget {
    parent: Tree | null = null;
    appendChild(node: Tree) {
      node.parent = this;
      return node;
    }
    get parentNode() {
      return this.parent;
    }
    get ownerDocument() {
      return document;
    }
    get isConnected(): boolean {
      return Object.is(this, document) || !!this.parent?.isConnected;
    }
  }
  class El extends Tree {
    root: Shadow | null = null;
    get shadowRoot() {
      return this.root?.mode === 'open' ? this.root : null;
    }
    focus() {
      focus(this);
    }
  }
  class Doc extends Tree {
    focused: El | null = null;
    defaultView = new EventTarget();
    get activeElement() {
      return this.focused;
    }
  }
  class Shadow extends Tree {
    mode = 'open';
    focused: El | null = null;
    constructor(readonly owner: El) {
      super();
    }
    get host() {
      return this.owner;
    }
    get activeElement() {
      return this.focused;
    }
    override get isConnected() {
      return this.host.isConnected;
    }
  }
  class Input extends El {
    data = 'original';
    start = 0;
    end = 8;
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
  }
  class RouteEvent extends Event {
    route: EventTarget[] = [];
    override composedPath() {
      return this.route;
    }
  }
  const observers: Observer[] = [];
  class Observer {
    root?: Node;
    records: MutationRecord[] = [];
    disconnect = vi.fn();
    constructor(readonly callback: MutationCallback) {
      observers.push(this);
    }
    observe(root: Node) {
      this.root = root;
    }
    takeRecords() {
      return this.records.splice(0);
    }
  }
  for (const [name, value] of Object.entries({
    Node: Tree,
    Element: El,
    HTMLElement: El,
    Document: Doc,
    ShadowRoot: Shadow,
    HTMLInputElement: Input,
    HTMLTextAreaElement: Input,
    Event: RouteEvent,
    MutationObserver: Observer,
  }))
    vi.stubGlobal(name, value);
  const document = new Doc();
  const outer = new El();
  outer.parent = document;
  const root = new Shadow(outer);
  outer.root = root;
  const inner = new El();
  inner.parent = root;
  const leaf = new Shadow(inner);
  inner.root = leaf;
  const input = new Input();
  input.parent = leaf;
  const bar = new El();
  bar.parent = document;
  const button = new El();
  button.parent = bar;
  const fakeBar = new El();
  fakeBar.parent = document;
  const fakeButton = new El();
  fakeButton.parent = fakeBar;
  const outside = new Input();
  outside.parent = document;
  function focus(target: El) {
    let current: Tree = target,
      active: El = target;
    for (;;) {
      const parent = current.parent;
      if (parent instanceof Shadow) {
        parent.focused = active;
        active = parent.host;
        current = parent.host;
      } else if (parent === document) {
        document.focused = active;
        return;
      } else if (parent) current = parent;
      else return;
    }
  }
  focus(input);
  const trust = new WeakSet<object>();
  const event = (type: string, target: Tree, trusted = true) => {
    const result = new RouteEvent(type);
    for (
      let node: Tree | null = target;
      node;
      node = node instanceof Shadow ? node.host : node.parent
    )
      result.route.push(node);
    Object.defineProperty(result, 'target', { value: outer });
    if (trusted) trust.add(result);
    return result;
  };
  const emit = (type: string, target = input as Tree, trusted = true, local = false) => {
    const result = event(type, target, trusted);
    (local ? leaf : document.defaultView).dispatchEvent(result);
    return result;
  };
  let active = true,
    cleanup = () => {};
  const begin = vi.fn(
    async (request: { operationId: string; requestedTargetLanguage: string }) => ({
      operationId: request.operationId,
      generation: 1,
      service: 'google',
      targetLanguages: [request.requestedTargetLanguage, 'en'],
    }),
  );
  const fetch = vi.fn(async () => 'translated');
  const cancel = vi.fn(async () => true);
  const roots = [document.defaultView, root, leaf];
  const adds = roots.map((target) => vi.spyOn(target, 'addEventListener'));
  const removes = roots.map((target) => vi.spyOn(target, 'removeEventListener'));
  const guard = createClientInputGuard({
    document: document as unknown as Document,
    life: {
      isActive: () => active,
      own: (fn) => {
        cleanup = fn;
      },
    },
    isTrustedInput: (value) => typeof value === 'object' && value !== null && trust.has(value),
    transport: { begin, fetch, cancel },
  });
  const asElement = (value: El) => value as unknown as Element;
  const start = () => {
    const admission = guard.begin(event('keydown', input), {}, asElement(input));
    if (admission?.kind !== 'value') throw Error('fixture admission');
    return admission.ctx;
  };
  const remember = (owner: object) => {
    guard.remember(owner);
    guard.bindBar(owner, asElement(bar), [asElement(button)]);
  };
  const moveToButton = () => {
    emit('pointerdown', button);
    emit('focusout');
    focus(button);
    emit('focusin', button);
  };
  const click = (owner: object, target = button, trusted = true) =>
    guard.control(event('click', target, trusted), owner);
  const translated = async () => {
    const owner = start();
    await guard.prepare(owner, 'ja');
    await guard.fetch(owner, {});
    guard.step(
      owner,
      'replace',
      () => {
        input.value = 'translated';
        input.end = 10;
      },
      'translated',
    );
    remember(owner);
    return owner;
  };
  const removed = (node: Tree) => {
    for (const observer of observers)
      observer.records.push({ removedNodes: [node] } as unknown as MutationRecord);
  };
  return {
    guard,
    document,
    input,
    outer,
    inner,
    root,
    leaf,
    bar,
    button,
    fakeBar,
    fakeButton,
    outside,
    observers,
    adds,
    removes,
    begin,
    fetch,
    cancel,
    start,
    remember,
    moveToButton,
    click,
    event,
    emit,
    focus,
    translated,
    removed,
    asElement,
    makeElement: () => new El(),
    cleanup: () => cleanup(),
    retire: () => {
      active = false;
    },
  };
}

it('全部窗口和open shadow监听器以相同callback/capture清理，observer也只释放一次', () => {
  const f = fixture();
  f.start();
  const expected = [
    'input',
    'beforeinput',
    'compositionstart',
    'compositionend',
    'focusout',
    'focusin',
    'pointerdown',
    'keydown',
  ];
  f.cleanup();
  f.cleanup();
  for (let index = 0; index < f.adds.length; index++) {
    expect(f.adds[index].mock.calls.map(([type]) => type)).toEqual(expected);
    expect(f.removes[index].mock.calls).toEqual(f.adds[index].mock.calls);
    expect(f.removes[index].mock.calls.every(([, , capture]) => capture === true)).toBe(true);
  }
  expect(f.observers).toHaveLength(3);
  expect(f.observers.every((observer) => observer.disconnect.mock.calls.length === 1)).toBe(true);
});

it.each(['forged-trust', 'forged-path', 'matching-fake-bar', 'wrong-node', 'moved-button'])(
  '私有控件身份拒绝%s且不调用Provider',
  async (kind) => {
    const f = fixture(),
      owner = await f.translated();
    let target = f.button;
    if (kind === 'matching-fake-bar' || kind === 'wrong-node') target = f.fakeButton;
    if (kind === 'moved-button') f.button.parent = f.fakeBar;
    const event = f.event('click', target, kind !== 'forged-trust');
    if (kind === 'forged-trust') Object.defineProperty(event, 'isTrusted', { value: true });
    if (kind === 'forged-path') {
      event.route = [f.fakeButton, f.fakeBar];
      Object.defineProperty(event, 'composedPath', { value: () => [f.button, f.bar] });
    }
    expect(f.guard.control(event, owner)).toBeNull();
    expect(f.input.value).toBe('translated');
    expect(f.begin).toHaveBeenCalledTimes(1);
    expect(f.fetch).toHaveBeenCalledTimes(1);
  },
);

it('成功Undo采用独立本地票据，仅恢复仍匹配收据的当前值', async () => {
  const f = fixture(),
    owner = await f.translated();
  f.moveToButton();
  const undo = f.click(owner)!;
  expect(undo).not.toBeNull();
  expect(undo).not.toBe(owner);
  expect(f.guard.check(owner)).toBe(false);
  f.guard.step(
    undo,
    'replace',
    () => {
      f.input.value = 'original';
    },
    'original',
  );
  expect(f.input.value).toBe('original');
  expect(f.begin).toHaveBeenCalledTimes(1);
  expect(f.fetch).toHaveBeenCalledTimes(1);
});

it.each([
  'changed-value',
  'selection',
  'input-aba',
  'focus-aba',
  'ime',
  'root-reparent',
  'host-aba',
  'retire',
  'dispose',
])('收据在%s后不允许Undo或新目标', async (kind) => {
  const f = fixture(),
    owner = await f.translated();
  if (kind === 'changed-value') f.input.value = 'user update';
  if (kind === 'selection') f.input.start = 1;
  if (kind === 'input-aba') {
    f.input.value = 'intermediate';
    f.emit('input', f.input, true, true);
    f.input.value = 'translated';
  }
  if (kind === 'focus-aba') {
    f.emit('focusout');
    f.focus(f.outside);
    f.emit('focusin', f.outside);
    f.focus(f.input);
  }
  if (kind === 'ime') {
    f.emit('compositionstart', f.input, true, true);
    f.emit('compositionend', f.input, true, true);
  }
  if (kind === 'root-reparent') {
    f.removed(f.input);
    f.input.parent = f.root;
    f.focus(f.input);
  }
  if (kind === 'host-aba') f.removed(f.outer);
  if (kind === 'retire') f.retire();
  if (kind === 'dispose') f.cleanup();
  expect(f.click(owner)).toBeNull();
  expect(f.begin).toHaveBeenCalledTimes(1);
  expect(f.fetch).toHaveBeenCalledTimes(1);
});

it.each(['beforeinput', 'compositionstart', 'input'])(
  '非composed的shadow %s事件仍撤销请求和收据',
  async (kind) => {
    const f = fixture(),
      owner = await f.translated();
    f.emit(kind, f.input, true, true);
    expect(f.guard.check(owner)).toBe(false);
    expect(f.click(owner)).toBeNull();
  },
);

it('真实控件点击仅消费一次，下一目标取得新授权且使用该授权的fallback', async () => {
  const f = fixture(),
    owner = await f.translated();
  f.moveToButton();
  const event = f.event('click', f.button),
    next = f.guard.control(event, owner)!;
  expect(next).not.toBeNull();
  expect(f.guard.control(event, owner)).toBeNull();
  await f.guard.prepare(next, 'fr');
  expect(f.guard.fallback(next, 'de')).toBe('en');
  expect(f.begin.mock.calls.map(([value]) => value)).toEqual([
    { operationId: 'input_1', purpose: 'input', requestedTargetLanguage: 'ja' },
    { operationId: 'input_2', purpose: 'input', requestedTargetLanguage: 'fr' },
  ]);
  await expect(f.guard.prepare(next, 'de')).rejects.toThrow();
  expect(f.begin).toHaveBeenCalledTimes(2);
});

it('旧owner不能将旧translator重绑新目标票据', async () => {
  const f = fixture(),
    owner = await f.translated(),
    translator = {};
  f.guard.inherit(owner, translator);
  const next = f.click(owner)!;
  expect(() => f.guard.inherit(next, translator)).toThrow();
  expect(() => f.guard.remember(owner)).toThrow();
  await expect(f.guard.fetch(translator, {})).rejects.toThrow();
  expect(f.guard.check(next)).toBe(true);
});

it('新快捷键操作退役旧收据，不因旧栏点击改变新票据', async () => {
  const f = fixture(),
    owner = await f.translated(),
    next = f.start();
  expect(f.click(owner)).toBeNull();
  expect(f.guard.check(next)).toBe(true);
});

it.each(['cancel', 'retire', 'dispose', 'new-control'])(
  'retarget网络在途%s后晚回复不能恢复写入',
  async (kind) => {
    const f = fixture(),
      owner = await f.translated(),
      next = f.click(owner)!;
    await f.guard.prepare(next, 'fr');
    let complete!: (value: string) => void;
    f.fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const pending = f.guard.fetch(next, {});
    await Promise.resolve();
    if (kind === 'cancel') f.guard.cancel(next);
    if (kind === 'retire') f.retire();
    if (kind === 'dispose') f.cleanup();
    if (kind === 'new-control') expect(f.click(owner)).not.toBeNull();
    complete('late');
    await expect(pending).rejects.toThrow();
    expect(f.guard.check(next)).toBe(false);
    expect(f.input.value).toBe('translated');
  },
);

it('control聚焦时同步网页编辑不能被作为新收据基线', async () => {
  const f = fixture(),
    owner = await f.translated();
  vi.spyOn(f.input, 'focus').mockImplementation(() => {
    f.input.value = 'reentry';
    f.focus(f.input);
  });
  expect(f.click(owner)).toBeNull();
  expect(f.input.value).toBe('reentry');
  expect(f.begin).toHaveBeenCalledTimes(1);
});

it('长路径、错误叶子与伪造activeElement均不能穿过原生链', () => {
  const f = fixture();
  const long = f.event('keydown', f.input);
  long.route = Array.from({ length: 161 }, () => f.input);
  expect(f.guard.begin(long, {}, f.asElement(f.input))).toBeNull();
  f.focus(f.outside);
  Object.defineProperty(f.document, 'activeElement', { value: f.outer });
  expect(f.guard.begin(f.event('keydown', f.input), {}, f.asElement(f.input))).toBeNull();
});

const originalSource = process.env.AIBROWSE_INPUT_GUARD_SOURCE;
it
  .skipIf(!originalSource)
  .each(['trusted', 'synthetic', 'retired', 'new-operation', 'edited', 'detached'])(
  'IC-R1：实际原VYe的%s点击仅在当前可信私有收据下展开且不消耗新票据',
  async (kind) => {
    const source = readFileSync(originalSource!, 'utf8');
    expect(assetHash(source)).toBe(CLIENT_LIFECYCLE_SHA);
    const tree = ts.createSourceFile(
      'patched.js',
      patchClientInput(source),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const matches: string[] = [];
    function visit(node: ts.Node) {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'VYe')
        matches.push(node.getText(tree));
      ts.forEachChild(node, visit);
    }
    visit(tree);
    expect(matches).toHaveLength(1);
    const f = fixture(),
      owner = await f.translated(),
      expand = vi.fn();
    const body = f.makeElement();
    body.parent = f.document;
    Object.assign(f.document, { body, createElement: () => f.makeElement() });
    // Use the actual function and guard. Remaining ports only provide layout, labels, and logging.
    const args = {
      ctx: owner,
      activeEle: f.input,
      selfWindow: { document: f.document },
      targetLang: 'ja',
    };
    Object.assign(owner, { config: { interfaceLanguage: 'zh-CN' } });
    const sandbox = vm.createContext({
      __aibrowseInput: f.guard,
      zO() {},
      jO() {},
      b2: null,
      nme: () => true,
      mu() {},
      Jge() {},
      V: 'immersive-translate',
      Tl: (key: string) => key,
      Yn: () => 'Japanese',
      Fs: args,
      gu: false,
      OO() {},
      HO: expand,
      lme() {},
      ume() {},
      requestAnimationFrame() {},
      BO() {},
      ame() {},
    });
    vm.runInContext(matches[0] + ';this.create=VYe;', sandbox);
    (sandbox.create as (value: object) => void)(args);
    const chip = sandbox.m1 as {
      host: ReturnType<typeof f.makeElement>;
      button: ReturnType<typeof f.makeElement>;
    };
    expect(chip.button.parent).toBe(chip.host);
    if (kind === 'retired') f.retire();
    if (kind === 'new-operation') f.start();
    if (kind === 'edited') f.input.value = 'user update';
    if (kind === 'detached') chip.host.parent = null;
    chip.button.dispatchEvent(f.event('click', chip.button, kind !== 'synthetic'));
    expect(expand).toHaveBeenCalledTimes(kind === 'trusted' ? 1 : 0);
    expect(f.begin).toHaveBeenCalledTimes(1);
    expect(f.fetch).toHaveBeenCalledTimes(1);
    if (kind === 'trusted') {
      // Opening a bar must not consume or cancel the existing translation ticket.
      expect(f.guard.check(owner)).toBe(true);
      expect(f.cancel).not.toHaveBeenCalled();
    }
  },
);

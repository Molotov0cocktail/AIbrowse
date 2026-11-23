import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createClientInputGuard } from '../../src/main/translation/client-input-guard';
import { patchClientInput } from '../../src/main/translation/client-input-patch';
import { assetHash } from '../../src/main/translation/client-assets';
import { CLIENT_LIFECYCLE_SHA } from '../../src/main/translation/client-lifecycle-plan';

afterEach(() => vi.unstubAllGlobals());
const originalInputSource = process.env.AIBROWSE_INPUT_GUARD_SOURCE;
function detectionFixture(platformBranch: boolean, language: 'auto' | 'en') {
  const source = readFileSync(originalInputSource!, 'utf8');
  expect(assetHash(source)).toBe(CLIENT_LIFECYCLE_SHA);
  const ast = ts.createSourceFile(
    'patched.js',
    patchClientInput(source),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const functions = new Map<string, string>();
  const names = ['__aibrowseInputDetect', 'Tt', 'yb', 'eNe', 'tNe', 'yKe', 'v9'];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
      expect(functions.has(node.name.text)).toBe(false);
      functions.set(node.name.text, node.getText(ast));
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  expect(functions.size).toBe(names.length);
  const debug = vi.fn(),
    PX = vi.fn(async () => 'auto'),
    Ee = vi.fn(async () => 'auto'),
    D0 = vi.fn(async () => [{ lang: 'fr' }]);
  const xG = vi.fn(() => language);
  const context = vm.createContext({
    I: { debug },
    PX,
    Ee,
    D0,
    xG,
    m0: () => 'auto',
    iL: () => false,
    Qe: () => platformBranch,
    ln: () => false,
    xr: () => 'auto',
    rG: [],
    document: { querySelector: () => ({}), body: {} },
    Oee: () =>
      'The private synthetic page contains a long sentence for local language classification.',
  });
  vm.runInContext([...functions.values()].join('\n'), context);
  return { context, debug, PX, Ee, D0, xG };
}

function fixture(withWindow = false) {
  class Control extends EventTarget {
    data = 'initial';
    start = 0;
    end = 7;
    direction = 'forward';
    type = 'text';
    disabled = false;
    readOnly = false;
    autocomplete = '';
    isConnected = true;
    isContentEditable = false;
    ownerDocument: unknown;
    tagName = 'INPUT';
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
  class Textarea extends Control {}
  for (const name of ['value', 'selectionStart', 'selectionEnd', 'selectionDirection'])
    Object.defineProperty(
      Textarea.prototype,
      name,
      Object.getOwnPropertyDescriptor(Control.prototype, name)!,
    );
  vi.stubGlobal('HTMLInputElement', Control);
  vi.stubGlobal('HTMLTextAreaElement', Textarea);
  vi.stubGlobal('HTMLElement', Control);
  const doc = new EventTarget() as EventTarget & {
    activeElement: Control | null;
    defaultView?: EventTarget;
  };
  const eventRoot = withWindow ? new EventTarget() : doc;
  if (withWindow) doc.defaultView = eventRoot;
  const remove = vi.spyOn(eventRoot, 'removeEventListener');
  const element = new Control();
  doc.activeElement = element;
  element.ownerDocument = doc;
  const trusted = new WeakSet<object>();
  let active = true;
  let cleanup = () => {};
  const begin = vi.fn(async (value: { operationId: string }) => ({
    operationId: value.operationId,
    generation: 1,
    service: 'google',
    targetLanguages: ['en'],
  }));
  const fetch = vi.fn(async () => 'result');
  const cancel = vi.fn(async () => true);
  const guard = createClientInputGuard({
    document: doc as unknown as Document,
    life: {
      isActive: () => active,
      own: (fn) => {
        cleanup = fn;
      },
    },
    isTrustedInput: (event) => typeof event === 'object' && event !== null && trusted.has(event),
    transport: { begin, fetch, cancel },
  });
  const intent = (type = 'keydown') => {
    const event = new Event(type);
    Object.defineProperty(event, 'isTrusted', { value: true });
    trusted.add(event);
    return event;
  };
  const start = () => {
    const result = guard.begin(intent(), {}, element as unknown as Element);
    if (result?.kind !== 'value') throw Error('fixture admission failed');
    return result.ctx;
  };
  const emit = (type: string, trust = true) => {
    const event = new Event(type);
    Object.defineProperty(event, 'target', { value: element });
    if (trust) trusted.add(event);
    eventRoot.dispatchEvent(event);
  };
  return {
    guard,
    start,
    intent,
    emit,
    doc,
    eventRoot,
    element,
    Control,
    begin,
    fetch,
    cancel,
    remove,
    cleanup: () => cleanup(),
    retire: () => {
      active = false;
    },
  };
}

it.each(['input', 'beforeinput', 'compositionstart', 'focusout'])(
  '%s 即使未改值也永久撤销旧操作',
  async (type) => {
    const f = fixture(),
      ctx = f.start();
    await f.guard.prepare(ctx, 'en');
    f.emit(type);
    expect(f.guard.check(ctx)).toBe(false);
    await expect(f.guard.fetch(ctx, {})).rejects.toThrow();
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.cancel).toHaveBeenCalledWith({ operationId: 'input_1', generation: 1 });
  },
);

it.each(['disabled', 'readOnly', 'password', 'autocomplete', 'direction', 'document'])(
  '请求后 %s 变化阻断发送与写回',
  async (kind) => {
    const f = fixture(),
      ctx = f.start();
    await f.guard.prepare(ctx, 'en');
    if (kind === 'disabled') f.element.disabled = true;
    if (kind === 'readOnly') f.element.readOnly = true;
    if (kind === 'password') f.element.type = 'password';
    if (kind === 'autocomplete') f.element.autocomplete = 'section-login current-password';
    if (kind === 'direction') f.element.direction = 'backward';
    if (kind === 'document') f.element.ownerDocument = new EventTarget();
    await expect(f.guard.fetch(ctx, {})).rejects.toThrow();
    const action = vi.fn();
    expect(() => f.guard.step(ctx, 'replace', action, 'overwrite')).toThrow();
    expect(action).not.toHaveBeenCalled();
    expect(f.fetch).not.toHaveBeenCalled();
  },
);

it.each([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'section-a shipping cc-csc',
  'username webauthn',
])('敏感 autocomplete %s 不分配翻译操作', (autocomplete) => {
  const f = fixture();
  f.element.autocomplete = autocomplete;
  expect(f.guard.begin(f.intent(), {}, f.element as unknown as Element)).toBeNull();
  expect(f.begin).not.toHaveBeenCalled();
});

it.each(['cancel', 'dispose', 'retire', 'new-operation'])(
  '已在途请求 %s 后晚回复不能恢复编辑权限',
  async (kind) => {
    const f = fixture(),
      ctx = f.start();
    await f.guard.prepare(ctx, 'en');
    let resolve!: (value: string) => void;
    f.fetch.mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    const result = f.guard.fetch(ctx, {});
    await Promise.resolve();
    if (kind === 'cancel') f.guard.cancel(ctx);
    if (kind === 'dispose') f.cleanup();
    if (kind === 'retire') f.retire();
    if (kind === 'new-operation') f.start();
    resolve('late');
    await expect(result).rejects.toThrow();
    expect(f.guard.check(ctx)).toBe(false);
  },
);

it.each(['inherit', 'owned'] as const)('%s 不能把旧翻译器转交新票据', (method) => {
  const f = fixture(),
    first = f.start(),
    translator = {};
  f.guard[method](first, translator);
  const second = f.start();
  expect(() => f.guard[method](second, translator)).toThrow();
  expect(f.guard.check(translator)).toBe(false);
  expect(f.guard.check(second)).toBe(true);
});

it.each(['observe', 'select', 'insert', 'delete', 'replace'] as const)(
  '%s 同步重入撤销不能被 action 结束恢复',
  (kind) => {
    const f = fixture(),
      ctx = f.start();
    expect(() =>
      f.guard.step(
        ctx,
        kind,
        () => {
          f.guard.cancel(ctx);
          f.element.value = 'replacement';
        },
        'replacement',
      ),
    ).toThrow();
    expect(f.guard.check(ctx)).toBe(false);
  },
);

it('清理幂等、移除观察器且不再次取消', async () => {
  const f = fixture(),
    ctx = f.start();
  await f.guard.prepare(ctx, 'en');
  f.cleanup();
  f.cleanup();
  f.emit('input');
  expect(f.cancel).toHaveBeenCalledTimes(1);
  expect(f.remove.mock.calls.map(([type]) => type)).toEqual([
    'input',
    'beforeinput',
    'compositionstart',
    'compositionend',
    'focusout',
    'focusin',
    'pointerdown',
    'keydown',
  ]);
  expect(f.guard.begin(f.intent(), {}, f.element as unknown as Element)).toBeNull();
});

it('操作握手与取消不传原值、DOM或选区', async () => {
  const f = fixture(),
    ctx = f.start();
  await f.guard.prepare(ctx, 'en');
  f.guard.cancel(ctx);
  const encoded = JSON.stringify([f.begin.mock.calls, f.cancel.mock.calls]);
  expect(encoded).not.toContain('initial');
  expect(encoded).not.toContain('selection');
  expect(encoded).not.toContain('ownerDocument');
});

it.skipIf(!originalInputSource)('IG-R1：原 eKe 的非触发普通键入不能耗尽翻译操作预算', () => {
  const source = readFileSync(originalInputSource!, 'utf8');
  expect(assetHash(source)).toBe(CLIENT_LIFECYCLE_SHA);
  const ast = ts.createSourceFile(
    'patched.js',
    patchClientInput(source),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let functionText = '';
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'eKe')
      functionText = node.getText(ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  expect(functionText).not.toBe('');
  const f = fixture();
  const callbacks = new Map<string, (event: Event) => void>();
  let clock = 1000;
  const sandbox = vm.createContext({
    __aibrowseInput: f.guard,
    Date: { now: () => (clock += 200) },
    Node: f.Control,
    C2: false,
    p1: 0,
    qO: '',
    pme: 0,
    Us: 0,
    Tw: 0,
    ww: 0,
    wg: 0,
    Cw: null,
    WO: undefined,
    QO: undefined,
    YO: undefined,
    co: false,
    ZO: new Map(),
    eB: () => ({ triggerKey: 'space' }),
    Ag: () => f.element,
    GO: () => true,
    cme: () => false,
    Fn: () => f.element.value,
    w2: (value: string) => ({ lastContentLine: value }),
    Ame: () => ({ matched: false }),
    Wp: vi.fn(),
  });
  vm.runInContext(functionText + ';this.install=eKe;', sandbox);
  const install = sandbox.install as (ctx: object, win: object) => void;
  install(
    {
      config: { enableInputTranslation: true, enableInputTranslationWithoutTriggerKey: true },
      rule: {},
    },
    {
      document: f.doc,
      addEventListener: (type: string, callback: (event: Event) => void) =>
        callbacks.set(type, callback),
    },
  );
  for (let index = 0; index < 520; index++) {
    f.element.value = 'ordinary ' + index;
    f.element.start = f.element.end = f.element.value.length;
    callbacks.get('input')!(f.intent());
  }
  expect(f.begin).not.toHaveBeenCalled();
  expect(f.guard.begin(f.intent(), {}, f.element as unknown as Element)?.kind).toBe('value');
});

it.each([
  'edit',
  'selection',
  'input-same-value',
  'focus-away-and-back',
  'composition-start-and-end',
  'dispose',
  'retire',
])('延迟捕获遇 %s 后不能按新状态晋升', (kind) => {
  const f = fixture();
  const captured = f.guard.capture(f.intent(), {}, f.element as unknown as Element)!;
  expect(captured).not.toBeNull();
  if (kind === 'edit') f.element.value = 'user edit';
  if (kind === 'selection') f.element.end = 2;
  if (kind === 'input-same-value') f.emit('input');
  if (kind === 'focus-away-and-back') {
    f.doc.activeElement = null;
    f.emit('focusout');
    f.doc.activeElement = f.element;
  }
  if (kind === 'composition-start-and-end') {
    f.emit('compositionstart');
    f.emit('compositionend');
  }
  if (kind === 'dispose') f.cleanup();
  if (kind === 'retire') f.retire();
  expect(f.guard.promote(captured)).toBe(false);
  expect(f.guard.has(captured)).toBe(false);
  expect(f.begin).not.toHaveBeenCalled();
});

it('捕获晋升仅一次，取消后不能以原捕获复活', async () => {
  const f = fixture(),
    event = f.intent();
  const captured = f.guard.capture(event, {}, f.element as unknown as Element)!;
  expect(f.guard.capture(event, {}, f.element as unknown as Element)).toBe(captured);
  expect(f.guard.promote(captured)).toBe(true);
  await f.guard.prepare(captured, 'en');
  f.guard.cancel(captured);
  expect(f.guard.promote(captured)).toBe(false);
  expect(f.guard.check(captured)).toBe(false);
  expect(f.begin).toHaveBeenCalledTimes(1);
});

it('IG-R2：旧 idle 捕获不得撤销并取代已开始的新快捷键操作', async () => {
  const f = fixture();
  const captured = f.guard.capture(f.intent(), {}, f.element as unknown as Element)!;
  const newer = f.start();
  await f.guard.prepare(newer, 'en');
  expect(f.guard.promote(captured)).toBe(false);
  expect(f.guard.check(newer)).toBe(true);
  expect(f.cancel).not.toHaveBeenCalled();
});

it('窗口捕获创建的原触发票据不会在随后 document 捕获阶段自我撤销', () => {
  const f = fixture(true);
  let ctx: object | undefined;
  f.eventRoot.addEventListener('input', (event) => {
    const result = f.guard.begin(event, {}, f.element as unknown as Element);
    if (result?.kind === 'value') ctx = result.ctx;
  });
  const event = f.intent('input');
  Object.defineProperty(event, 'target', { value: f.element });
  f.eventRoot.dispatchEvent(event);
  f.doc.dispatchEvent(event);
  expect(ctx).toBeDefined();
  expect(f.guard.check(ctx!)).toBe(true);
  f.cleanup();
  expect(f.remove.mock.calls.map(([type]) => type)).toEqual([
    'input',
    'beforeinput',
    'compositionstart',
    'compositionend',
    'focusout',
    'focusin',
    'pointerdown',
    'keydown',
  ]);
});

it.skipIf(!originalInputSource).each([
  [false, 'auto'],
  [false, 'en'],
  [true, 'auto'],
  [true, 'en'],
] as const)(
  '输入检测平台分支 %s、本地结果 %s 均不走外部检测或正文日志',
  async (platformBranch, language) => {
    // Original Tt/yb/eNe/tNe routing executes; language classifiers are explicit counter ports here.
    const f = detectionFixture(platformBranch, language);
    const options = {
      text: 'Private synthetic sentence with https://fixture.invalid/token?value=synthetic content for language.',
      ignorePageLang: true,
      serverDetect: true,
      logPrefix: 'synthetic private prefix',
      addJsLangDetect: true,
    };
    const inputDetect = f.context.__aibrowseInputDetect as (options: object) => Promise<string>;
    expect(await inputDetect(options)).toBe(language);
    expect(f.PX).not.toHaveBeenCalled();
    expect(f.Ee).not.toHaveBeenCalled();
    expect(f.D0).not.toHaveBeenCalled();
    expect(f.debug).not.toHaveBeenCalled();
    expect(f.xG).toHaveBeenCalled();
    expect(JSON.stringify(f.xG.mock.calls)).not.toContain('fixture.invalid');
    expect(options.serverDetect).toBe(true);
    expect(options.logPrefix).toBe('synthetic private prefix');
  },
);

it.skipIf(!originalInputSource)(
  '非输入 Tt 默认 detector 保持原 google/background/server 路径',
  async () => {
    const f = detectionFixture(false, 'auto');
    const originalDetect = f.context.Tt as (options: object) => Promise<string>;
    expect(
      await originalDetect({
        text: 'x',
        ignorePageLang: true,
        serverDetect: true,
        logPrefix: 'fixture',
      }),
    ).toBe('fr');
    expect(f.PX).toHaveBeenCalledTimes(1);
    expect(f.Ee).toHaveBeenCalledTimes(1);
    expect(f.D0).toHaveBeenCalledTimes(1);
    expect(f.debug).toHaveBeenCalled();
  },
);

it.skipIf(!originalInputSource).each(['missing', 'duplicate'] as const)(
  '完整固定原件中全局快捷键接点 %s 时拒绝装配',
  (kind) => {
    const source = readFileSync(originalInputSource!, 'utf8');
    expect(assetHash(source)).toBe(CLIENT_LIFECYCLE_SHA);
    const anchor = 'B$e(o).catch(a=>{})';
    expect(source.split(anchor)).toHaveLength(2);
    const changed = source.replace(anchor, kind === 'missing' ? '' : anchor + anchor);
    expect(() => patchClientInput(changed)).toThrow('固定原输入接点不唯一');
  },
);

it.skipIf(!originalInputSource)('输入自动页面语种分支 yKe→v9 也仅走局部检测', async () => {
  const f = detectionFixture(false, 'en');
  const choose = f.context.yKe as (
    ctx: object,
    element: object,
    document: object,
    fallback: string,
  ) => Promise<unknown>;
  const result = await choose(
    { rule: { inputConfig: { autoLanguagePageEnable: true } } },
    {},
    {},
    'fr',
  );
  expect(f.PX).not.toHaveBeenCalled();
  expect(f.Ee).not.toHaveBeenCalled();
  expect(f.D0).not.toHaveBeenCalled();
  expect(f.debug).not.toHaveBeenCalled();
  expect(result).toEqual({ lang: 'en', source: 'auto_page' });
});

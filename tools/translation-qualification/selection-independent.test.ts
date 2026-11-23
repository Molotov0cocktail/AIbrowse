import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createTranslationSelectionProtocol } from '../../src/shared/types/translation-selection';
import { createTranslationInputProtocol } from '../../src/shared/types/translation-input';
import { SelectionTranslationSession } from '../../src/main/translation/selection-session';
import { patchClientInput } from '../../src/main/translation/client-input-patch';
import { patchClientHover } from '../../src/main/translation/client-hover-patch';
import { patchClientSelection } from '../../src/main/translation/client-selection-patch';
import { readClientAssets } from '../../src/main/translation/client-assets';
import { buildClientScript } from '../../src/main/translation/client-script';
import type { WebContents, WebFrameMain } from 'electron';
import {
  DocumentLeases,
  type UserDocumentBinding,
} from '../../src/main/translation/document-leases';
import {
  TranslationTextRuntime,
  type TranslationReply,
} from '../../src/main/translation/text-runtime';
import { InputTranslationSession } from '../../src/main/translation/input-session';
import { HoverTranslationSession } from '../../src/main/translation/hover-session';

const protocol = createTranslationSelectionProtocol();
const serviceResult = {
  operationId: 'selection',
  generation: 1,
  service: 'google',
  baseRevision: 2,
  previousRevision: 3,
  revision: 4,
  preferences: { inputTargetLanguage: 'ja', selectionService: 'google' },
};
describe('独立闭合协议反例', () => {
  it.each([
    'operationId',
    'generation',
    'service',
    'baseRevision',
    'previousRevision',
    'revision',
    'preferences',
  ])('回执%s getter既不执行也不接受', (key) => {
    let reads = 0;
    const bad = { ...serviceResult };
    Object.defineProperty(bad, key, {
      enumerable: true,
      get() {
        reads++;
        return Reflect.get(serviceResult, key);
      },
    });
    expect(protocol.parseServiceResult(bad)).toBeNull();
    expect(reads).toBe(0);
  });
  it.each(['inputTargetLanguage', 'selectionService'])(
    '双偏好%s getter两个purpose均拒绝',
    (key) => {
      let reads = 0;
      const preferences = { ...serviceResult.preferences };
      Object.defineProperty(preferences, key, {
        enumerable: true,
        get() {
          reads++;
          return 'google';
        },
      });
      expect(protocol.parseServiceResult({ ...serviceResult, preferences })).toBeNull();
      expect(
        createTranslationInputProtocol().parseTargetResult({
          operationId: 'input',
          generation: 1,
          targetLanguage: 'ja',
          baseRevision: 2,
          previousRevision: 3,
          revision: 4,
          preferences,
        }),
      ).toBeNull();
      expect(reads).toBe(0);
    },
  );
  it.each([
    { preferences: { inputTargetLanguage: 'auto', selectionService: 'google' } },
    { preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' } },
    {
      preferences: {
        inputTargetLanguage: 'ja',
        selectionService: 'google',
        endpoint: 'https://evil.test',
      },
    },
    { targetLanguage: 'ja' },
    { purpose: 'input' },
    { baseRevision: 4 },
    { revision: 5 },
  ])('服务回执混合purpose或链/偏好失配拒绝%j', (change) =>
    expect(protocol.parseServiceResult({ ...serviceResult, ...change })).toBeNull(),
  );
  it('完整合法回执深冻结且不会读外部对象后续变更', () => {
    const preferences = { ...serviceResult.preferences };
    const result = protocol.parseServiceResult({ ...serviceResult, preferences });
    preferences.inputTargetLanguage = 'fr';
    expect(result?.preferences.inputTargetLanguage).toBe('ja');
    expect(Object.isFrozen(result?.preferences)).toBe(true);
  });
});

describe('独立主进程selection用途', () => {
  const fixture = () => {
    let preference = {
      revision: 1,
      inputTargetLanguage: 'en',
      selectionService: 'aibrowse-model' as 'google' | 'bing' | 'aibrowse-model',
    };
    let current = true;
    const translate = vi.fn(async () => [{ id: 'p', text: '译文' }]);
    const resolve = vi.fn(async (service: string) =>
      service === 'aibrowse-model' ? null : { translate },
    );
    const session = new SelectionTranslationSession({
      signal: new AbortController().signal,
      targetLanguage: 'zh-CN',
      isCurrent: () => current,
      supportsLanguage: (code) => ['en', 'ja', 'zh-CN'].includes(code),
      readPreference: () => preference,
      saveServicePreference: (revision, service) => {
        if (revision !== preference.revision) return null;
        preference = { ...preference, revision: revision + 1, selectionService: service };
        return { previousRevision: revision, revision: revision + 1, service };
      },
      resolveAdapter: resolve,
    });
    return {
      session,
      resolve,
      translate,
      read: () => preference,
      write: (next: typeof preference) => {
        preference = next;
      },
      retire: () => {
        current = false;
      },
    };
  };
  const begin = (id: string) => ({ operationId: id, requestedTargetLanguage: 'zh-CN' });
  const batch = {
    requestId: 'req',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p', text: 'original' }],
  };
  it('缺Key仍开栏，保存免费服务后新操作成功且旧model操作保持冻结', async () => {
    const f = fixture();
    const old = f.session.begin(begin('old'))!;
    expect(old.service).toBe('aibrowse-model');
    expect(f.resolve).not.toHaveBeenCalled();
    expect(
      f.session.commitService({
        operationId: old.operationId,
        generation: old.generation,
        service: 'google',
      }),
    ).toMatchObject({
      revision: 2,
      preferences: { selectionService: 'google', inputTargetLanguage: 'en' },
    });
    const oldRoute = f.session.resolve(
      { operationId: old.operationId, generation: old.generation },
      'zh-CN',
    )!;
    await expect(oldRoute.adapter.translate(batch, oldRoute.signal)).rejects.toThrow();
    f.session.cancel({ operationId: old.operationId, generation: old.generation });
    const next = f.session.begin(begin('next'))!;
    const route = f.session.resolve(
      { operationId: next.operationId, generation: next.generation },
      'zh-CN',
    )!;
    await expect(route.adapter.translate(batch, route.signal)).resolves.toEqual([
      { id: 'p', text: '译文' },
    ]);
    expect(f.resolve.mock.calls.map((c) => c[0])).toEqual(['aibrowse-model', 'google']);
    f.session.dispose();
  });
  it('跨用途保存后旧selection不能覆盖，重开可保存并携完整input偏好', () => {
    const f = fixture();
    const old = f.session.begin(begin('old'))!;
    f.write({ revision: 2, inputTargetLanguage: 'ja', selectionService: 'aibrowse-model' });
    expect(
      f.session.commitService({
        operationId: old.operationId,
        generation: old.generation,
        service: 'bing',
      }),
    ).toBeNull();
    const next = f.session.begin(begin('next'))!;
    expect(
      f.session.commitService({
        operationId: next.operationId,
        generation: next.generation,
        service: 'bing',
      }),
    ).toMatchObject({
      baseRevision: 1,
      previousRevision: 2,
      revision: 3,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
    });
    f.session.dispose();
  });
  it('旧代号cancel不得撤销新代号，冻结文档退役后全部拒绝', () => {
    const f = fixture();
    const grant = f.session.begin(begin('one'))!;
    expect(f.session.cancel({ operationId: 'one', generation: grant.generation + 1 })).toBe(false);
    expect(
      f.session.resolve({ operationId: 'one', generation: grant.generation }, 'zh-CN'),
    ).not.toBeNull();
    f.retire();
    expect(
      f.session.commitService({
        operationId: 'one',
        generation: grant.generation,
        service: 'google',
      }),
    ).toBeNull();
    expect(f.session.begin(begin('next'))).toBeNull();
    expect(f.resolve).not.toHaveBeenCalled();
  });
});

const originalFile = path.join(
  process.env.LOCALAPPDATA!,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
);
const original = fs.readFileSync(originalFile, 'utf8');
if (
  createHash('sha256').update(original).digest('hex') !==
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e'
)
  throw Error('固定原模块摘要不符');
const patched = patchClientSelection(
  patchClientHover(patchClientInput(original, original), original),
  original,
);
function extracts(source: string) {
  const ast = ts.createSourceFile(
      'original.js',
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    ),
    out: Record<string, string> = {};
  const visit = (node: ts.Node) => {
    if (
      ts.isFunctionDeclaration(node) &&
      [
        'x0e',
        'MXe',
        'Wu',
        'd$e',
        'b$e',
        'T$e',
        'uF',
        'q0e',
        'tT',
        'sF',
        'Os',
        'Tt',
        '__aibrowseInputDetect',
      ].includes(node.name?.text ?? '')
    )
      out[node.name!.text] = node.getText(ast);
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'y$e')
      out.y$e = node.initializer!.getText(ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return out;
}
const functions = extracts(patched);

it('三批准原资产通过完整生产脚本装配与语法门，投影前同步排空selection生成记录', () => {
  const built = buildClientScript(readClientAssets(path.dirname(originalFile)));
  expect(() => new vm.Script(built.script)).not.toThrow();
  const reader = built.script.slice(built.script.indexOf('const __aibrowseReadProjection='));
  expect(reader.indexOf('__aibrowseSelection.flushGenerated()')).toBeGreaterThanOrEqual(0);
  expect(reader.indexOf('__aibrowseSelection.flushGenerated()')).toBeLessThan(
    reader.indexOf('__aibrowseLedger.project()'),
  );
  expect(built.script).toContain('revokeProjection:()=>__aibrowseLedger.revoke()');
}, 15_000);

it('独立四用途跨文档占满8物理槽，selection逻辑取消不提前释放', async () => {
  const bindings = Array.from({ length: 3 }, (_, i): UserDocumentBinding => {
    const controller = new AbortController();
    return {
      identity: {
        tabId: 'doc' + i,
        webContentsId: i + 1,
        generation: 1,
        navigationSerial: 1,
        loadSerial: 1,
      },
      webContents: {} as WebContents,
      mainFrame: {} as WebFrameMain,
      signal: controller.signal,
      isCurrent: () => true,
      release() {},
    };
  });
  const leases = new DocumentLeases({
    observeUserDocument: (id) => bindings.find((b) => b.identity.tabId === id) ?? null,
  });
  const runtime = new TranslationTextRuntime(leases),
    resolvers: Array<() => void> = [];
  const adapter = {
    translate: vi.fn(
      () =>
        new Promise<{ id: string; text: string }[]>((resolve) =>
          resolvers.push(() => resolve([{ id: 'p', text: '译文' }])),
        ),
    ),
  };
  const pending: Promise<TranslationReply>[] = [];
  const documents = [];
  for (const binding of bindings) {
    const challenge = leases.prepare(binding.identity.tabId)!;
    const nonce = 'a'.repeat(32),
      lease = leases.acquire(challenge.id, nonce, binding.webContents, binding.mainFrame)!;
    const shared = {
      signal: binding.signal,
      isCurrent: () => true,
      supportsLanguage: () => true,
      resolveAdapter: async () => adapter,
    };
    const input = new InputTranslationSession({ ...shared, service: 'bing' });
    const hover = new HoverTranslationSession({
      ...shared,
      service: 'bing',
      targetLanguage: 'zh-CN',
    });
    const selection = new SelectionTranslationSession({
      ...shared,
      targetLanguage: 'zh-CN',
      readPreference: () => ({ revision: 1, inputTargetLanguage: 'en', selectionService: 'bing' }),
    });
    runtime.grant(lease, adapter, input, hover, selection);
    const auth = { leaseId: lease.id, nonce },
      event = { sender: binding.webContents, senderFrame: binding.mainFrame };
    const begin = { ...auth, operationId: 'one', requestedTargetLanguage: 'zh-CN' };
    await runtime.beginInput(event, begin);
    await runtime.beginHover(event, begin);
    await runtime.beginSelection(event, begin);
    documents.push({ auth, event });
  }
  const payload = {
    requestId: 'request',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p', text: 'original' }],
  };
  for (const d of documents.slice(0, 2))
    for (const purpose of ['page', 'input', 'hover', 'selection']) {
      pending.push(
        runtime.translate(d.event, {
          ...d.auth,
          ...payload,
          requestId: purpose,
          ...(purpose === 'page'
            ? {}
            : { [purpose + 'Operation']: { operationId: 'one', generation: 1 } }),
        }),
      );
    }
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(adapter.translate).toHaveBeenCalledTimes(8);
  const third = documents[2],
    first = documents[0];
  expect(
    runtime.cancelSelection(first.event, { ...first.auth, operationId: 'one', generation: 1 }),
  ).toBe(true);
  expect(await pending[3]).toEqual({ ok: false, code: 'cancelled' });
  expect(
    await runtime.translate(third.event, { ...third.auth, ...payload, requestId: 'denied' }),
  ).toEqual({ ok: false, code: 'budget' });
  resolvers[3]();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const next = runtime.translate(third.event, { ...third.auth, ...payload, requestId: 'admitted' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(adapter.translate).toHaveBeenCalledTimes(9);
  for (const resolve of resolvers) resolve();
  expect((await next).ok).toBe(true);
  await Promise.all(pending);
  runtime.dispose();
  leases.dispose();
});

describe('实际固定原函数入口回放（辅助DOM与trust为替身）', () => {
  it('原x0e本机目录只列三个本机服务且不伪造AI或Pro字段', () => {
    const states: unknown[] = [];
    let index = 0;
    const context = vm.createContext({
      H: (initial: unknown) => {
        const position = index++;
        if (!(position in states))
          states[position] = typeof initial === 'function' ? initial() : initial;
        return [
          states[position],
          (value: unknown) => {
            states[position] = value;
          },
        ];
      },
      K: (effect: () => void) => effect(),
      ke: (make: () => unknown) => make(),
      xe: () => ({ t: (s: string) => s }),
      __aibrowseSelection: { has: () => true, service: () => 'google' },
      PC: (_: string, id: string) => ({
        id,
        name: id,
        config: { type: id === 'custom1' ? 'custom' : id },
      }),
      wa: () => {
        throw Error('本机分支不得读AI目录');
      },
      Pc: () => {
        throw Error('本机分支不得走AI资格');
      },
    });
    vm.runInContext(functions.x0e, context);
    context.ctx = { config: { interfaceLanguage: 'zh-CN' }, rule: {} };
    vm.runInContext('x0e(ctx)', context);
    index = 0;
    const result = vm.runInContext('x0e(ctx)', context) as {
      serviceItems: { id: string; ai?: boolean; isPro?: boolean }[];
      selectedService: string;
      groupServices: { name: string }[];
    };
    expect(result.serviceItems.map((item) => item.id)).toEqual(['google', 'bing', 'custom1']);
    expect(result.selectedService).toBe('google');
    expect(result.groupServices[0].name).toBe('本机纯翻译');
    expect(
      result.serviceItems.every((item) => item.ai === undefined && item.isPro === undefined),
    ).toBe(true);
  });
  it('原MXe实际通知effect只订阅私有闭包而不安装public lm监听', () => {
    const ast = ts.createSourceFile(
      'modal.js',
      functions.MXe,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    let effect = '';
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(ast) === 'K' &&
        node.arguments[0]?.getText(ast).includes('__aibrowseSelection.subscribe')
      )
        effect = node.arguments[0].getText(ast);
      ts.forEachChild(node, visit);
    };
    visit(ast);
    expect(effect).not.toBe('');
    const subscribe = vi.fn(() => () => {}),
      dom = vi.fn(() => {
        throw Error('不得安装public监听');
      });
    const context = vm.createContext({
      __aibrowseSelection: { subscribe },
      document: { getElementById: dom },
    });
    expect(vm.runInContext('(' + effect + ')()', context)).toBeTypeOf('function');
    expect(subscribe).toHaveBeenCalledOnce();
    expect(dom).not.toHaveBeenCalled();
  });
  it('关闭同语言翻译后的前置检测也只走批准内嵌依赖', async () => {
    const dependencies: string[] = [];
    const context = vm.createContext({
      xr: () => 'auto',
      eNe: (text: string) => text,
      tNe: () => 'auto',
      Qe: () => false,
      ln: () => false,
      rG: [],
      I: { debug() {} },
      yb: async (kind: string) => {
        dependencies.push(kind);
        return 'auto';
      },
      D0: async () => {
        dependencies.push('server');
        return null;
      },
      Yr: (a: string, b: string) => a === b,
    });
    vm.runInContext(
      ['sF', 'Os', 'Tt', '__aibrowseInputDetect'].map((name) => functions[name]).join(';'),
      context,
    );
    context.selection = { text: 'x' };
    context.ctx = {
      targetLanguage: 'zh-CN',
      sourceLanguage: 'auto',
      rule: {
        enableServerDetectLanguage: true,
        selectionTranslation: { enableWhenSameLanguage: false },
      },
    };
    expect(await vm.runInContext('sF(selection,ctx)', context)).toBe(false);
    expect(
      dependencies.filter((kind) => ['google-model', 'background', 'server'].includes(kind)),
    ).toEqual([]);
  });
  it('原Wu默认document冒泡，T$e注册不请求capture', () => {
    const doc = {},
      win = {},
      events: unknown[] = [];
    const registered: unknown[] = [];
    const context = vm.createContext({
      document: doc,
      window: win,
      kr: [],
      qu: new Map(),
      Ty: null,
      Er: {},
      Ck: (s: string) => [s],
      Rx: (...args: unknown[]) => events.push(args),
      aW() {},
      fke() {},
      cA: [],
      sm: ['Alt'],
      Wc: [],
      Mi: (...args: unknown[]) => registered.push(args),
    });
    vm.runInContext(functions.Wu + ';' + functions.T$e, context);
    vm.runInContext('T$e({rule:{selectionTranslation:{triggerMode:"Alt"}}})', context);
    const args = registered[0] as [
      string,
      { element: object; scope: string; keyup: boolean; capture?: boolean },
      unknown,
    ];
    expect(args[1].element).toBe(doc);
    expect(args[1].capture).toBeUndefined();
    context.registration = args;
    vm.runInContext('Wu(...registration)', context);
    expect(events).toEqual([
      [doc, 'keydown', expect.any(Function), false],
      [doc, 'keyup', expect.any(Function), false],
      [win, 'focus', expect.any(Function), false],
    ]);
  });
  it('原y$e direct经uF进入新tT，无原AI目录或权益调用', async () => {
    const opened: unknown[] = [],
      pending: Promise<unknown>[] = [];
    const selected = { text: 'original', range: {} };
    const ctx = {
      targetLanguage: 'zh-CN',
      config: {},
      rule: { selectionTranslation: { enable: true, triggerMode: 'direct' } },
    };
    const context = vm.createContext({
      fi: (fn: unknown) => fn,
      go: selected,
      w1() {},
      Ig() {},
      R5: () => false,
      bhe: async (c: unknown) => c,
      rn: () => false,
      H3: () => null,
      sF: async () => false,
      M0: () => false,
      I: {
        error: (error: unknown) => {
          throw error;
        },
      },
      as: 'modal',
      gA: undefined,
      xhe() {},
      document: { querySelector: () => null, removeEventListener() {}, addEventListener() {} },
      q0e: (...args: unknown[]) => {
        opened.push(args);
        return () => {};
      },
      __aibrowseSelection: {
        claim: () => true,
        open: async (_selection: unknown, c: object) => ({ ...c }),
        owned: (_: object, c: object) => c,
        service: () => 'google',
      },
      Pc: () => {
        throw Error('不得进入AI目录');
      },
      FNe: () => {
        throw Error('不得进入原权益');
      },
    });
    vm.runInContext(functions.tT + ';' + functions.uF + ';y$e=' + functions.y$e, context);
    context.ctx = ctx;
    pending.push(vm.runInContext('y$e(ctx)', context) as Promise<unknown>);
    await Promise.all(pending);
    await Promise.resolve();
    expect(opened).toHaveLength(1);
    expect((opened[0] as unknown[])[1]).toMatchObject({
      originalText: 'original',
      contextText: 'original',
    });
  });
  it('原q0e按documentElement装配并关闭时撤销操作/Abort/移除', () => {
    const root = {},
      modal = {},
      trace: string[] = [];
    let props: { onClose(): void; signal: AbortSignal } | undefined;
    const context = vm.createContext({
      as: 'modal',
      document: { documentElement: root, getElementById: () => modal },
      AbortController,
      AXe: {},
      ofe: {},
      iA: {},
      H0e: () => trace.push('remove'),
      Ro: (options: { parent: object; props: typeof props }) => {
        expect(options.parent).toBe(root);
        props = options.props;
      },
      cb: () => false,
      Ca: () => trace.push('busyOff'),
      __aibrowseSelection: {
        bindModal: (_: unknown, node: unknown) => {
          expect(node).toBe(modal);
          trace.push('bind');
        },
        retire: () => trace.push('retire'),
      },
    });
    vm.runInContext(functions.q0e + ';q0e({}, {})', context);
    expect(props?.signal.aborted).toBe(false);
    props!.onClose();
    expect(props?.signal.aborted).toBe(true);
    expect(trace).toEqual(['remove', 'bind', 'retire', 'busyOff', 'remove']);
  });
});

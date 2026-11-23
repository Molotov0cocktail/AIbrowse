import * as fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import type { WebContents, WebFrameMain } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TranslationContentBridge,
  TRANSLATION_CONTENT_CHANNELS as channels,
} from '../../src/main/translation/content-bridge';
import {
  DocumentLeases,
  type UserDocumentBinding,
  type UserDocumentIdentity,
} from '../../src/main/translation/document-leases';
import { DocumentBootstrap } from '../../src/main/translation/document-bootstrap';
import {
  TranslationTextRuntime,
  type TranslationSender,
} from '../../src/main/translation/text-runtime';
import {
  TranslationClientSettingsStore,
  type TranslationClientSettings,
} from '../../src/main/translation/client-settings';
import { TranslationUiAuthority, type UiWindowRecord } from '../../src/main/translation/ui-host';
import { createTranslationUiFacade } from '../../src/main/translation/ui-facade';
import { createTranslationPreloadController } from '../../src/preload/translation';
import {
  parseFloatingSideEntryResult,
  type FloatingSideEntry,
  type FloatingSideEntryResult,
} from '../../src/shared/types/translation-settings';
import { createTranslationClientFacade } from '../../src/main/translation/client-facade';
import {
  CLIENT_PANEL_PATCHES,
  createClientPanelActions,
} from '../../src/main/translation/client-panel-patch';
import { createClientTrustedInput } from '../../src/main/translation/client-interaction-patch';

vi.mock('electron', () => ({ contextBridge: {}, ipcRenderer: {}, webFrame: {} }));
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const initial: TranslationClientSettings = {
  service: 'bing',
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'translation',
  translationPosition: 'before',
  translationTheme: 'dashed',
  pcFloatBall: { enable: false },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function diskFixture() {
  const root = path.resolve('log/translation-integration-20261107');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'panel-entry-independent-'));
  const file = path.join(directory, 'client.json');
  const store = new TranslationClientSettingsStore(file, initial);
  return { store, file, directory };
}
function featureCommit(store: TranslationClientSettingsStore, onChanged: () => void) {
  const source = ts.createSourceFile(
    'feature.ts',
    fs.readFileSync('src/main/translation/feature.ts', 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: ts.Expression[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isNewExpression(node) &&
      node.expression.getText(source) === 'TranslationContentBridge'
    ) {
      const panel = node.arguments?.[6];
      if (panel && ts.isObjectLiteralExpression(panel))
        for (const property of panel.properties)
          if (ts.isPropertyAssignment(property) && property.name.getText(source) === 'saveEntry')
            found.push(property.initializer);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(found).toHaveLength(1);
  const js = ts.transpileModule(
    '(function(settings){return (' + found[0].getText(source) + ');})',
    {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    },
  ).outputText;
  let available = true;
  const factory = vm.runInThisContext(js) as (
    this: object,
    settings: TranslationClientSettingsStore,
  ) => (
    identity: UserDocumentIdentity,
    revision: number,
    entry: FloatingSideEntry,
  ) => FloatingSideEntryResult;
  const saveEntry = factory.call(
    {
      available: () => available,
      runtime: { ui: { settingsChanged: onChanged } },
    },
    store,
  );
  // Exercise the actual callback in the store's realm; IPC results are cloned before receiver validation.
  const normalized = (identity: UserDocumentIdentity, revision: number, entry: FloatingSideEntry) =>
    structuredClone(saveEntry(identity, revision, entry));
  return {
    saveEntry: normalized,
    disable: () => {
      available = false;
    },
  };
}
async function fixture() {
  const disk = diskFixture();
  const authority = new TranslationUiAuthority(disk.store);
  const clearA = vi.fn(),
    clearB = vi.fn();
  authority.add({ webContents: { id: 31 }, text: { clear: clearA } } as unknown as UiWindowRecord);
  authority.add({ webContents: { id: 32 }, text: { clear: clearB } } as unknown as UiWindowRecord);
  const changed = vi.fn(() => authority.settingsChanged());
  const feature = featureCommit(disk.store, changed);
  const handlers = new Map<string, (event: TranslationSender, value: unknown) => unknown>();
  const docs = ['a', 'b'].map((tabId, index) => {
    const nonce = String(index + 1).repeat(32),
      life = new AbortController(),
      send = vi.fn();
    const frame = { send } as unknown as WebFrameMain;
    const sender = {
      executeJavaScriptInIsolatedWorld: async () => nonce,
    } as unknown as WebContents;
    const binding: UserDocumentBinding = {
      identity: {
        tabId,
        webContentsId: index + 1,
        generation: 1,
        navigationSerial: 1,
        loadSerial: 1,
      },
      signal: life.signal,
      mainFrame: frame,
      webContents: sender,
      isCurrent: () => !life.signal.aborted,
      release: vi.fn(),
    };
    return { nonce, life, send, frame, sender, binding };
  });
  const port = {
    observeUserDocument: (id: string) =>
      docs.find((doc) => doc.binding.identity.tabId === id)?.binding ?? null,
  };
  const leases = new DocumentLeases(port),
    bootstrap = new DocumentBootstrap(port, leases),
    runtime = new TranslationTextRuntime(leases);
  const bridge = new TranslationContentBridge(
    {
      handle: (name, handler) => {
        handlers.set(name, handler);
      },
      removeHandler: (name) => {
        handlers.delete(name);
      },
    },
    port,
    bootstrap,
    leases,
    runtime,
    undefined,
    { query: () => false, set: async () => false, saveEntry: feature.saveEntry },
  );
  cleanups.push(() => {
    bridge.dispose();
    bootstrap.dispose();
    runtime.dispose();
    leases.dispose();
  });
  const activated = [];
  for (const doc of docs) {
    const activating = bridge.activate(doc.binding.identity.tabId, { translate: async () => [] });
    await vi.waitFor(() => expect(doc.send).toHaveBeenCalled());
    const packet = doc.send.mock.calls.find((call) => call[1].type === 'grant')![1] as {
      leaseId: string;
      nonce: string;
    };
    const auth = { leaseId: packet.leaseId, nonce: packet.nonce };
    const event = { sender: doc.sender, senderFrame: doc.frame };
    const call = (payload: unknown, e: TranslationSender = event) =>
      handlers.get(channels.setPanelEntry)!(e, payload);
    const document = {};
    const preload = createTranslationPreloadController({
      mainFrame: true,
      getDocument: () => document,
      readNonce: async () => doc.nonce,
      invoke: async (name, value) => handlers.get(name)!(event, value),
    });
    cleanups.push(preload.dispose);
    await preload.onAuthorization({ ...auth, type: 'grant' });
    expect(await activating).toBe(true);
    activated.push({ ...doc, auth, event, call, preload });
  }
  return { ...disk, a: activated[0], b: activated[1], changed, clearA, clearB, feature, bridge };
}
describe('入口设置独立Feature闭包→Store→私有IPC', () => {
  it('两个已授权文档同CAS只一次落盘/清代，冲突不改其他设置', async () => {
    const f = await fixture();
    expect(f.store.read().values).toEqual(initial);
    expect(fs.existsSync(f.file)).toBe(false);
    const results = await Promise.all([
      f.a.preload.api.setPanelEntry(f.a.auth, 0, 'hover'),
      f.b.preload.api.setPanelEntry(f.b.auth, 0, 'pin'),
    ]);
    expect(results).toEqual([{ revision: 1, entry: 'hover' }, null]);
    expect(f.store.read()).toEqual({
      version: 2,
      revision: 1,
      values: { ...initial, pcFloatBall: { enable: false, sidePanelEntry: 'hover' } },
    });
    expect(f.changed).toHaveBeenCalledOnce();
    expect(f.clearA).toHaveBeenCalledOnce();
    expect(f.clearB).toHaveBeenCalledOnce();
    expect(fs.readdirSync(f.directory)).toEqual(['client.json']);
    const bytes = fs.readFileSync(f.file);
    expect(await f.b.preload.api.setPanelEntry(f.b.auth, 0, 'hidden')).toBeNull();
    expect(fs.readFileSync(f.file)).toEqual(bytes);
    expect(await f.b.preload.api.setPanelEntry(f.b.auth, 1, 'pin')).toEqual({
      revision: 2,
      entry: 'pin',
    });
    expect(new TranslationClientSettingsStore(f.file, initial).read().values).toEqual({
      ...initial,
      pcFloatBall: { enable: false, sidePanelEntry: 'pin' },
    });
  });
  it('原UI另一Store保存与content互斥；后继entry只合并主进程最新字段', async () => {
    const f = await fixture();
    expect(f.a.call({ ...f.a.auth, revision: 0, entry: 'hover' })).toEqual({
      revision: 1,
      entry: 'hover',
    });
    const uiStore = new TranslationClientSettingsStore(f.file, initial);
    uiStore.save(1, { ...uiStore.read().values, translationMode: 'dual', service: 'google' });
    const bytes = fs.readFileSync(f.file);
    expect(f.a.call({ ...f.a.auth, revision: 1, entry: 'hidden' })).toBeNull();
    expect(fs.readFileSync(f.file)).toEqual(bytes);
    expect(f.changed).toHaveBeenCalledOnce();
    expect(f.a.call({ ...f.a.auth, revision: 2, entry: 'hidden' })).toEqual({
      revision: 3,
      entry: 'hidden',
    });
    expect(f.store.read().values).toEqual({
      ...initial,
      service: 'google',
      translationMode: 'dual',
      pcFloatBall: { enable: false, sidePanelEntry: 'hidden' },
    });
  });
  it.each(['getter', 'hidden', 'prototype', 'symbol', 'values', 'entry-object'] as const)(
    '%s恶意payload不产生任何文件或清代',
    async (kind) => {
      const f = await fixture(),
        getter = vi.fn(() => 'hover');
      const payload: Record<string | symbol, unknown> = {
        ...f.a.auth,
        revision: 0,
        entry: 'hover',
      };
      if (kind === 'getter')
        Object.defineProperty(payload, 'entry', { get: getter, enumerable: true });
      if (kind === 'hidden') Object.defineProperty(payload, 'revision', { enumerable: false });
      if (kind === 'prototype') Object.setPrototypeOf(payload, { url: 'https://example.invalid/' });
      if (kind === 'symbol') payload[Symbol('target')] = 'b';
      if (kind === 'values') payload.values = { service: 'google' };
      if (kind === 'entry-object') payload.entry = { toString: getter };
      expect(f.a.call(payload)).toBeNull();
      expect(getter).not.toHaveBeenCalled();
      expect(fs.readdirSync(f.directory)).toEqual([]);
      expect(f.changed).not.toHaveBeenCalled();
    },
  );
  it('错nonce、另一文档租约、伪frame及撤销均不能持久化', async () => {
    const f = await fixture();
    for (const auth of [f.b.auth, { ...f.a.auth, nonce: f.b.auth.nonce }])
      expect(f.a.call({ ...auth, revision: 0, entry: 'hover' })).toBeNull();
    expect(
      f.a.call(
        { ...f.a.auth, revision: 0, entry: 'hover' },
        { ...f.a.event, senderFrame: {} as WebFrameMain },
      ),
    ).toBeNull();
    f.a.life.abort();
    expect(f.a.call({ ...f.a.auth, revision: 0, entry: 'hover' })).toBeNull();
    f.feature.disable();
    expect(f.b.call({ ...f.b.auth, revision: 0, entry: 'hover' })).toBeNull();
    expect(fs.readdirSync(f.directory)).toEqual([]);
    expect(f.changed).not.toHaveBeenCalled();
  });
  it.each([1, 2] as const)(
    '读取旧v%s缺字段不插默认不写回；首次entry提交保留全部字段',
    (version) => {
      const f = diskFixture();
      const { service: ignored, ...legacy } = initial;
      void ignored;
      const values = version === 1 ? legacy : initial;
      const bytes = Buffer.from(JSON.stringify({ version, revision: 9, values }, null, 2) + '\n');
      fs.writeFileSync(f.file, bytes);
      const before = f.store.read();
      expect(Object.hasOwn(before.values.pcFloatBall, 'sidePanelEntry')).toBe(false);
      expect(fs.readFileSync(f.file)).toEqual(bytes);
      const changed = vi.fn(),
        feature = featureCommit(f.store, changed);
      expect(feature.saveEntry({} as UserDocumentIdentity, 9, 'hidden')).toEqual({
        revision: 10,
        entry: 'hidden',
      });
      expect(f.store.read().values).toEqual({
        ...before.values,
        pcFloatBall: { enable: false, sidePanelEntry: 'hidden' },
      });
      expect(changed).toHaveBeenCalledOnce();
    },
  );
  it('实际损坏文件保存失败保留原字节，settingsChanged不得执行', async () => {
    const f = await fixture();
    const invalid = Buffer.from('{corrupt');
    fs.writeFileSync(f.file, invalid);
    expect(await f.a.preload.api.setPanelEntry(f.a.auth, 0, 'hover')).toBeNull();
    expect(fs.readFileSync(f.file)).toEqual(invalid);
    expect(f.changed).not.toHaveBeenCalled();
  });
});

describe('入口回执与私有生命周期独立反例', () => {
  it('原UI浮球enable局部保存与新entry实际持久化合并，旧UI快照不能覆盖新content写', async () => {
    const disk = diskFixture(),
      feature = featureCommit(disk.store, vi.fn());
    feature.saveEntry({} as UserDocumentIdentity, 0, 'pin');
    const save = vi.fn(async (revision: number, values: TranslationClientSettings) =>
      disk.store.save(revision, values),
    );
    const ui = createTranslationUiFacade({
      kind: 'popup',
      hasGesture: () => true,
      read: async () => ({
        settings: disk.store.read(),
        target: { id: 1, title: '合成', url: 'https://fixture.invalid/' },
      }),
      save,
      command: async () => false,
      report: vi.fn(),
    });
    const send = (data: unknown) =>
      ui.browser.runtime.sendMessage({ payload: { method: 'setUserConfig', data } });
    await send({ pcFloatBall: { enable: true } });
    expect(disk.store.read().values.pcFloatBall).toEqual({ enable: true, sidePanelEntry: 'pin' });
    feature.saveEntry({} as UserDocumentIdentity, 2, 'hover');
    const before = fs.readFileSync(disk.file);
    await expect(send({ pcFloatBall: { enable: false } })).rejects.toThrow('conflict');
    expect(fs.readFileSync(disk.file)).toEqual(before);
  });
  it.each(['root-getter', 'field-getter', 'hidden', 'prototype-toJSON'] as const)(
    'UI局部%s在JSON序列化及主进程保存之前拒绝',
    async (kind) => {
      const disk = diskFixture(),
        getter = vi.fn(() => true),
        save = vi.fn(async (revision: number, values: TranslationClientSettings) =>
          disk.store.save(revision, values),
        );
      const ui = createTranslationUiFacade({
        kind: 'popup',
        hasGesture: () => true,
        read: async () => ({
          settings: disk.store.read(),
          target: { id: 1, title: '合成', url: 'https://fixture.invalid/' },
        }),
        save,
        command: async () => false,
        report: vi.fn(),
      });
      const field = { enable: true },
        data = { pcFloatBall: field };
      if (kind === 'root-getter')
        Object.defineProperty(data, 'pcFloatBall', { enumerable: true, get: getter });
      if (kind === 'field-getter')
        Object.defineProperty(field, 'enable', { enumerable: true, get: getter });
      if (kind === 'hidden') Object.defineProperty(field, 'enable', { enumerable: false });
      if (kind === 'prototype-toJSON') Object.setPrototypeOf(field, { toJSON: getter });
      await expect(
        ui.browser.runtime.sendMessage({ payload: { method: 'setUserConfig', data } }),
      ).rejects.toThrow();
      expect(save).not.toHaveBeenCalled();
      expect(getter).not.toHaveBeenCalled();
      expect(fs.existsSync(disk.file)).toBe(false);
    },
  );
  it.each([
    'revision-getter',
    'entry-getter',
    'hidden',
    'prototype',
    'symbol',
    'extra',
    'unsafe',
  ] as const)('回执%s被拒绝，不执行访问器', (kind) => {
    const getter = vi.fn(() => 'hover');
    const result: Record<string | symbol, unknown> = { revision: 1, entry: 'hover' };
    if (kind === 'revision-getter')
      Object.defineProperty(result, 'revision', { get: getter, enumerable: true });
    if (kind === 'entry-getter')
      Object.defineProperty(result, 'entry', { get: getter, enumerable: true });
    if (kind === 'hidden') Object.defineProperty(result, 'entry', { enumerable: false });
    if (kind === 'prototype') Object.setPrototypeOf(result, {});
    if (kind === 'symbol') result[Symbol('secret')] = 'x';
    if (kind === 'extra') result.values = {};
    if (kind === 'unsafe') result.revision = Number.MAX_SAFE_INTEGER + 1;
    expect(parseFloatingSideEntryResult(result)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
  });
  it('preload派发前换文档不向主进程保存', async () => {
    const nonce = 'a'.repeat(32),
      auth = { leaseId: 'old', nonce },
      delay = deferred<unknown>();
    let document = {};
    const readNonce = vi.fn(async (): Promise<unknown> => nonce),
      invoke = vi.fn(async (): Promise<unknown> => true);
    const preload = createTranslationPreloadController({
      mainFrame: true,
      getDocument: () => document,
      readNonce,
      invoke,
    });
    cleanups.push(preload.dispose);
    await preload.onAuthorization({ ...auth, type: 'grant' });
    invoke.mockClear();
    readNonce.mockReturnValueOnce(delay.promise);
    const pending = preload.api.setPanelEntry(auth, 0, 'hover');
    document = {};
    delay.resolve(nonce);
    expect(await pending).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
  it('preload实际派发后换grant拒绝旧回执，新grant可继续提交', async () => {
    const nonce = 'a'.repeat(32),
      auth = { leaseId: 'old', nonce },
      delayed = deferred<unknown>(),
      document = {};
    const invoke = vi.fn(async (name: string): Promise<unknown> =>
      name === channels.setPanelEntry ? delayed.promise : true,
    );
    const preload = createTranslationPreloadController({
      mainFrame: true,
      getDocument: () => document,
      readNonce: async () => nonce,
      invoke,
    });
    cleanups.push(preload.dispose);
    await preload.onAuthorization({ ...auth, type: 'grant' });
    const pending = preload.api.setPanelEntry(auth, 0, 'hover');
    await vi.waitFor(() =>
      expect(invoke.mock.calls.some(([name]) => name === channels.setPanelEntry)).toBe(true),
    );
    const next = { leaseId: 'new', nonce };
    await preload.onAuthorization({ ...next, type: 'grant' });
    delayed.resolve({ revision: 1, entry: 'hover' });
    expect(await pending).toBeNull();
    expect(await preload.api.setPanelEntry(auth, 0, 'hover')).toBeNull();
    expect(await preload.api.setPanelEntry(next, 0, 'hover')).toEqual({
      revision: 1,
      entry: 'hover',
    });
  });
  it('真实品牌拒绝伪事件；入口设置与打开共用同事件消费', async () => {
    const life = { isActive: () => true },
      saveEntry = vi.fn(async () => true);
    const host = { query: async () => false, set: async () => true, saveEntry };
    const strict = createClientPanelActions(life, createClientTrustedInput(life), host);
    for (const event of [
      new Event('click'),
      new CustomEvent('popup'),
      { isTrusted: true },
      Object.create(Event.prototype),
    ])
      expect(strict.captureEntry(event)).toBeNull();
    expect(saveEntry).not.toHaveBeenCalled();
    const event = {},
      panel = createClientPanelActions(life, (value) => value === event, host);
    const commit = panel.captureEntry(event)!;
    expect(panel.capture(event)).toBeNull();
    expect(await commit('hover')).toBe(true);
    expect(await commit('pin')).toBe(false);
    expect(saveEntry).toHaveBeenCalledExactlyOnceWith('hover');
  });
});

function client(
  settings: ReturnType<TranslationClientSettingsStore['read']>,
  savePanelEntry: (
    revision: number,
    entry: FloatingSideEntry,
  ) => Promise<FloatingSideEntryResult | null>,
) {
  const facade = createTranslationClientFacade({
    settings,
    documentUrl: 'https://fixture.invalid/',
    manifest: {},
    getControlledConfig: async (_url, value) => value,
    savePanelEntry,
    host: { translate: async () => ({ ok: false, code: 'denied' }), cancel: async () => false },
  });
  cleanups.push(facade.dispose);
  return facade;
}
describe('真实Store与客户端并发回执', () => {
  it('后发意图先落盘/返回，晚冲突不能倒退canonical入口或revision', async () => {
    const f = diskFixture(),
      feature = featureCommit(f.store, vi.fn()),
      older = deferred<void>();
    let calls = 0;
    const revisions: number[] = [];
    const facade = client(f.store.read(), async (revision, entry) => {
      revisions.push(revision);
      if (++calls === 1) await older.promise;
      try {
        return feature.saveEntry({} as UserDocumentIdentity, revision, entry);
      } catch {
        return null;
      }
    });
    const first = facade.savePanelEntry('hover'),
      second = facade.savePanelEntry('pin');
    expect(await second).toBe(true);
    older.resolve();
    expect(await first).toBe(false);
    expect(facade.readPanelEntry()).toBe('pin');
    expect(f.store.read().values.pcFloatBall.sidePanelEntry).toBe('pin');
    expect(await facade.savePanelEntry('hidden')).toBe(true);
    expect(revisions).toEqual([0, 0, 1]);
  });
  it('同一回执两次晚到只允许一次版本晋升；退役不持有可写客户端', async () => {
    const f = diskFixture(),
      a = deferred<FloatingSideEntryResult | null>(),
      b = deferred<FloatingSideEntryResult | null>();
    let calls = 0;
    const facade = client(f.store.read(), () => (++calls === 1 ? a.promise : b.promise));
    const first = facade.savePanelEntry('hover'),
      second = facade.savePanelEntry('pin');
    b.resolve({ revision: 1, entry: 'pin' });
    expect(await second).toBe(true);
    a.resolve({ revision: 1, entry: 'hover' });
    expect(await first).toBe(false);
    expect(facade.readPanelEntry()).toBe('pin');
    facade.dispose();
    expect(await facade.savePanelEntry('hidden')).toBe(false);
    expect(calls).toBe(2);
  });
});

it.runIf(!!process.env.AIBROWSE_PANEL_ENTRY_ORIGINAL).each(['aba', 'unmount', 'retire'] as const)(
  '固定原Jlt %s：旧回执不能覆盖新意图或存活父状态',
  async (mode) => {
    const raw = fs.readFileSync(process.env.AIBROWSE_PANEL_ENTRY_ORIGINAL!, 'utf8');
    expect(createHash('sha256').update(raw).digest('hex')).toBe(
      '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
    );
    let patched = raw;
    for (const patch of CLIENT_PANEL_PATCHES) {
      expect(patched.split(patch.before)).toHaveLength(2);
      patched = patched.replace(patch.before, patch.after);
    }
    const ast = ts.createSourceFile('content.js', patched, ts.ScriptTarget.Latest, true);
    function find(node: ts.Node, predicate: (node: ts.Node) => boolean): ts.Node | undefined {
      if (predicate(node)) return node;
      let found: ts.Node | undefined;
      ts.forEachChild(node, (child) => {
        found ??= find(child, predicate);
      });
      return found;
    }
    const fn = find(ast, (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'Jlt')!;
    const confirmNode = find(
      fn,
      (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'u',
    ) as ts.VariableDeclaration;
    const callback = (confirmNode.initializer as ts.CallExpression).arguments[0].getText(ast);
    const epochNode = find(
      fn,
      (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === '__aibrowseEntryEpoch',
    ) as ts.VariableDeclaration;
    expect(epochNode).toBeDefined();
    const cleanupCall = find(
      fn,
      (node) =>
        ts.isCallExpression(node) &&
        ['K', 'kt'].includes(node.expression.getText(ast)) &&
        node.getText(ast).includes('__aibrowseEntryEpoch'),
    );
    const effects: (() => () => void)[] = [];
    let active = true;
    const disk = diskFixture(),
      feature = featureCommit(disk.store, vi.fn());
    const b = deferred<void>(),
      c = deferred<void>();
    let count = 0;
    const facade = client(disk.store.read(), async (revision, entry) => {
      const call = ++count;
      let result: FloatingSideEntryResult | null;
      try {
        result = feature.saveEntry({} as UserDocumentIdentity, revision, entry);
      } catch {
        result = null;
      }
      if (call === 2) await b.promise;
      if (call === 3) await c.promise;
      if (mode !== 'aba') await b.promise;
      return result;
    });
    let override: FloatingSideEntry | undefined;
    const hookRef = vi.fn((current: number) => ({ current }));
    const setOverride = vi.fn(
      (
        next:
          | FloatingSideEntry
          | ((before: FloatingSideEntry | undefined) => FloatingSideEntry | undefined),
      ) => {
        override = typeof next === 'function' ? next(override) : next;
      },
    );
    const confirm = vm.runInNewContext(
      'const ' +
        epochNode.getText(ast) +
        ';' +
        (cleanupCall ? cleanupCall.getText(ast) + ';' : '') +
        '(' +
        callback +
        ')',
      {
        ie: hookRef,
        K: (effect: () => () => void) => effects.push(effect),
        kt: (effect: () => () => void) => effects.push(effect),
        __aibrowsePanel: { readEntry: facade.readPanelEntry, isActive: () => active },
        e: {
          ctx: {},
          setSidePanelEntryOverride: setOverride,
        },
        s: {},
        l: {},
        $M() {},
        i() {
          throw Error('禁止通用保存');
        },
        sl() {},
        Promise,
      },
    ) as (input: {
      type: string;
      sidePanelEntry: FloatingSideEntry;
      __aibrowseCommit: (entry: FloatingSideEntry) => Promise<boolean>;
    }) => void;
    expect(hookRef).toHaveBeenCalledExactlyOnceWith(0);
    const unmount = effects.map((effect) => effect());
    const invoke = (entry: FloatingSideEntry) =>
      confirm({
        type: 'sidePanelEntry',
        sidePanelEntry: entry,
        __aibrowseCommit: facade.savePanelEntry,
      });
    invoke('hover');
    if (mode !== 'aba') {
      if (mode === 'unmount') for (const cleanup of unmount) cleanup();
      else {
        active = false;
        facade.dispose();
      }
      override = 'pin';
      setOverride.mockClear();
      b.resolve();
      for (let turn = 0; turn < 12; turn++) await Promise.resolve();
      expect(setOverride).not.toHaveBeenCalled();
      expect(override).toBe('pin');
      return;
    }
    invoke('hidden');
    await vi.waitFor(() => expect(facade.readPanelEntry()).toBe('hover'));
    invoke('hidden');
    expect(disk.store.read().values.pcFloatBall.sidePanelEntry).toBe('hidden');
    b.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(override).toBe('hidden');
    c.resolve();
    await vi.waitFor(() => expect(facade.readPanelEntry()).toBe('hidden'));
    await vi.waitFor(() => expect(override).toBe('hidden'));
  },
);

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import path from 'node:path';
import type { WebContents, WebFrameMain } from 'electron';
import { TranslationClientSettingsStore } from '../../src/main/translation/client-settings';
import { TranslationClientCoordinator } from '../../src/main/translation/client-coordinator';
import { createTranslationClientFacade } from '../../src/main/translation/client-facade';
import {
  DocumentLeases,
  type UserDocumentBinding,
} from '../../src/main/translation/document-leases';
import { DocumentBootstrap } from '../../src/main/translation/document-bootstrap';
import {
  TranslationContentBridge,
  TRANSLATION_CONTENT_CHANNELS as channels,
} from '../../src/main/translation/content-bridge';
import {
  TranslationTextRuntime,
  type TranslationBatch,
  type TranslationSender,
} from '../../src/main/translation/text-runtime';
import type { ClientAssets } from '../../src/main/translation/client-assets';
import type { InputTranslationSession } from '../../src/main/translation/input-session';
import type { TranslationInputTargetResult } from '../../src/shared/types/translation-input';
import {
  createClientInputGuard,
  type ClientInputTransport,
} from '../../src/main/translation/client-input-guard';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.unstubAllGlobals();
});
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function guardFixture(transport: ClientInputTransport) {
  class Control extends EventTarget {
    data = '合成原文';
    start = 0;
    end = 4;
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
    get selectionStart() {
      return this.start;
    }
    get selectionEnd() {
      return this.end;
    }
    get selectionDirection() {
      return 'forward';
    }
  }
  vi.stubGlobal('HTMLInputElement', Control);
  vi.stubGlobal('HTMLTextAreaElement', Control);
  vi.stubGlobal('HTMLElement', Control);
  const doc = new EventTarget() as EventTarget & { activeElement: Control | null };
  const element = new Control();
  element.ownerDocument = doc;
  doc.activeElement = element;
  const trusted = new WeakSet<object>();
  const guard = createClientInputGuard({
    document: doc as unknown as Document,
    life: { isActive: () => true },
    transport,
    isTrustedInput: (event) => typeof event === 'object' && event !== null && trusted.has(event),
  });
  cleanups.push(async () => guard.dispose());
  const start = () => {
    const event = new Event('keydown');
    trusted.add(event);
    const result = guard.begin(event, {}, element as unknown as Element);
    if (result?.kind !== 'value') throw Error('独立合成输入未获准');
    return result.ctx;
  };
  const request = (target: string) => ({
    url: 'https://aibrowse-translation.invalid/text',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source_lang: 'auto', target_lang: target, text_list: ['合成原文'] }),
  });
  return { guard, start, request };
}

async function fixture() {
  const evidence = path.resolve(
    'log/translation-integration-20261107/input-target-independent-fixtures',
  );
  fs.mkdirSync(evidence, { recursive: true });
  const file = path.join(fs.mkdtempSync(path.join(evidence, 'run-')), 'settings.json');
  const store = new TranslationClientSettingsStore(file, {
    service: 'aibrowse-model',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: true },
    inputTargetLanguage: 'en',
  });
  store.save(0, store.read().values);
  const save = vi.fn((revision: number, target: string) =>
    store.save(revision, {
      ...store.read().values,
      inputTargetLanguage: target,
    }),
  );
  const handlers = new Map<string, (e: TranslationSender, payload: unknown) => unknown>();
  const sessions = new Map<string, InputTranslationSession>();
  const auth = new Map<string, { leaseId: string; nonce: string }>();
  const facadeByLease = new Map<string, ReturnType<typeof createTranslationClientFacade>>();
  const calls: { id: string; code: string }[] = [];
  const docs = ['origin', 'other'].map((id, index) => {
    const life = new AbortController();
    const identity = {
      tabId: id,
      webContentsId: index + 1,
      generation: 1,
      navigationSerial: 1,
      loadSerial: 1,
    };
    const nonce = (index ? 'b' : 'a').repeat(32);
    const sender = {
      getURL: () => 'https://review.example/',
      executeJavaScriptInIsolatedWorld: async (_world: number, scripts: { code: string }[]) => {
        const code = scripts[0].code;
        calls.push({ id, code });
        if (code === 'INSTALL') return true;
        if (code.includes('__aibrowseTranslationCommand'))
          return {
            ok: true,
            data:
              code.includes('prepareRefresh') || code.includes('getPageStatus')
                ? 'Original'
                : undefined,
          };
        return nonce;
      },
    } as unknown as WebContents;
    const frame = {
      send: (_channel: string, packet: { type: string; leaseId: string; nonce: string }) => {
        if (packet.type === 'revoke') facadeByLease.get(packet.leaseId)?.dispose();
        if (packet.type !== 'grant') return;
        const value = { leaseId: packet.leaseId, nonce: packet.nonce };
        auth.set(id, value);
        queueMicrotask(() => handlers.get(channels.ready)!({ sender, senderFrame: frame }, value));
      },
    } as unknown as WebFrameMain;
    return { id, life, identity, sender, frame };
  });
  const port = {
    observeUserDocument(id: string): UserDocumentBinding | null {
      const doc = docs.find((item) => item.id === id);
      return !doc || doc.life.signal.aborted
        ? null
        : {
            identity: doc.identity,
            webContents: doc.sender,
            mainFrame: doc.frame,
            signal: doc.life.signal,
            isCurrent: () => !doc.life.signal.aborted,
            release() {},
          };
    },
    registerTranslationProjection: () => () => {},
  };
  const leases = new DocumentLeases(port);
  const bootstrap = new DocumentBootstrap(port, leases);
  const runtime = new TranslationTextRuntime(leases);
  const bridge = new TranslationContentBridge(
    {
      handle: (channel, handler) => {
        handlers.set(channel, handler);
      },
      removeHandler: (channel) => {
        handlers.delete(channel);
      },
    },
    port,
    bootstrap,
    leases,
    runtime,
  );
  const activate = bridge.activate.bind(bridge);
  vi.spyOn(bridge, 'activate').mockImplementation((id, adapter, session) => {
    if (session) sessions.set(id, session);
    return activate(id, adapter, session);
  });
  const translate = vi.fn(async (batch: TranslationBatch): Promise<unknown> =>
    batch.paragraphs.map(({ id }) => ({ id, text: '合成译文' })),
  );
  const coordinator = new TranslationClientCoordinator({
    controller: port,
    bridge,
    assets: {} as ClientAssets,
    inputLanguages: ['en', 'ja', 'zh-CN'],
    readSettings: () => store.read(),
    saveInputTarget: save,
    resolveAdapter: async () => ({ translate }),
    isOpen: () => true,
    buildScript: () => ({ script: 'INSTALL', patches: [], sha256: 'synthetic-install-only' }),
  });
  const facades: ReturnType<typeof createTranslationClientFacade>[] = [];
  cleanups.push(async () => {
    for (const facade of facades) facade.dispose();
    await coordinator.dispose();
    bridge.dispose();
    bootstrap.dispose();
    runtime.dispose();
    leases.dispose();
  });
  const connect = async (id: string) => {
    const doc = docs.find((item) => item.id === id)!;
    await coordinator.prepare(doc.identity);
    const grant = auth.get(id)!;
    const event = { sender: doc.sender, senderFrame: doc.frame };
    const call = (channel: string, payload: unknown, sender = event) =>
      handlers.get(channel)!(sender, payload);
    const commit = vi.fn(
      async (input: { operationId: string; generation: number; targetLanguage: string }) =>
        call(channels.commitInputTarget, { ...grant, ...input }),
    );
    const changed = vi.fn();
    const facade = createTranslationClientFacade({
      settings: store.read(),
      manifest: { version: '1.34.4' },
      documentUrl: 'https://review.example/',
      getControlledConfig: async (_url, settings) => settings,
      onInputTargetChanged: changed,
      host: {
        beginInput: async (input) => call(channels.beginInput, { ...grant, ...input }),
        cancelInput: async (input) => call(channels.cancelInput, { ...grant, ...input }) === true,
        commitInputTarget: commit,
        translate: async (input) =>
          (await call(channels.translate, { ...grant, ...input })) as Awaited<
            ReturnType<TranslationTextRuntime['translate']>
          >,
        cancel: async (input) => call(channels.cancel, { ...grant, ...input }) === true,
      },
    });
    facades.push(facade);
    facadeByLease.set(grant.leaseId, facade);
    const begin = async (id: string, target = 'ja') => {
      const token = await facade.inputTransport.begin({
        operationId: id,
        purpose: 'input',
        requestedTargetLanguage: target,
      });
      return {
        operationId: token.operationId,
        generation: token.generation,
        targetLanguage: target,
      };
    };
    const fetch = (token: { operationId: string; generation: number; targetLanguage: string }) =>
      facade.inputTransport.fetch({
        operationId: token.operationId,
        generation: token.generation,
        request: {
          url: 'https://aibrowse-translation.invalid/text',
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            source_lang: 'auto',
            target_lang: token.targetLanguage,
            text_list: ['独立合成原文'],
          }),
        },
      });
    return {
      doc,
      event,
      grant,
      call,
      facade,
      begin,
      fetch,
      commit,
      changed,
      read: () => facade.browser.storage.local.get('fullLocalUserConfig'),
      session: sessions.get(id)!,
    };
  };
  return { store, save, file, sessions, auth, calls, docs, coordinator, translate, connect };
}

describe('独立输入目标提交跨层与真实文件CAS', () => {
  it('完整成功只改目标一次，重放不改文件，origin身份保留而第二文档授权撤销', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      b = await f.connect('other');
    const before = f.store.read();
    const op = await a.begin('target');
    const oldOther = await b.begin('old-other');
    await a.fetch(op);
    expect(await a.facade.inputTransport.commitTarget(op)).toEqual({
      ...op,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: op.targetLanguage, selectionService: 'aibrowse-model' },
    });
    const bytes = fs.readFileSync(f.file),
      inode = fs.statSync(f.file).ino;
    expect(await a.facade.inputTransport.commitTarget(op)).toEqual({
      ...op,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: op.targetLanguage, selectionService: 'aibrowse-model' },
    });
    expect(f.save).toHaveBeenCalledExactlyOnceWith(1, 'ja');
    expect(fs.readFileSync(f.file)).toEqual(bytes);
    expect(fs.statSync(f.file).ino).toBe(inode);
    expect(f.store.read()).toEqual({
      ...before,
      revision: 2,
      values: { ...before.values, inputTargetLanguage: 'ja' },
    });
    expect(
      b.session.resolve(
        { operationId: oldOther.operationId, generation: oldOther.generation },
        'ja',
      ),
    ).toBeNull();
    await f.coordinator.prepare(b.doc.identity);
    await f.coordinator.prepare(a.doc.identity);
    expect(f.calls.filter((x) => x.id === 'origin' && x.code === 'INSTALL')).toHaveLength(1);
    expect(f.calls.filter((x) => x.id === 'other' && x.code === 'INSTALL')).toHaveLength(2);
    expect(f.auth.get('origin')).toEqual(a.grant);
    expect(f.sessions.get('origin')).toBe(a.session);
    expect(await a.read()).toMatchObject({ fullLocalUserConfig: { inputTargetLanguage: 'ja' } });
  });

  it('同值成功严格零持久化调用，下一begin与旧grant分别保持新旧fallback', async () => {
    const f = await fixture(),
      a = await f.connect('origin');
    const old = await a.begin('old', 'zh-CN');
    const same = await a.begin('same', 'en');
    const initial = fs.readFileSync(f.file),
      inode = fs.statSync(f.file).ino;
    await a.fetch(same);
    expect(await a.facade.inputTransport.commitTarget(same)).toMatchObject({
      previousRevision: 1,
      revision: 1,
    });
    expect(f.save).not.toHaveBeenCalled();
    expect(fs.readFileSync(f.file)).toEqual(initial);
    expect(fs.statSync(f.file).ino).toBe(inode);
    const changed = await a.begin('changed');
    await a.fetch(changed);
    await a.facade.inputTransport.commitTarget(changed);
    const fresh = await a.begin('fresh', 'zh-CN');
    expect(
      a.session.resolve({ operationId: old.operationId, generation: old.generation }, 'ja'),
    ).toBeNull();
    expect(
      a.session.resolve({ operationId: old.operationId, generation: old.generation }, 'en'),
    ).not.toBeNull();
    expect(
      a.session.resolve({ operationId: fresh.operationId, generation: fresh.generation }, 'ja'),
    ).not.toBeNull();
    await a.fetch(old);
    await expect(a.facade.inputTransport.commitTarget(old)).rejects.toThrow();
    expect(f.store.read().values.inputTargetLanguage).toBe('ja');
    expect(f.save).toHaveBeenCalledOnce();
  });

  it.each([
    'missing-success',
    'wrong-target',
    'wrong-generation',
    'extra-field',
    'getter',
    'other-frame',
    'other-nonce',
  ])('拒绝%s且文件字节与写入次数不变', async (kind) => {
    const f = await fixture(),
      a = await f.connect('origin');
    const op = await a.begin('target');
    if (kind !== 'missing-success') await a.fetch(op);
    const getter = vi.fn(() => 'ja');
    const input = { ...a.grant, ...op };
    const payload =
      kind === 'wrong-target'
        ? { ...input, targetLanguage: 'en' }
        : kind === 'wrong-generation'
          ? { ...input, generation: 99 }
          : kind === 'extra-field'
            ? { ...input, values: {} }
            : kind === 'getter'
              ? Object.defineProperty(input, 'targetLanguage', { enumerable: true, get: getter })
              : kind === 'other-nonce'
                ? { ...input, nonce: 'c'.repeat(32) }
                : input;
    const bytes = fs.readFileSync(f.file);
    expect(
      a.call(
        channels.commitInputTarget,
        payload,
        kind === 'other-frame' ? { ...a.event, senderFrame: {} as WebFrameMain } : a.event,
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
    expect(fs.readFileSync(f.file)).toEqual(bytes);
  });

  it.each(['cancel', 'navigation', 'invalid-output'])(
    '%s后到达的adapter结果不标记、不提交、不落盘',
    async (kind) => {
      const f = await fixture(),
        a = await f.connect('origin');
      const wait = deferred<unknown>();
      f.translate.mockImplementationOnce(() => wait.promise);
      const mark = vi.spyOn(a.session, 'markTranslated'),
        op = await a.begin('target');
      const outcome = a.fetch(op).then(
        () => true,
        () => false,
      );
      await turn();
      if (kind === 'cancel')
        await a.facade.inputTransport.cancel({
          operationId: op.operationId,
          generation: op.generation,
        });
      if (kind === 'navigation') a.doc.life.abort();
      const id = f.translate.mock.calls[0][0].paragraphs[0].id;
      wait.resolve(
        kind === 'invalid-output' ? [{ id: 'wrong', text: 'invalid' }] : [{ id, text: '迟到' }],
      );
      expect(await outcome).toBe(false);
      await turn();
      expect(mark).not.toHaveBeenCalled();
      await expect(a.facade.inputTransport.commitTarget(op)).rejects.toThrow();
      expect(f.save).not.toHaveBeenCalled();
      expect(f.store.read().revision).toBe(1);
    },
  );

  it('真实Store CAS冲突保留其他设置，失败操作不重试覆盖', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      op = await a.begin('target');
    await a.fetch(op);
    f.save.mockImplementationOnce((revision, target) => {
      f.store.save(revision, { ...f.store.read().values, translationTheme: 'paper' });
      return f.store.save(revision, { ...f.store.read().values, inputTargetLanguage: target });
    });
    await expect(a.facade.inputTransport.commitTarget(op)).rejects.toThrow();
    await expect(a.facade.inputTransport.commitTarget(op)).rejects.toThrow();
    expect(f.save).toHaveBeenCalledOnce();
    expect(f.store.read()).toMatchObject({
      revision: 2,
      values: { inputTargetLanguage: 'en', translationTheme: 'paper' },
    });
    expect(await a.read()).toMatchObject({ fullLocalUserConfig: { inputTargetLanguage: 'en' } });
  });

  it('main已保存但dispose使旧回执失效，持久化事实不回滚', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      old = await a.begin('old');
    await a.fetch(old);
    const wait = deferred<unknown>();
    const direct = a.commit.getMockImplementation()!;
    let saved: unknown;
    a.commit.mockImplementationOnce(async (input) => {
      saved = await direct(input);
      return wait.promise;
    });
    const outcome = a.facade.inputTransport.commitTarget(old).then(
      () => true,
      () => false,
    );
    await turn();
    expect(f.store.read().values.inputTargetLanguage).toBe('ja');
    a.facade.dispose();
    wait.resolve(saved);
    expect(await outcome).toBe(false);
    expect(f.store.read()).toMatchObject({ revision: 2, values: { inputTargetLanguage: 'ja' } });
  });

  it('普通UI目标设置保存仍退役origin，不复用单字段差量例外', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      op = await a.begin('target');
    await a.fetch(op);
    await a.facade.inputTransport.commitTarget(op);
    f.store.save(2, { ...f.store.read().values, inputTargetLanguage: 'en' });
    await f.coordinator.refreshSettings();
    expect(f.calls.filter((x) => x.id === 'origin' && x.code === 'INSTALL')).toHaveLength(2);
    expect(f.auth.get('origin')).not.toEqual(a.grant);
    await expect(a.facade.inputTransport.commitTarget(op)).rejects.toThrow();
    expect(f.store.read().revision).toBe(3);
  });

  it('成功缓存仅当前canonical可重放，另一操作后旧提交不得回退', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      first = await a.begin('first');
    await a.fetch(first);
    await a.facade.inputTransport.commitTarget(first);
    const second = await a.begin('second', 'en');
    await a.fetch(second);
    await a.facade.inputTransport.commitTarget(second);
    const bytes = fs.readFileSync(f.file);
    await expect(a.facade.inputTransport.commitTarget(first)).rejects.toThrow();
    expect(f.save).toHaveBeenCalledTimes(2);
    expect(fs.readFileSync(f.file)).toEqual(bytes);
    expect(await a.read()).toMatchObject({ fullLocalUserConfig: { inputTargetLanguage: 'en' } });
  });

  it('伪造及getter回执不能改变私有缓存', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      op = await a.begin('target');
    await a.fetch(op);
    const getter = vi.fn(() => 2);
    const result: TranslationInputTargetResult & { baseRevision: number } = {
      ...op,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: op.targetLanguage, selectionService: 'aibrowse-model' },
    };
    a.commit.mockResolvedValueOnce(
      Object.defineProperty(result, 'revision', { enumerable: true, get: getter }),
    );
    await expect(a.facade.inputTransport.commitTarget(op)).rejects.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
    expect(await a.read()).toMatchObject({ fullLocalUserConfig: { inputTargetLanguage: 'en' } });
  });

  it.each(['ja', 'zh-CN'])(
    'IT-R1 真实guard新owner取消旧owner后，较新已保存目标%s仍须推进活实例默认值',
    async (target) => {
      const f = await fixture(),
        a = await f.connect('origin'),
        g = guardFixture(a.facade.inputTransport);
      const first = g.start();
      await g.guard.prepare(first, 'ja');
      await g.guard.fetch(first, g.request('ja'));
      g.guard.remember(first);
      const wait = deferred<unknown>(),
        direct = a.commit.getMockImplementation()!;
      let firstResult: unknown;
      a.commit.mockImplementationOnce(async (input) => {
        firstResult = await direct(input);
        return wait.promise;
      });
      const pending = g.guard.commitTarget(first, 'ja');
      await turn();
      expect(f.store.read()).toMatchObject({ revision: 2, values: { inputTargetLanguage: 'ja' } });
      const second = g.start();
      expect(g.guard.check(first)).toBe(false);
      await g.guard.prepare(second, target);
      await g.guard.fetch(second, g.request(target));
      g.guard.remember(second);
      const secondAccepted = await g.guard.commitTarget(second, target);
      expect(f.store.read()).toMatchObject({
        revision: target === 'ja' ? 2 : 3,
        values: { inputTargetLanguage: target },
      });
      wait.resolve(firstResult);
      expect(await pending).toBe(false);
      expect(g.guard.check(second)).toBe(true);
      expect(f.auth.get('origin')).toEqual(a.grant);
      expect(f.calls.filter((x) => x.id === 'origin' && x.code === 'INSTALL')).toHaveLength(1);
      expect.soft(secondAccepted).toBe(true);
      expect
        .soft(await a.read())
        .toMatchObject({ fullLocalUserConfig: { inputTargetLanguage: target } });
      expect(a.facade.readInputTarget()).toBe(target);
      expect(a.changed).toHaveBeenCalledOnce();
    },
  );

  it('IT-R1b 仅A已保存后被真实guard取消，晚回执采纳偏好fact但不复活旧owner', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      g = guardFixture(a.facade.inputTransport);
    const first = g.start();
    await g.guard.prepare(first, 'ja');
    await g.guard.fetch(first, g.request('ja'));
    g.guard.remember(first);
    const wait = deferred<unknown>(),
      direct = a.commit.getMockImplementation()!;
    let result: unknown;
    a.commit.mockImplementationOnce(async (input) => {
      result = await direct(input);
      return wait.promise;
    });
    const pending = g.guard.commitTarget(first, 'ja');
    await turn();
    expect(f.store.read()).toMatchObject({ revision: 2, values: { inputTargetLanguage: 'ja' } });
    g.guard.cancel(first);
    expect(g.guard.check(first)).toBe(false);
    wait.resolve(result);
    expect(await pending).toBe(false);
    expect(g.guard.check(first)).toBe(false);
    expect(await a.read()).toMatchObject({ fullLocalUserConfig: { inputTargetLanguage: 'ja' } });
    expect(a.facade.readInputTarget()).toBe('ja');
    expect(a.changed).toHaveBeenCalledOnce();
    expect(f.save).toHaveBeenCalledOnce();
    expect(f.auth.get('origin')).toEqual(a.grant);
    const fresh = g.start();
    await g.guard.prepare(fresh, 'zh-CN');
    expect(g.guard.fallback(fresh, 'zh-CN')).toBe('ja');
  });

  it('已提交A的晚回执不能跨manual完整刷新写入新实例', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      g = guardFixture(a.facade.inputTransport);
    const first = g.start();
    await g.guard.prepare(first, 'ja');
    await g.guard.fetch(first, g.request('ja'));
    g.guard.remember(first);
    const wait = deferred<unknown>(),
      direct = a.commit.getMockImplementation()!;
    let result: unknown;
    a.commit.mockImplementationOnce(async (input) => {
      result = await direct(input);
      return wait.promise;
    });
    const pending = g.guard.commitTarget(first, 'ja');
    await turn();
    f.store.save(2, {
      ...f.store.read().values,
      inputTargetLanguage: 'en',
      translationTheme: 'paper',
    });
    await f.coordinator.refreshSettings();
    const next = await f.connect('origin');
    wait.resolve(result);
    expect(await pending).toBe(false);
    expect(await next.read()).toMatchObject({
      fullLocalUserConfig: { inputTargetLanguage: 'en', translationTheme: 'paper' },
    });
    expect(f.store.read().revision).toBe(3);
    expect(f.auth.get('origin')).not.toEqual(a.grant);
    expect(a.changed).not.toHaveBeenCalled();
    expect(next.changed).not.toHaveBeenCalled();
  });

  it.each([0, 2])('取消后的已提交回执base=%s不符安装身份不能更新偏好', async (baseRevision) => {
    const f = await fixture(),
      a = await f.connect('origin'),
      g = guardFixture(a.facade.inputTransport);
    const owner = g.start();
    await g.guard.prepare(owner, 'ja');
    await g.guard.fetch(owner, g.request('ja'));
    const wait = deferred<unknown>(),
      direct = a.commit.getMockImplementation()!;
    let result: unknown;
    a.commit.mockImplementationOnce(async (input) => {
      result = await direct(input);
      return wait.promise;
    });
    const pending = g.guard.commitTarget(owner, 'ja');
    await turn();
    g.guard.cancel(owner);
    wait.resolve({ ...(result as TranslationInputTargetResult), baseRevision });
    expect(await pending).toBe(false);
    expect(f.store.read()).toMatchObject({ revision: 2, values: { inputTargetLanguage: 'ja' } });
    expect(a.facade.readInputTarget()).toBe('en');
    expect(a.changed).not.toHaveBeenCalled();
  });

  it('相同revision但未批准的额外设置差量不能获得窄提交授权', async () => {
    const f = await fixture(),
      a = await f.connect('origin'),
      op = await a.begin('target');
    await a.fetch(op);
    const before = f.store.read();
    fs.writeFileSync(
      f.file,
      JSON.stringify({ ...before, values: { ...before.values, translationTheme: 'paper' } }),
    );
    const bytes = fs.readFileSync(f.file);
    await expect(a.facade.inputTransport.commitTarget(op)).rejects.toThrow();
    expect(f.save).not.toHaveBeenCalled();
    expect(fs.readFileSync(f.file)).toEqual(bytes);
    expect(a.facade.readInputTarget()).toBe('en');
  });
});

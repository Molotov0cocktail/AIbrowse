import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import { createClientInputTransport } from '../../src/main/translation/client-input-transport';
import { createFixedClientProtocol } from '../../src/main/translation/client-protocol';
import { createTranslationInputProtocol } from '../../src/shared/types/translation-input';
import { parseTranslationTermReferences } from '../../src/shared/translation-glossary';
import { createTranslationPreloadController } from '../../src/preload/translation';
import { InputTranslationSession } from '../../src/main/translation/input-session';
import {
  DocumentLeases,
  type UserDocumentBinding,
} from '../../src/main/translation/document-leases';
import {
  TranslationTextRuntime,
  type TextTranslationAdapter,
  type TranslationBatch,
} from '../../src/main/translation/text-runtime';
import { RequestCapacity } from '../../src/main/translation/request-capacity';
import { createTranslationClientFacade } from '../../src/main/translation/client-facade';
import { resolveClientInputPolicy } from '../../src/main/translation/client-input-policy';
import type { ClientSettingsSnapshot } from '../../src/main/translation/client-settings';
import { TranslationClientCoordinator } from '../../src/main/translation/client-coordinator';
import type { ClientAssets } from '../../src/main/translation/client-assets';

vi.mock('electron', () => ({ contextBridge: {}, ipcRenderer: {}, webFrame: {} }));
const nonce = 'f'.repeat(32);
const protocol = createFixedClientProtocol(parseTranslationTermReferences);
const inputProtocol = createTranslationInputProtocol();
const batch = {
  sourceLanguage: 'en',
  targetLanguage: 'ja',
  paragraphs: [{ id: 'p0', text: 'synthetic' }],
};
const token = { operationId: 'op', generation: 1 };
const settings: ClientSettingsSnapshot = {
  version: 2,
  revision: 1,
  values: {
    service: 'google',
    sourceLanguage: 'auto',
    targetLanguage: 'ja',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: true },
  },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function transportFixture() {
  const grant = { ...token, service: 'aibrowse-model', targetLanguages: ['ja', 'en'] };
  const translate = vi.fn(async (input: { paragraphs: { id: string; text: string }[] }) => ({
    ok: true as const,
    translations: input.paragraphs,
  }));
  const host = {
    beginInput: vi.fn(async () => grant),
    cancelInput: vi.fn(async () => true),
    translate,
  };
  const transport = createClientInputTransport({
    host,
    protocol,
    inputProtocol,
    isActive: () => true,
    acquire: () => ({ requestId: 'r0', release: vi.fn() }),
  });
  const request = {
    url: 'https://aibrowse-translation.invalid/text',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source_lang: 'en', target_lang: 'ja', text_list: ['synthetic'] }),
  };
  return {
    transport,
    host,
    request,
    begin: () =>
      transport.begin({ operationId: 'op', purpose: 'input', requestedTargetLanguage: 'ja' }),
  };
}
function runtimeFixture(capacity = new RequestCapacity(), adapter?: TextTranslationAdapter) {
  const life = new AbortController();
  const sender = {} as WebContents;
  const frame = {} as WebFrameMain;
  const binding: UserDocumentBinding = {
    identity: {
      tabId: 'review-user',
      webContentsId: 91,
      generation: 1,
      navigationSerial: 1,
      loadSerial: 1,
    },
    webContents: sender,
    mainFrame: frame,
    signal: life.signal,
    isCurrent: () => !life.signal.aborted,
    release: vi.fn(),
  };
  const leases = new DocumentLeases({ observeUserDocument: () => binding });
  const runtime = new TranslationTextRuntime(leases, capacity);
  const translate = vi.fn(async (input: TranslationBatch) => input.paragraphs);
  const page = vi.fn(async (input: TranslationBatch) => input.paragraphs);
  const resolver = vi.fn(async () => adapter ?? { translate });
  const issue = () => {
    const challenge = leases.prepare('review-user')!;
    const lease = leases.acquire(challenge.id, nonce, sender, frame)!;
    const session = new InputTranslationSession({
      signal: lease.signal,
      service: 'bing',
      supportsLanguage: (x) => ['en', 'ja'].includes(x),
      isCurrent: () => !life.signal.aborted,
      resolveAdapter: resolver,
    });
    runtime.grant(lease, adapter ?? { translate: page }, session);
    const auth = { leaseId: lease.id, nonce };
    return { session, lease, auth };
  };
  const initial = issue();
  const event = { sender, senderFrame: frame };
  return {
    runtime,
    leases,
    life,
    event,
    translate,
    page,
    resolver,
    issue,
    ...initial,
    close: () => {
      runtime.dispose();
      leases.dispose();
    },
  };
}
afterEach(() => vi.useRealTimers());

describe('输入路由独立描述符反例', () => {
  it.each(['body', 'headers'] as const)(
    'IR-R1 原HTTP对象的%s访问器在host调用前拒绝且不执行',
    async (field) => {
      const f = transportFixture();
      await f.begin();
      const getter = vi.fn(() => f.request[field]);
      const request = { ...f.request };
      Object.defineProperty(request, field, { get: getter, enumerable: true });
      const result = await f.transport.fetch({ ...token, request }).then(
        () => true,
        () => false,
      );
      expect.soft(getter).not.toHaveBeenCalled();
      expect.soft(result).toBe(false);
      expect.soft(f.host.translate).not.toHaveBeenCalled();
      f.transport.dispose();
    },
  );
  it('IR-R2 preload的输入段落访问器拒绝且不执行', async () => {
    const document = {};
    const invoke = vi.fn(async (channel: string) =>
      channel.endsWith(':translate') ? { ok: true, translations: batch.paragraphs } : true,
    );
    const controller = createTranslationPreloadController({
      mainFrame: true,
      getDocument: () => document,
      readNonce: async () => nonce,
      invoke,
    });
    await controller.onAuthorization({ type: 'grant', leaseId: 'review-lease', nonce });
    invoke.mockClear();
    const getter = vi.fn(() => 'synthetic');
    const paragraph = { id: 'p0', text: 'synthetic' };
    Object.defineProperty(paragraph, 'text', { get: getter, enumerable: true });
    const result = await controller.api.translate({
      ...batch,
      paragraphs: [paragraph],
      requestId: 'r0',
      inputOperation: token,
    });
    expect.soft(getter).not.toHaveBeenCalled();
    expect.soft(result).toEqual({ ok: false, code: 'denied' });
    expect.soft(invoke).not.toHaveBeenCalled();
    controller.dispose();
  });
});

describe('输入路由独立身份、预算与取消反例', () => {
  it.each(['sender', 'frame', 'null-frame', 'nonce'] as const)(
    '实际租约拒绝错误%s的开始/翻译/取消',
    async (field) => {
      const f = runtimeFixture();
      const begin = { ...f.auth, operationId: 'op', requestedTargetLanguage: 'ja' };
      const grant = await f.runtime.beginInput(f.event, begin);
      expect(grant).toEqual({ ...token, service: 'bing', targetLanguages: ['ja', 'en'] });
      const event = {
        ...f.event,
        ...(field === 'sender' ? { sender: {} as WebContents } : {}),
        ...(field === 'frame' ? { senderFrame: {} as WebFrameMain } : {}),
        ...(field === 'null-frame' ? { senderFrame: null } : {}),
      };
      const auth = { ...f.auth, ...(field === 'nonce' ? { nonce: '0'.repeat(32) } : {}) };
      expect(
        await f.runtime.beginInput(event, { ...begin, ...auth, operationId: 'forged' }),
      ).toBeNull();
      expect(
        await f.runtime.translate(event, {
          ...batch,
          ...auth,
          requestId: 'r0',
          inputOperation: token,
        }),
      ).toEqual({ ok: false, code: 'denied' });
      expect(f.runtime.cancelInput(event, { ...auth, ...token })).toBe(false);
      expect(f.session.resolve(token, 'ja')).not.toBeNull();
      expect(f.translate).not.toHaveBeenCalled();
      expect(f.resolver).toHaveBeenCalledOnce();
      f.close();
    },
  );
  it('单个操作取消不影响另一个输入或普通页面，待settle四物理槽仍占用', async () => {
    const pending = deferred<unknown>();
    const signals: AbortSignal[] = [];
    const f = runtimeFixture(undefined, {
      translate: async (_batch, signal) => {
        signals.push(signal);
        return pending.promise;
      },
    });
    for (const operationId of ['op', 'other'])
      await f.runtime.beginInput(f.event, {
        ...f.auth,
        operationId,
        requestedTargetLanguage: 'ja',
      });
    const calls = Array.from({ length: 4 }, (_, i) =>
      f.runtime.translate(f.event, {
        ...batch,
        ...f.auth,
        requestId: `r${i}`,
        ...(i < 2
          ? { inputOperation: token }
          : i === 2
            ? { inputOperation: { operationId: 'other', generation: 2 } }
            : {}),
      }),
    );
    await Promise.resolve();
    expect(f.runtime.cancelInput(f.event, { ...f.auth, ...token })).toBe(true);
    expect(await calls[0]).toEqual({ ok: false, code: 'cancelled' });
    expect(await calls[1]).toEqual({ ok: false, code: 'cancelled' });
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, false, false]);
    expect(
      await f.runtime.translate(f.event, { ...batch, ...f.auth, requestId: 'overflow' }),
    ).toEqual({ ok: false, code: 'budget' });
    pending.resolve(batch.paragraphs);
    expect((await Promise.all(calls)).map((result) => result.ok)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(
      (await f.runtime.translate(f.event, { ...batch, ...f.auth, requestId: 'after-settle' })).ok,
    ).toBe(true);
    f.close();
  });
  it('两个文档取消后重新授权仍占满共享八物理槽直至settle', async () => {
    const capacity = new RequestCapacity();
    const pending = deferred<unknown>();
    const adapter = { translate: async () => pending.promise };
    const docs = [
      runtimeFixture(capacity, adapter),
      runtimeFixture(capacity, adapter),
      runtimeFixture(capacity),
    ];
    const calls: Promise<unknown>[] = [];
    for (const f of docs.slice(0, 2)) {
      await f.runtime.beginInput(f.event, {
        ...f.auth,
        operationId: 'op',
        requestedTargetLanguage: 'ja',
      });
      for (let i = 0; i < 4; i++)
        calls.push(
          f.runtime.translate(f.event, {
            ...batch,
            ...f.auth,
            requestId: `r${i}`,
            inputOperation: token,
          }),
        );
    }
    await Promise.resolve();
    for (const f of docs.slice(0, 2)) f.leases.revoke(f.lease.id);
    expect(
      (await Promise.all(calls)).every((x) => (x as { code: string }).code === 'cancelled'),
    ).toBe(true);
    const fresh = docs[0].issue();
    expect(
      await docs[0].runtime.translate(docs[0].event, {
        ...batch,
        ...fresh.auth,
        requestId: 'new-lease',
      }),
    ).toEqual({ ok: false, code: 'budget' });
    const third = docs[2];
    expect(
      await third.runtime.translate(third.event, { ...batch, ...third.auth, requestId: 'third' }),
    ).toEqual({ ok: false, code: 'budget' });
    pending.resolve(batch.paragraphs);
    await new Promise<void>((done) => setImmediate(done));
    expect(
      (await third.runtime.translate(third.event, { ...batch, ...third.auth, requestId: 'third' }))
        .ok,
    ).toBe(true);
    for (const f of docs) f.close();
  });
  it('同文档换lease和input session不能清零512混合请求预算', async () => {
    const f = runtimeFixture();
    await f.runtime.beginInput(f.event, {
      ...f.auth,
      operationId: 'op',
      requestedTargetLanguage: 'ja',
    });
    for (let i = 0; i < 511; i++)
      expect(
        (
          await f.runtime.translate(f.event, {
            ...batch,
            ...f.auth,
            requestId: `r${i}`,
            ...(i % 2 ? { inputOperation: token } : {}),
          })
        ).ok,
      ).toBe(true);
    f.leases.revoke(f.lease.id);
    const fresh = f.issue();
    await f.runtime.beginInput(f.event, {
      ...fresh.auth,
      operationId: 'op',
      requestedTargetLanguage: 'ja',
    });
    expect(
      (
        await f.runtime.translate(f.event, {
          ...batch,
          ...fresh.auth,
          requestId: 'r0',
          inputOperation: token,
        })
      ).ok,
    ).toBe(true);
    expect(
      await f.runtime.translate(f.event, { ...batch, ...fresh.auth, requestId: 'r1' }),
    ).toEqual({ ok: false, code: 'budget' });
    expect(f.translate.mock.calls.length + f.page.mock.calls.length).toBe(512);
    f.close();
  });
  it('同文档换lease不能清零1Mi累计字符，混合用途共用边界', async () => {
    const f = runtimeFixture();
    const large = {
      ...batch,
      paragraphs: Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, text: 'x'.repeat(8192) })),
    };
    await f.runtime.beginInput(f.event, {
      ...f.auth,
      operationId: 'op',
      requestedTargetLanguage: 'ja',
    });
    for (let i = 0; i < 15; i++)
      expect(
        (
          await f.runtime.translate(f.event, {
            ...large,
            ...f.auth,
            requestId: `r${i}`,
            ...(i % 2 ? { inputOperation: token } : {}),
          })
        ).ok,
      ).toBe(true);
    f.leases.revoke(f.lease.id);
    const fresh = f.issue();
    expect(
      (await f.runtime.translate(f.event, { ...large, ...fresh.auth, requestId: 'last' })).ok,
    ).toBe(true);
    expect(
      await f.runtime.translate(f.event, { ...batch, ...fresh.auth, requestId: 'overflow' }),
    ).toEqual({ ok: false, code: 'budget' });
    f.close();
  });
  it('timeout后四文档物理槽不释放，晚完成不回填', async () => {
    vi.useFakeTimers();
    const pending = deferred<unknown>();
    const f = runtimeFixture(undefined, { translate: async () => pending.promise });
    await f.runtime.beginInput(f.event, {
      ...f.auth,
      operationId: 'op',
      requestedTargetLanguage: 'ja',
    });
    const calls = Array.from({ length: 4 }, (_, i) =>
      f.runtime.translate(f.event, {
        ...batch,
        ...f.auth,
        requestId: `r${i}`,
        inputOperation: token,
      }),
    );
    await vi.advanceTimersByTimeAsync(30000);
    expect(await Promise.all(calls)).toEqual(
      Array.from({ length: 4 }, () => ({ ok: false, code: 'timeout' })),
    );
    expect(
      await f.runtime.translate(f.event, { ...batch, ...f.auth, requestId: 'overflow' }),
    ).toEqual({ ok: false, code: 'budget' });
    pending.resolve(batch.paragraphs);
    await vi.advanceTimersByTimeAsync(0);
    expect(
      (await f.runtime.translate(f.event, { ...batch, ...f.auth, requestId: 'after' })).ok,
    ).toBe(true);
    f.close();
  });
  it('延迟resolver跨租约撤销，旧begin无授权且不会污染新session', async () => {
    const f = runtimeFixture();
    const pending = deferred<TextTranslationAdapter>();
    f.resolver.mockReturnValueOnce(pending.promise);
    const begin = f.runtime.beginInput(f.event, {
      ...f.auth,
      operationId: 'op',
      requestedTargetLanguage: 'ja',
    });
    await Promise.resolve();
    f.leases.revoke(f.lease.id);
    expect(await begin).toBeNull();
    const fresh = f.issue();
    expect(
      await f.runtime.beginInput(f.event, {
        ...fresh.auth,
        operationId: 'op',
        requestedTargetLanguage: 'ja',
      }),
    ).not.toBeNull();
    pending.resolve({ translate: f.translate });
    await new Promise<void>((done) => setImmediate(done));
    expect(
      await f.runtime.translate(f.event, {
        ...batch,
        ...f.auth,
        requestId: 'old',
        inputOperation: token,
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(
      (
        await f.runtime.translate(f.event, {
          ...batch,
          ...fresh.auth,
          requestId: 'new',
          inputOperation: token,
        })
      ).ok,
    ).toBe(true);
    f.close();
  });
  it('begin冻结复制目标/id，adapter不接收nonce/票据/服务或requestId', async () => {
    const f = runtimeFixture();
    const value = { ...f.auth, operationId: 'op', requestedTargetLanguage: 'ja' };
    const begin = f.runtime.beginInput(f.event, value);
    value.operationId = 'mutated';
    value.requestedTargetLanguage = 'en';
    expect(await begin).toEqual({ ...token, service: 'bing', targetLanguages: ['ja', 'en'] });
    expect(
      (
        await f.runtime.translate(f.event, {
          ...batch,
          ...f.auth,
          requestId: 'r0',
          inputOperation: token,
        })
      ).ok,
    ).toBe(true);
    expect(f.translate.mock.calls[0][0]).toEqual(batch);
    expect(JSON.stringify(f.translate.mock.calls)).not.toContain(nonce);
    f.close();
  });
  it.each(['operationId', 'generation'] as const)(
    'typed操作%s getter在runtime中零执行/零resolver',
    async (field) => {
      const f = runtimeFixture();
      const getter = vi.fn(() => token[field]);
      const operation = { ...token };
      Object.defineProperty(operation, field, { enumerable: true, get: getter });
      expect(
        await f.runtime.translate(f.event, {
          ...batch,
          ...f.auth,
          requestId: 'r0',
          inputOperation: operation,
        }),
      ).toEqual({ ok: false, code: 'denied' });
      expect(getter).not.toHaveBeenCalled();
      expect(f.resolver).not.toHaveBeenCalled();
      f.close();
    },
  );
  it('pending cancel不能释放16 resolver槽，30s后仍等物理settle，512墓碑也不清零', async () => {
    vi.useFakeTimers();
    const f = runtimeFixture();
    const pending = deferred<TextTranslationAdapter>();
    f.resolver.mockReturnValue(pending.promise);
    const calls = Array.from({ length: 16 }, (_, i) =>
      f.session.begin({ operationId: `op${i}`, requestedTargetLanguage: 'ja' }),
    );
    await Promise.resolve();
    for (let i = 0; i < 8; i++) f.session.cancel({ operationId: `op${i}` });
    await vi.advanceTimersByTimeAsync(30000);
    expect(await Promise.all(calls)).toEqual(Array.from({ length: 16 }, () => null));
    expect(
      await f.session.begin({ operationId: 'overflow', requestedTargetLanguage: 'ja' }),
    ).toBeNull();
    pending.resolve({ translate: f.translate });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 16; i < 512; i++) expect(f.session.cancel({ operationId: `op${i}` })).toBe(true);
    expect(await f.session.begin({ operationId: 'op0', requestedTargetLanguage: 'ja' })).toBeNull();
    expect(
      await f.session.begin({ operationId: 'overflow', requestedTargetLanguage: 'ja' }),
    ).toBeNull();
    expect(f.resolver).toHaveBeenCalledTimes(16);
    f.close();
  });
});

describe('输入路由独立语种、设置与私有表面', () => {
  it.each([
    ['google', 'pt', 'pt-br', 'pt-PT'],
    ['google', 'pt-PT', 'pt-PT', 'pt'],
    ['bing', 'ku', 'ckb', 'kmr'],
    ['bing', 'kmr', 'kmr', 'ku'],
  ] as const)(
    '%s wire来源%s保持单次映射',
    async (service, wireSource, canonicalSource, wireTarget) => {
      const target =
        service === 'google'
          ? wireTarget === 'pt'
            ? 'pt-br'
            : 'pt'
          : wireTarget === 'ku'
            ? 'ckb'
            : 'ku';
      const translate = vi.fn(
        async (value: {
          sourceLanguage: string;
          targetLanguage: string;
          paragraphs: { id: string; text: string }[];
        }) => ({ ok: true as const, translations: value.paragraphs }),
      );
      const host = {
        beginInput: async () => ({ ...token, service, targetLanguages: [target, 'en'] }),
        cancelInput: async () => true,
        translate,
      };
      const transport = createClientInputTransport({
        host,
        protocol,
        inputProtocol,
        isActive: () => true,
        acquire: () => ({ requestId: 'r0', release: () => undefined }),
      });
      await transport.begin({
        operationId: 'op',
        purpose: 'input',
        requestedTargetLanguage: target,
      });
      const request =
        service === 'google'
          ? {
              url: 'https://translate-pa.googleapis.com/v1/translateHtml',
              method: 'POST',
              headers: {
                'content-type': 'application/json+protobuf',
                'x-goog-api-key': 'aibrowse-public-client',
              },
              body: JSON.stringify([[['synthetic'], wireSource, wireTarget], 'te_lib']),
            }
          : {
              url: `https://edge.microsoft.com/translate/translatetext?from=${wireSource}&to=${wireTarget}&isEnterpriseClient=false`,
              method: 'POST',
              headers: { accept: '*/*', 'content-type': 'application/json' },
              body: '["synthetic"]',
            };
      await transport.fetch({ ...token, request });
      const received = translate.mock.calls[0][0];
      expect(received.sourceLanguage).toBe(canonicalSource);
      expect(received.targetLanguage).toBe(target);
      expect(protocol.mapLanguage(service, received.sourceLanguage)).toBe(wireSource);
      expect(protocol.mapLanguage(service, received.targetLanguage)).toBe(wireTarget);
      transport.dispose();
    },
  );
  it('独立输入服务/回退en/simple默认禁用均来自冻结设置', () => {
    expect(resolveClientInputPolicy(settings)).toEqual({
      service: 'google',
      inputTargetLanguage: 'en',
    });
    expect(
      resolveClientInputPolicy({
        ...settings,
        values: { ...settings.values, inputTranslationService: 'bing', inputTargetLanguage: 'pt' },
      }),
    ).toEqual({ service: 'bing', inputTargetLanguage: 'pt' });
    expect(
      resolveClientInputPolicy({
        ...settings,
        values: { ...settings.values, inputTranslationService: 'inherit' },
      })?.service,
    ).toBe('google');
    for (const values of [
      { popupMode: 'simple' as const },
      { enableInputTranslation: false },
      { popupMode: 'simple' as const, simpleModeDisabledFeatures: ['input'] as 'input'[] },
    ])
      expect(
        resolveClientInputPolicy({ ...settings, values: { ...settings.values, ...values } }),
      ).toBeNull();
    expect(
      resolveClientInputPolicy({
        ...settings,
        values: { ...settings.values, popupMode: 'simple', simpleModeDisabledFeatures: ['hover'] },
      }),
    ).not.toBeNull();
  });
  it('私有inputTransport不挂browser且不能经sendMessage方法名取得', async () => {
    const f = transportFixture();
    const facade = createTranslationClientFacade({
      settings,
      manifest: {},
      documentUrl: 'https://review.test/',
      host: { ...f.host, cancel: async () => true },
      getControlledConfig: async () => ({}),
    });
    expect(Reflect.ownKeys(facade.browser)).toEqual(['runtime', 'storage', 'i18n']);
    expect(Reflect.ownKeys(facade.browser.runtime)).toEqual([
      'id',
      'getManifest',
      'getURL',
      'onMessage',
      'sendMessage',
    ]);
    for (const method of ['beginInput', 'cancelInput', 'inputTransport'])
      await expect(
        facade.browser.runtime.sendMessage({
          from: 'content:main',
          to: 'background:main',
          payload: { method, data: { operationId: 'op' } },
        }),
      ).rejects.toThrow();
    expect(f.host.beginInput).not.toHaveBeenCalled();
    expect(f.host.cancelInput).not.toHaveBeenCalled();
    facade.dispose();
    f.transport.dispose();
  });
  it.each(['foreign-operation', 'foreign-generation', 'third-target'] as const)(
    '私有transport拒绝%s且不占request槽',
    async (mismatch) => {
      const f = transportFixture();
      await f.begin();
      const input = { ...token, request: f.request };
      if (mismatch === 'foreign-operation') input.operationId = 'unknown';
      if (mismatch === 'foreign-generation') input.generation = 2;
      if (mismatch === 'third-target')
        input.request = {
          ...f.request,
          body: JSON.stringify({ source_lang: 'en', target_lang: 'fr', text_list: ['synthetic'] }),
        };
      await expect(f.transport.fetch(input)).rejects.toThrow();
      expect(f.host.translate).not.toHaveBeenCalled();
      f.transport.dispose();
    },
  );
  it('preload等待begin期间nonce变化或pagehide，晚回执不出端口', async () => {
    for (const cause of ['nonce', 'pagehide']) {
      const reply = deferred<unknown>();
      const doc = {};
      let observed = nonce;
      const controller = createTranslationPreloadController({
        mainFrame: true,
        getDocument: () => doc,
        readNonce: async () => observed,
        invoke: async (channel) => (channel.endsWith(':begin-input') ? reply.promise : true),
      });
      await controller.onAuthorization({ type: 'grant', leaseId: 'review-lease', nonce });
      const begin = controller.api.beginInput({ operationId: 'op', requestedTargetLanguage: 'ja' });
      await Promise.resolve();
      if (cause === 'nonce') observed = '0'.repeat(32);
      else controller.dispose();
      reply.resolve({ ...token, service: 'google', targetLanguages: ['ja', 'en'] });
      expect(await begin).toBeNull();
      controller.dispose();
    }
  });
});

function coordinatorFixture() {
  let snapshot = structuredClone(settings);
  let generation = 1;
  let live = true;
  const aborts = new Set<AbortController>();
  const inputSessions: InputTranslationSession[] = [];
  const identities = () => ({
    tabId: 'review-document',
    webContentsId: 92,
    generation,
    navigationSerial: generation,
    loadSerial: generation,
  });
  const execute = vi.fn(async (_world: number, entries: { code: string }[]): Promise<unknown> =>
    entries[0].code.startsWith('INSTALL')
      ? true
      : {
          ok: true,
          data:
            entries[0].code.includes('prepareRefresh') || entries[0].code.includes('getPageStatus')
              ? 'Original'
              : undefined,
        },
  );
  const contents = {
    executeJavaScriptInIsolatedWorld: execute,
    getURL: () => 'https://review.test/',
  } as unknown as WebContents;
  const frame = {} as WebFrameMain;
  const observed = (): UserDocumentBinding | null => {
    if (!live) return null;
    const captured = identities();
    const controller = new AbortController();
    aborts.add(controller);
    return {
      identity: captured,
      webContents: contents,
      mainFrame: frame,
      signal: controller.signal,
      isCurrent: () => !controller.signal.aborted && captured.generation === generation && live,
      release: () => {
        aborts.delete(controller);
        controller.abort();
      },
    };
  };
  const translated = vi.fn(async (value: TranslationBatch) => value.paragraphs);
  const resolveAdapter = vi.fn(async (): Promise<TextTranslationAdapter | null> => ({
    translate: translated,
  }));
  let auth: { leaseId: string; nonce: string } | null = null;
  let leases = 0;
  const bridge = {
    activate: vi.fn(
      async (_tab: string, _adapter: TextTranslationAdapter, input?: InputTranslationSession) => {
        auth = { leaseId: `review-${++leases}`, nonce };
        if (input) inputSessions.push(input);
        return true;
      },
    ),
    deactivate: vi.fn(() => {
      auth = null;
    }),
    getAuthorization: () => auth,
  };
  const built: number[] = [];
  const coordinator = new TranslationClientCoordinator({
    controller: {
      observeUserDocument: observed,
      registerTranslationProjection: () => () => undefined,
    },
    bridge,
    assets: {} as ClientAssets,
    inputLanguages: ['en', 'ja'],
    readSettings: () => snapshot,
    resolveAdapter,
    isOpen: () => true,
    buildScript: (_assets, state) => {
      built.push(state.revision);
      return { script: `INSTALL ${state.revision}`, sha256: 'independent-synthetic', patches: [] };
    },
  });
  return {
    coordinator,
    bridge,
    inputSessions,
    resolveAdapter,
    translated,
    execute,
    built,
    identity: identities,
    save: (enabled = true) => {
      snapshot = {
        ...snapshot,
        revision: snapshot.revision + 1,
        values: { ...snapshot.values, enableInputTranslation: enabled },
      };
    },
    navigate: () => {
      live = false;
      for (const abort of aborts) abort.abort();
      generation++;
      live = true;
    },
  };
}

describe('输入路由刷新独立竞态', () => {
  it('设置关闭再开启的ABA立即取消旧输入，未完成resolver晚到不复活，最新代可工作', async () => {
    const f = coordinatorFixture();
    await f.coordinator.command(f.identity(), 'translatePage');
    const old = f.inputSessions[0];
    const pending = deferred<TextTranslationAdapter | null>();
    f.resolveAdapter.mockReturnValueOnce(pending.promise);
    const begin = old.begin({ operationId: 'op', requestedTargetLanguage: 'ja' });
    await Promise.resolve();
    f.save(false);
    const refresh = f.coordinator.refreshSettings();
    expect(await begin).toBeNull();
    f.save(true);
    const refreshed = f.coordinator.refreshSettings();
    pending.resolve({ translate: f.translated });
    await Promise.all([refresh, refreshed]);
    expect(old.resolve(token, 'ja')).toBeNull();
    expect(await old.begin({ operationId: 'late', requestedTargetLanguage: 'ja' })).toBeNull();
    expect(f.built.at(-1)).toBe(3);
    const latest = f.inputSessions.at(-1)!;
    expect(latest).not.toBe(old);
    const grant = await latest.begin({ operationId: 'op', requestedTargetLanguage: 'ja' });
    expect(grant?.service).toBe('google');
    expect(latest.resolve(token, 'ja')).not.toBeNull();
    await f.coordinator.dispose();
  });
  it('失败还原封闭同文档，但同WebContents新导航identity可重新授权', async () => {
    const f = coordinatorFixture();
    await f.coordinator.command(f.identity(), 'translatePage');
    f.execute.mockImplementation(async (_world, entries) =>
      entries[0].code.includes('prepareRefresh') ? { ok: false } : true,
    );
    f.save();
    await expect(f.coordinator.refreshSettings()).rejects.toThrow();
    await expect(f.coordinator.command(f.identity(), 'translatePage')).rejects.toThrow();
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    f.navigate();
    f.execute.mockImplementation(async (_world, entries) =>
      entries[0].code.startsWith('INSTALL') ? true : { ok: true },
    );
    expect(await f.coordinator.command(f.identity(), 'translatePage')).toBe(true);
    expect(f.bridge.activate).toHaveBeenCalledTimes(2);
    expect(f.built).toEqual([1, 2]);
    await f.coordinator.dispose();
  });
  it('旧原生命令等待中刷新不回传旧状态，refresh完成后可读新实例', async () => {
    const f = coordinatorFixture();
    await f.coordinator.command(f.identity(), 'translatePage');
    const pending = deferred<unknown>();
    let firstStatus = true;
    f.execute.mockImplementation(async (_world, entries) => {
      const code = entries[0].code;
      if (code.startsWith('INSTALL')) return true;
      if (code.includes('getPageStatus') && firstStatus) {
        firstStatus = false;
        return pending.promise;
      }
      return {
        ok: true,
        data:
          code.includes('prepareRefresh') || code.includes('getPageStatus')
            ? 'Original'
            : undefined,
      };
    });
    const query = f.coordinator.command(f.identity(), 'getPageStatus');
    const denied = expect(query).rejects.toThrow();
    await vi.waitFor(() => expect(firstStatus).toBe(false));
    f.save();
    const refreshed = f.coordinator.refreshSettings();
    pending.resolve({ ok: true, data: 'Translated' });
    await denied;
    await refreshed;
    expect(await f.coordinator.command(f.identity(), 'getPageStatus')).toBe('Original');
    await f.coordinator.dispose();
  });
});

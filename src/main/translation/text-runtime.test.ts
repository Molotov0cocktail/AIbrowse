import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import { DocumentLeases, type UserDocumentBinding } from './document-leases';
import { InputTranslationSession } from './input-session';
import { HoverTranslationSession } from './hover-session';
import { SelectionTranslationSession } from './selection-session';
import { SubtitleTranslationSession } from './subtitle-session';
import { RequestCapacity } from './request-capacity';
import {
  TranslationTextRuntime,
  type TextTranslationAdapter,
  type TranslationParagraph,
} from './text-runtime';

function fixture(adapter?: TextTranslationAdapter) {
  const sender = {} as WebContents;
  const frame = {} as WebFrameMain;
  const controller = new AbortController();
  const binding: UserDocumentBinding = {
    identity: {
      tabId: 'user',
      webContentsId: 1,
      generation: 1,
      navigationSerial: 1,
      loadSerial: 1,
    },
    webContents: sender,
    mainFrame: frame,
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
    release: vi.fn(),
  };
  const leases = new DocumentLeases({
    observeUserDocument: (id) => (id === 'user' ? binding : null),
  });
  const nonce = 'a'.repeat(32);
  const challenge = leases.prepare('user')!;
  const lease = leases.acquire(challenge.id, nonce, sender, frame)!;
  const translate = vi.fn(async () => [{ id: 'p1', text: '原文翻译' }]);
  const runtime = new TranslationTextRuntime(leases);
  runtime.grant(lease, adapter ?? { translate });
  const event = { sender, senderFrame: frame };
  const payload = {
    leaseId: lease.id,
    nonce,
    requestId: 'r1',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p1', text: 'Original text' }],
  };
  const cancel = (requestId = 'r1') =>
    runtime.cancel(event, { leaseId: lease.id, nonce, requestId });
  return { runtime, lease, leases, controller, event, payload, translate, cancel };
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function inputFixture(
  inputAdapter?: TextTranslationAdapter,
  pageAdapter?: TextTranslationAdapter,
  capacity?: RequestCapacity,
) {
  const f = fixture(pageAdapter);
  const inputTranslate = vi.fn(async () => [{ id: 'p1', text: '输入翻译' }]);
  const current = vi.fn(() => true);
  const resolveAdapter = vi.fn(async () => inputAdapter ?? { translate: inputTranslate });
  const session = new InputTranslationSession({
    signal: f.controller.signal,
    service: 'bing',
    supportsLanguage: (code) => ['en', 'ja', 'zh-CN'].includes(code),
    isCurrent: current,
    resolveAdapter,
  });
  const runtime = new TranslationTextRuntime(f.leases, capacity);
  runtime.grant(f.lease, pageAdapter ?? { translate: f.translate }, session);
  const auth = { leaseId: f.lease.id, nonce: f.payload.nonce };
  return {
    ...f,
    runtime,
    session,
    auth,
    current,
    inputTranslate,
    resolveAdapter,
    begin: (operationId = 'input-one', requestedTargetLanguage = 'zh-CN') =>
      runtime.beginInput(f.event, { ...auth, operationId, requestedTargetLanguage }),
    close: () => {
      runtime.dispose();
      f.runtime.dispose();
      f.leases.dispose();
    },
  };
}
afterEach(() => {
  vi.useRealTimers();
});

describe('划词主路由共用预算及lazy物理槽', () => {
  function selectionFixture(capacity = new RequestCapacity()) {
    const f = fixture();
    const resolveAdapter = vi.fn(async (): Promise<TextTranslationAdapter | null> => ({
      translate: f.translate,
    }));
    const selection = new SelectionTranslationSession({
      signal: f.controller.signal,
      targetLanguage: 'zh-CN',
      isCurrent: () => true,
      supportsLanguage: () => true,
      readPreference: () => ({
        revision: 0,
        inputTargetLanguage: 'en',
        selectionService: 'aibrowse-model',
      }),
      resolveAdapter,
    });
    const runtime = new TranslationTextRuntime(f.leases, capacity);
    runtime.grant(f.lease, { translate: f.translate }, undefined, undefined, selection);
    const auth = { leaseId: f.lease.id, nonce: f.payload.nonce };
    return {
      ...f,
      runtime,
      selection,
      auth,
      resolveAdapter,
      begin: (operationId = 's') =>
        runtime.beginSelection(f.event, { ...auth, operationId, requestedTargetLanguage: 'zh-CN' }),
      close: () => {
        runtime.dispose();
        f.runtime.dispose();
        f.leases.dispose();
      },
    };
  }
  it('无Key也可begin；用途混合/未知gen/目标越界在预算与resolver前拒绝', async () => {
    const capacity = new RequestCapacity(),
      acquire = vi.spyOn(capacity, 'tryAcquire');
    const f = selectionFixture(capacity);
    f.resolveAdapter.mockResolvedValue(null);
    expect(await f.begin()).not.toBeNull();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    const token = { operationId: 's', generation: 1 };
    for (const extra of [
      { inputOperation: token },
      { hoverOperation: token },
      { targetLanguage: 'en' },
      { selectionOperation: { ...token, generation: 2 } },
    ])
      expect(
        await f.runtime.translate(f.event, { ...f.payload, selectionOperation: token, ...extra }),
      ).toEqual({ ok: false, code: 'denied' });
    expect(acquire).not.toHaveBeenCalled();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    expect(await f.runtime.translate(f.event, { ...f.payload, selectionOperation: token })).toEqual(
      { ok: false, code: 'service-error' },
    );
    f.close();
  });
  it('不听abort的resolver占实际runtime槽至settle，cancel晚resolver不调用adapter', async () => {
    const capacity = new RequestCapacity(1);
    const f = selectionFixture(capacity);
    let done!: (adapter: TextTranslationAdapter) => void;
    f.resolveAdapter.mockReturnValue(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    await f.begin();
    const token = { operationId: 's', generation: 1 };
    const pending = f.runtime.translate(f.event, { ...f.payload, selectionOperation: token });
    await Promise.resolve();
    expect(f.runtime.cancelSelection(f.event, { ...f.auth, ...token })).toBe(true);
    expect(await pending).toEqual({ ok: false, code: 'cancelled' });
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'page' })).toEqual({
      ok: false,
      code: 'budget',
    });
    done({ translate: f.translate });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.translate).not.toHaveBeenCalled();
    expect((await f.runtime.translate(f.event, { ...f.payload, requestId: 'next' })).ok).toBe(true);
    f.close();
  });
  it('累计512/1Mi共用且精确sender/nonce/getter拒绝begin', async () => {
    const f = selectionFixture();
    const payload = { ...f.auth, operationId: 's', requestedTargetLanguage: 'zh-CN' };
    expect(await f.runtime.beginSelection({ ...f.event, senderFrame: null }, payload)).toBeNull();
    expect(await f.runtime.beginSelection(f.event, { ...payload, nonce: 'other' })).toBeNull();
    const getter = vi.fn(() => 's');
    expect(
      await f.runtime.beginSelection(
        f.event,
        Object.defineProperty({ ...payload }, 'operationId', { get: getter }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    await f.begin();
    const token = { operationId: 's', generation: 1 };
    for (let i = 0; i < 512; i++)
      expect(
        (
          await f.runtime.translate(f.event, {
            ...f.payload,
            requestId: `r${i}`,
            ...(i % 2 ? { selectionOperation: token } : {}),
          })
        ).ok,
      ).toBe(true);
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        requestId: 'full',
        selectionOperation: token,
      }),
    ).toEqual({ ok: false, code: 'budget' });
    f.close();
    const g = selectionFixture();
    await g.begin();
    for (let i = 0; i < 128; i++)
      expect(
        (
          await g.runtime.translate(g.event, {
            ...g.payload,
            requestId: `r${i}`,
            paragraphs: [{ id: 'p1', text: 'x'.repeat(8192) }],
            selectionOperation: token,
          })
        ).ok,
      ).toBe(true);
    expect(await g.runtime.translate(g.event, { ...g.payload, requestId: 'full' })).toEqual({
      ok: false,
      code: 'budget',
    });
    g.close();
  });
});

describe('悬停用途与既有运行时隔离', () => {
  function hoverFixture(adapter?: TextTranslationAdapter, capacity = new RequestCapacity()) {
    const f = fixture();
    const translate = vi.fn(async () => [{ id: 'p1', text: '悬停' }]);
    const current = vi.fn(() => true);
    const hover = new HoverTranslationSession({
      signal: f.controller.signal,
      service: 'google',
      targetLanguage: 'zh-CN',
      supportsLanguage: () => true,
      isCurrent: current,
      resolveAdapter: async () => adapter ?? { translate },
    });
    const input = new InputTranslationSession({
      signal: f.controller.signal,
      service: 'bing',
      supportsLanguage: () => true,
      isCurrent: () => true,
      resolveAdapter: async () => adapter ?? { translate },
    });
    const runtime = new TranslationTextRuntime(f.leases, capacity);
    runtime.grant(f.lease, adapter ?? { translate: f.translate }, input, hover);
    const auth = { leaseId: f.lease.id, nonce: f.payload.nonce };
    const begin = (operationId = 'hover') =>
      runtime.beginHover(f.event, { ...auth, operationId, requestedTargetLanguage: 'zh-CN' });
    return {
      ...f,
      runtime,
      hover,
      input,
      hoverTranslate: translate,
      current,
      auth,
      begin,
      close: () => {
        runtime.dispose();
        f.runtime.dispose();
        f.leases.dispose();
      },
    };
  }
  it('悬停输出解析同步重入改变授权后不能返回成功', async () => {
    const wait = deferred();
    const f = hoverFixture({ translate: () => wait.promise });
    await f.begin();
    const pending = f.runtime.translate(f.event, {
      ...f.payload,
      hoverOperation: { operationId: 'hover', generation: 1 },
    });
    wait.resolve([
      new Proxy(
        { id: 'p1', text: '晚输出' },
        {
          ownKeys(target) {
            f.current.mockReturnValue(false);
            return Reflect.ownKeys(target);
          },
        },
      ),
    ]);
    expect((await pending).ok).toBe(false);
    f.close();
  });
  it('悬停字段在无session时拒绝，1Mi字符额度与页面共用', async () => {
    const no = fixture();
    expect(
      await no.runtime.translate(no.event, {
        ...no.payload,
        hoverOperation: { operationId: 'h', generation: 1 },
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(no.translate).not.toHaveBeenCalled();
    no.runtime.dispose();
    no.leases.dispose();
    const f = hoverFixture({ translate: async (batch) => batch.paragraphs });
    await f.begin();
    for (let i = 0; i < 128; i++)
      expect(
        (
          await f.runtime.translate(f.event, {
            ...f.payload,
            requestId: `r${i}`,
            paragraphs: [{ id: 'p1', text: 'x'.repeat(8192) }],
            ...(i % 2 ? { hoverOperation: { operationId: 'hover', generation: 1 } } : {}),
          })
        ).ok,
      ).toBe(true);
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'overflow' })).toEqual({
      ok: false,
      code: 'budget',
    });
    f.close();
  });
  it('悬停独立服务且不授输入成功标记，混合/伪造/越界先于预算拒绝', async () => {
    const capacity = new RequestCapacity();
    const acquire = vi.spyOn(capacity, 'tryAcquire');
    const f = hoverFixture(undefined, capacity);
    const mark = vi.spyOn(f.input, 'markTranslated');
    const grant = (await f.begin())!;
    const token = { operationId: grant.operationId, generation: grant.generation };
    const getter = vi.fn(() => token);
    for (const request of [
      { ...f.payload, hoverOperation: token, inputOperation: token },
      { ...f.payload, inputOperation: token },
      { ...f.payload, hoverOperation: { ...token, generation: 2 } },
      { ...f.payload, hoverOperation: { ...token, service: 'google' } },
      { ...f.payload, hoverOperation: token, targetLanguage: 'en' },
      Object.defineProperty({ ...f.payload }, 'hoverOperation', { get: getter, enumerable: true }),
    ])
      expect(await f.runtime.translate(f.event, request)).toEqual({ ok: false, code: 'denied' });
    expect(acquire).not.toHaveBeenCalled();
    expect(getter).not.toHaveBeenCalled();
    expect((await f.runtime.translate(f.event, { ...f.payload, hoverOperation: token })).ok).toBe(
      true,
    );
    expect(f.hoverTranslate).toHaveBeenCalledOnce();
    expect(mark).not.toHaveBeenCalled();
    expect(f.translate).not.toHaveBeenCalled();
    f.close();
  });
  it('独立cancel只撤hover，页面/输入共享4槽且取消不释放物理在途', async () => {
    const wait = deferred();
    const signals: AbortSignal[] = [];
    const f = hoverFixture({
      translate: async (_batch, signal) => {
        signals.push(signal);
        return wait.promise;
      },
    });
    await f.begin('same');
    await f.runtime.beginInput(f.event, {
      ...f.auth,
      operationId: 'same',
      requestedTargetLanguage: 'zh-CN',
    });
    const token = { operationId: 'same', generation: 1 };
    const requests = [
      f.runtime.translate(f.event, { ...f.payload, requestId: 'hover', hoverOperation: token }),
      f.runtime.translate(f.event, { ...f.payload, requestId: 'input', inputOperation: token }),
      f.runtime.translate(f.event, { ...f.payload, requestId: 'page1' }),
      f.runtime.translate(f.event, { ...f.payload, requestId: 'page2' }),
    ];
    await Promise.resolve();
    expect(f.runtime.cancelHover(f.event, { ...f.auth, ...token })).toBe(true);
    expect(await requests[0]).toEqual({ ok: false, code: 'cancelled' });
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false, false, false]);
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'full' })).toEqual({
      ok: false,
      code: 'budget',
    });
    wait.resolve([{ id: 'p1', text: '完成' }]);
    expect((await Promise.all(requests.slice(1))).every((reply) => reply.ok)).toBe(true);
    expect((await f.runtime.translate(f.event, { ...f.payload, requestId: 'free' })).ok).toBe(true);
    f.close();
  });
  it('跨文档共享8物理槽且总请求额度不因用途切换重置', async () => {
    const capacity = new RequestCapacity();
    const wait = deferred();
    const adapter = { translate: async () => wait.promise };
    const a = hoverFixture(adapter, capacity),
      b = hoverFixture(adapter, capacity),
      c = hoverFixture(adapter, capacity);
    await a.begin();
    await b.begin();
    await c.begin();
    const token = { operationId: 'hover', generation: 1 };
    const requests = [a, b].flatMap((f) =>
      Array.from({ length: 4 }, (_, i) =>
        f.runtime.translate(f.event, { ...f.payload, requestId: `r${i}`, hoverOperation: token }),
      ),
    );
    await Promise.resolve();
    a.runtime.cancelHover(a.event, { ...a.auth, ...token });
    expect(await c.runtime.translate(c.event, { ...c.payload, hoverOperation: token })).toEqual({
      ok: false,
      code: 'budget',
    });
    wait.resolve([{ id: 'p1', text: '完成' }]);
    await Promise.all(requests);
    expect((await c.runtime.translate(c.event, { ...c.payload, hoverOperation: token })).ok).toBe(
      true,
    );
    a.close();
    b.close();
    c.close();
    const f = hoverFixture();
    await f.begin();
    for (let i = 0; i < 512; i++)
      expect(
        (
          await f.runtime.translate(f.event, {
            ...f.payload,
            requestId: `r${i}`,
            ...(i % 2 ? { hoverOperation: token } : {}),
          })
        ).ok,
      ).toBe(true);
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        requestId: 'overflow',
        hoverOperation: token,
      }),
    ).toEqual({ ok: false, code: 'budget' });
    f.close();
  });
  it('begin/cancel拒绝错误sender/frame/nonce/getter；导航期间晚begin归空', async () => {
    const f = hoverFixture();
    const begin = { ...f.auth, operationId: 'one', requestedTargetLanguage: 'zh-CN' };
    for (const event of [
      { sender: {} as WebContents, senderFrame: f.event.senderFrame },
      { sender: f.event.sender, senderFrame: {} as WebFrameMain },
      { ...f.event, senderFrame: null },
    ]) {
      expect(await f.runtime.beginHover(event, begin)).toBeNull();
      expect(f.runtime.cancelHover(event, { ...f.auth, operationId: 'one' })).toBe(false);
    }
    const getter = vi.fn(() => 'one');
    expect(await f.runtime.beginHover(f.event, { ...begin, nonce: 'wrong' })).toBeNull();
    expect(
      await f.runtime.beginHover(
        f.event,
        Object.defineProperty({ ...begin }, 'operationId', { get: getter }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    const wait = deferred();
    vi.spyOn(f.hover, 'begin').mockImplementation(async () => {
      await wait.promise;
      return { operationId: 'one', generation: 1, service: 'google', targetLanguages: ['zh-CN'] };
    });
    const pending = f.runtime.beginHover(f.event, begin);
    f.controller.abort();
    wait.resolve(null);
    expect(await pending).toBeNull();
    f.close();
  });
});

describe('TranslationTextRuntime输入用途与既有预算合流', () => {
  it('只有解析成功且当前真实请求的目标才获得偏好提交标记', async () => {
    const f = inputFixture();
    await f.begin();
    const mark = vi.spyOn(f.session, 'markTranslated');
    const operation = { operationId: 'input-one', generation: 1 };
    expect(
      (await f.runtime.translate(f.event, { ...f.payload, inputOperation: operation })).ok,
    ).toBe(true);
    expect(mark).toHaveBeenCalledExactlyOnceWith(operation, 'zh-CN');
    mark.mockClear();
    f.inputTranslate.mockResolvedValueOnce([]);
    expect(
      (
        await f.runtime.translate(f.event, {
          ...f.payload,
          requestId: 'bad-output',
          inputOperation: operation,
        })
      ).ok,
    ).toBe(false);
    expect(mark).not.toHaveBeenCalled();
    f.close();
  });
  it('取消后的晚成功不能标记偏好目标', async () => {
    const wait = deferred();
    const f = inputFixture({ translate: () => wait.promise });
    await f.begin();
    const mark = vi.spyOn(f.session, 'markTranslated');
    const operation = { operationId: 'input-one', generation: 1 };
    const pending = f.runtime.translate(f.event, { ...f.payload, inputOperation: operation });
    await Promise.resolve();
    f.runtime.cancelInput(f.event, { ...f.auth, ...operation });
    expect((await pending).ok).toBe(false);
    wait.resolve([{ id: 'p1', text: '晚译文' }]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(mark).not.toHaveBeenCalled();
    f.close();
  });
  it('runtime可在begin回执前取消且late resolver不能恢复操作', async () => {
    const d = deferred();
    const f = inputFixture();
    f.resolveAdapter.mockImplementation(async () => {
      await d.promise;
      return { translate: f.inputTranslate };
    });
    const pending = f.begin('pending');
    await Promise.resolve();
    expect(f.runtime.cancelInput(f.event, { ...f.auth, operationId: 'pending' })).toBe(true);
    expect(await pending).toBeNull();
    d.resolve(null);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(await f.begin('pending')).toBeNull();
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        inputOperation: { operationId: 'pending', generation: 1 },
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(f.inputTranslate).not.toHaveBeenCalled();
    f.close();
  });
  it('runtime撤lease同时结束pending begin并撤销已冻结输入route', async () => {
    const d = deferred();
    const f = inputFixture();
    await f.begin('ready');
    const route = f.session.resolve({ operationId: 'ready', generation: 1 }, 'en')!;
    f.resolveAdapter.mockImplementation(async () => {
      await d.promise;
      return { translate: f.inputTranslate };
    });
    const pending = f.begin('pending');
    await Promise.resolve();
    f.runtime.revoke(f.lease.id);
    expect(await pending).toBeNull();
    expect(route.signal.aborted).toBe(true);
    expect(f.session.resolve({ operationId: 'ready', generation: 1 }, 'en')).toBeNull();
    expect(await f.begin('after')).toBeNull();
    d.resolve(null);
    f.close();
  });
  it('没有session时输入字段拒绝，普通页面请求仍成立', async () => {
    const f = fixture();
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        inputOperation: { operationId: 'one', generation: 1 },
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(
      await f.runtime.beginInput(f.event, {
        leaseId: f.lease.id,
        nonce: f.payload.nonce,
        operationId: 'one',
        requestedTargetLanguage: 'en',
      }),
    ).toBeNull();
    expect(f.translate).not.toHaveBeenCalled();
    expect((await f.runtime.translate(f.event, f.payload)).ok).toBe(true);
    f.runtime.dispose();
    f.leases.dispose();
  });
  it('begin与cancel精确校验sender/frame/nonce及闭合字段且不读取getter', async () => {
    const f = inputFixture();
    const begin = { ...f.auth, operationId: 'one', requestedTargetLanguage: 'en' };
    const cancel = { ...f.auth, operationId: 'one' };
    for (const event of [
      { sender: {} as WebContents, senderFrame: f.event.senderFrame },
      { sender: f.event.sender, senderFrame: {} as WebFrameMain },
      { sender: f.event.sender, senderFrame: null },
    ]) {
      expect(await f.runtime.beginInput(event, begin)).toBeNull();
      expect(f.runtime.cancelInput(event, cancel)).toBe(false);
    }
    const getter = vi.fn(() => 'one');
    for (const extra of [
      { nonce: 'b'.repeat(32) },
      { leaseId: 'forged' },
      { service: 'google' },
      { url: 'https://example.test' },
    ]) {
      expect(await f.runtime.beginInput(f.event, { ...begin, ...extra })).toBeNull();
      expect(f.runtime.cancelInput(f.event, { ...cancel, ...extra })).toBe(false);
    }
    expect(
      await f.runtime.beginInput(f.event, {
        ...begin,
        get operationId() {
          return getter();
        },
      }),
    ).toBeNull();
    expect(
      f.runtime.cancelInput(f.event, {
        ...cancel,
        get operationId() {
          return getter();
        },
      }),
    ).toBe(false);
    expect(getter).not.toHaveBeenCalled();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    expect(await f.begin('one', 'en')).not.toBeNull();
    f.close();
  });
  it('冻结输入adapter保持canonical语言与术语引用，页面请求不串服务', async () => {
    const f = inputFixture();
    const grant = await f.begin();
    const inputOperation = { operationId: grant!.operationId, generation: grant!.generation };
    const termRefs = [{ glossaryId: 'custom-one', entryIndex: 0 }];
    expect(
      (await f.runtime.translate(f.event, { ...f.payload, inputOperation, termRefs })).ok,
    ).toBe(true);
    expect((f.inputTranslate.mock.calls[0] as unknown[])[0]).toEqual({
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: f.payload.paragraphs,
      termRefs,
    });
    expect(f.translate).not.toHaveBeenCalled();
    expect((await f.runtime.translate(f.event, { ...f.payload, requestId: 'page' })).ok).toBe(true);
    expect(f.translate).toHaveBeenCalledOnce();
    f.close();
  });
  it('非法inputOperation及未授权目标在预算/物理容量之前拒绝', async () => {
    const capacity = new RequestCapacity(1);
    const acquire = vi.spyOn(capacity, 'tryAcquire');
    const f = inputFixture(undefined, undefined, capacity);
    await f.begin();
    for (const token of [
      undefined,
      null,
      { operationId: 'input-one', generation: 2 },
      { operationId: 'other', generation: 1 },
      { operationId: 'input-one', generation: 1, service: 'google' },
    ])
      expect(await f.runtime.translate(f.event, { ...f.payload, inputOperation: token })).toEqual({
        ok: false,
        code: 'denied',
      });
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        inputOperation: { operationId: 'input-one', generation: 1 },
        targetLanguage: 'ja',
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(acquire).not.toHaveBeenCalled();
    expect(f.inputTranslate).not.toHaveBeenCalled();
    expect(
      (
        await f.runtime.translate(f.event, {
          ...f.payload,
          inputOperation: { operationId: 'input-one', generation: 1 },
          targetLanguage: 'en',
        })
      ).ok,
    ).toBe(true);
    f.close();
  });
  it('两个输入操作和页面共用4并发，取消一个操作不取消其他用途且槽位等底层settle', async () => {
    const d = deferred();
    const signals: AbortSignal[] = [];
    const adapter: TextTranslationAdapter = {
      translate: async (_batch, signal) => {
        signals.push(signal);
        return d.promise;
      },
    };
    const f = inputFixture(adapter, adapter);
    await f.begin('one');
    await f.begin('two');
    const one = { operationId: 'one', generation: 1 };
    const two = { operationId: 'two', generation: 2 };
    const pending = [
      f.runtime.translate(f.event, { ...f.payload, requestId: 'one-a', inputOperation: one }),
      f.runtime.translate(f.event, { ...f.payload, requestId: 'one-b', inputOperation: one }),
      f.runtime.translate(f.event, { ...f.payload, requestId: 'two', inputOperation: two }),
      f.runtime.translate(f.event, { ...f.payload, requestId: 'page' }),
    ];
    await Promise.resolve();
    expect(signals).toHaveLength(4);
    expect(f.runtime.cancelInput(f.event, { ...f.auth, ...one })).toBe(true);
    expect(await Promise.all(pending.slice(0, 2))).toEqual([
      { ok: false, code: 'cancelled' },
      { ok: false, code: 'cancelled' },
    ]);
    expect(signals.map((s) => s.aborted)).toEqual([true, true, false, false]);
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'overflow' })).toEqual({
      ok: false,
      code: 'budget',
    });
    d.resolve([{ id: 'p1', text: '迟到' }]);
    expect((await Promise.all(pending.slice(2))).every((reply) => reply.ok)).toBe(true);
    expect((await f.runtime.translate(f.event, { ...f.payload, requestId: 'after' })).ok).toBe(
      true,
    );
    f.close();
  });
  it('取消先于queued输入调用时不发请求，其他操作仍可请求', async () => {
    const f = inputFixture();
    await f.begin('one');
    await f.begin('two');
    const pending = f.runtime.translate(f.event, {
      ...f.payload,
      inputOperation: { operationId: 'one', generation: 1 },
    });
    expect(f.runtime.cancelInput(f.event, { ...f.auth, operationId: 'one' })).toBe(true);
    expect(await pending).toEqual({ ok: false, code: 'cancelled' });
    expect(f.inputTranslate).not.toHaveBeenCalled();
    expect(
      (
        await f.runtime.translate(f.event, {
          ...f.payload,
          requestId: 'second',
          inputOperation: { operationId: 'two', generation: 2 },
        })
      ).ok,
    ).toBe(true);
    f.close();
  });
  it('512累计请求跨页面/输入/重新begin，不给输入另开账本', async () => {
    const f = inputFixture();
    await f.begin();
    for (let i = 0; i < 512; i++) {
      const extra = i % 2 ? { inputOperation: { operationId: 'input-one', generation: 1 } } : {};
      expect(
        (await f.runtime.translate(f.event, { ...f.payload, ...extra, requestId: `r${i}` })).ok,
      ).toBe(true);
    }
    f.runtime.cancelInput(f.event, { ...f.auth, operationId: 'input-one' });
    await f.begin('second');
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        requestId: 'overflow',
        inputOperation: { operationId: 'second', generation: 2 },
      }),
    ).toEqual({ ok: false, code: 'budget' });
    expect(
      await f.runtime.translate(f.event, { ...f.payload, requestId: 'page-overflow' }),
    ).toEqual({ ok: false, code: 'budget' });
    f.close();
  });
  it('输入消耗的1Mi字符预算同时限制页面后继请求', async () => {
    const f = inputFixture({
      translate: async (batch) => batch.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
    });
    await f.begin();
    const paragraphs = Array.from({ length: 8 }, (_, i) => ({
      id: `p${i}`,
      text: 'a'.repeat(8192),
    }));
    for (let i = 0; i < 16; i++)
      expect(
        (
          await f.runtime.translate(f.event, {
            ...f.payload,
            paragraphs,
            requestId: `full${i}`,
            inputOperation: { operationId: 'input-one', generation: 1 },
          })
        ).ok,
      ).toBe(true);
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'page' })).toEqual({
      ok: false,
      code: 'budget',
    });
    f.close();
  });
  it('设置revision改变后的晚输入结果不回传，旧token不可再准入', async () => {
    const d = deferred();
    const f = inputFixture({ translate: async () => d.promise });
    await f.begin();
    const inputOperation = { operationId: 'input-one', generation: 1 };
    const pending = f.runtime.translate(f.event, { ...f.payload, inputOperation });
    await Promise.resolve();
    f.current.mockReturnValue(false);
    d.resolve([{ id: 'p1', text: '旧设置译文' }]);
    expect(await pending).toEqual({ ok: false, code: 'cancelled' });
    expect(
      await f.runtime.translate(f.event, { ...f.payload, requestId: 'new', inputOperation }),
    ).toEqual({ ok: false, code: 'denied' });
    f.close();
  });
  it('未知操作cancel墓碑防晚begin，伪造cancel不影响后继有效begin', async () => {
    const f = inputFixture();
    expect(f.runtime.cancelInput(f.event, { ...f.auth, operationId: 'late' })).toBe(true);
    expect(await f.begin('late')).toBeNull();
    expect(
      f.runtime.cancelInput(f.event, { ...f.auth, nonce: 'wrong', operationId: 'valid' }),
    ).toBe(false);
    expect(await f.begin('valid')).not.toBeNull();
    f.close();
  });
  it('独立文档输入和页面仍共享同一8物理容量', async () => {
    const capacity = new RequestCapacity();
    const d = deferred();
    const adapter = { translate: async () => d.promise };
    const all = Array.from({ length: 3 }, () => inputFixture(adapter, adapter, capacity));
    for (const f of all) await f.begin();
    const pending = all.slice(0, 2).flatMap((f) =>
      Array.from({ length: 4 }, (_, i) =>
        f.runtime.translate(f.event, {
          ...f.payload,
          requestId: `r${i}`,
          ...(i % 2 ? { inputOperation: { operationId: 'input-one', generation: 1 } } : {}),
        }),
      ),
    );
    await Promise.resolve();
    const third = all[2];
    expect(
      await third.runtime.translate(third.event, {
        ...third.payload,
        inputOperation: { operationId: 'input-one', generation: 1 },
      }),
    ).toEqual({ ok: false, code: 'budget' });
    for (const f of all) f.close();
    expect(
      (await Promise.all(pending)).every((reply) => !reply.ok && reply.code === 'cancelled'),
    ).toBe(true);
    d.resolve([{ id: 'p1', text: '迟到' }]);
  });
});

describe('TranslationTextRuntime', () => {
  it('输入用途在原文档预算内只调用主进程冻结的输入adapter', async () => {
    const f = fixture();
    const input = vi.fn(async () => [{ id: 'p1', text: '输入翻译' }]);
    const inputSignal = new AbortController().signal;
    const inputAdapter = { translate: input };
    const authority = {
      resolve: vi.fn(() => ({ adapter: inputAdapter, signal: inputSignal })),
      markTranslated: vi.fn(() => true),
      dispose: vi.fn(),
    };
    const runtime = new TranslationTextRuntime(f.leases);
    Reflect.apply(runtime.grant, runtime, [f.lease, { translate: f.translate }, authority]);
    expect(
      await runtime.translate(f.event, {
        ...f.payload,
        inputOperation: { operationId: 'input-one', generation: 1 },
      }),
    ).toEqual({ ok: true, translations: [{ id: 'p1', text: '输入翻译' }] });
    expect(input).toHaveBeenCalledOnce();
    expect(authority.markTranslated).toHaveBeenCalledWith(
      { operationId: 'input-one', generation: 1 },
      'zh-CN',
    );
    expect(f.translate).not.toHaveBeenCalled();
    runtime.dispose();
    f.runtime.dispose();
  });

  it('提供输入begin和cancel精确文档入口', () => {
    const f = fixture();
    expect(Reflect.get(f.runtime, 'beginInput')).toBeTypeOf('function');
    expect(Reflect.get(f.runtime, 'cancelInput')).toBeTypeOf('function');
    f.runtime.dispose();
  });

  it('只传递闭合术语引用，拒绝网页伪造术语正文和重复引用', async () => {
    const refs = [{ glossaryId: 'custom-fixture', entryIndex: 0 }];
    const f = fixture();
    expect((await f.runtime.translate(f.event, { ...f.payload, termRefs: refs })).ok).toBe(true);
    expect((f.translate.mock.calls[0] as unknown[])[0]).toMatchObject({ termRefs: refs });
    const bad = fixture();
    for (const extra of [
      { termRefs: [...refs, ...refs] },
      { termRefs: [{ ...refs[0], target: 'forged' }] },
      { terms: [{ source: 'Original', target: 'forged' }] },
    ])
      expect(await bad.runtime.translate(bad.event, { ...bad.payload, ...extra })).toEqual({
        ok: false,
        code: 'denied',
      });
    expect(bad.translate).not.toHaveBeenCalled();
    f.runtime.dispose();
    bad.runtime.dispose();
  });
  it('never revives an old request by granting the same lease to another service', async () => {
    const f = fixture();
    expect((await f.runtime.translate(f.event, f.payload)).ok).toBe(true);
    f.runtime.revoke(f.lease.id);
    const replacement = vi.fn(async () => [{ id: 'p1', text: '另一个服务' }]);
    expect(f.runtime.grant(f.lease, { translate: replacement })).toBe(false);
    expect(await f.runtime.translate(f.event, f.payload)).toEqual({ ok: false, code: 'denied' });
    expect(replacement).not.toHaveBeenCalled();
    f.runtime.dispose();
    f.leases.dispose();
  });
  it('keeps document totals across reauthorization and same-document load serial changes', async () => {
    const f = fixture();
    const second = {
      ...f.lease,
      id: 'reauthorized',
      identity: { ...f.lease.identity, loadSerial: 2 },
    };
    const third = {
      ...f.lease,
      id: 'new-document',
      identity: { ...f.lease.identity, generation: 2 },
    };
    const issued = new Map([f.lease, second, third].map((lease) => [lease.id, lease]));
    const runtime = new TranslationTextRuntime({ validate: (id) => issued.get(id) ?? null });
    const adapter: TextTranslationAdapter = {
      translate: async (batch) => batch.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
    };
    runtime.grant(f.lease, adapter);
    const paragraphs = Array.from({ length: 8 }, (_, i) => ({
      id: `p${i}`,
      text: 'a'.repeat(8192),
    }));
    for (let i = 0; i < 16; i++)
      expect(
        (await runtime.translate(f.event, { ...f.payload, requestId: `full${i}`, paragraphs })).ok,
      ).toBe(true);
    runtime.revoke(f.lease.id);
    runtime.grant(second, adapter);
    expect(await runtime.translate(f.event, { ...f.payload, leaseId: second.id })).toEqual({
      ok: false,
      code: 'budget',
    });
    runtime.revoke(second.id);
    runtime.grant(third, adapter);
    expect((await runtime.translate(f.event, { ...f.payload, leaseId: third.id })).ok).toBe(true);
    runtime.dispose();
    f.runtime.dispose();
    f.leases.dispose();
  });

  it('shares per-document concurrency across multiple active grants', async () => {
    const f = fixture();
    const d = deferred();
    const second = { ...f.lease, id: 'another-grant' };
    const issued = new Map([f.lease, second].map((lease) => [lease.id, lease]));
    const runtime = new TranslationTextRuntime({ validate: (id) => issued.get(id) ?? null });
    const adapter: TextTranslationAdapter = { translate: async () => d.promise };
    runtime.grant(f.lease, adapter);
    runtime.grant(second, adapter);
    const pending = Array.from({ length: 4 }, (_, i) =>
      runtime.translate(f.event, { ...f.payload, requestId: `r${i}` }),
    );
    await Promise.resolve();
    const overflow = runtime.translate(f.event, { ...f.payload, leaseId: second.id });
    await Promise.resolve();
    runtime.dispose();
    const reply = await overflow;
    await Promise.all(pending);
    d.resolve([]);
    f.runtime.dispose();
    f.leases.dispose();
    expect(reply).toEqual({ ok: false, code: 'budget' });
  });
  it('binds an approved service to a fixed user document and exposes only the text protocol', async () => {
    const f = fixture();
    expect(await f.runtime.translate(f.event, f.payload)).toEqual({
      ok: true,
      translations: [{ id: 'p1', text: '原文翻译' }],
    });
    expect(f.translate).toHaveBeenCalledOnce();
    const args = f.translate.mock.calls[0] as unknown as [Record<string, unknown>, AbortSignal];
    expect(Object.keys(args[0]).sort()).toEqual(['paragraphs', 'sourceLanguage', 'targetLanguage']);
    expect(Object.isFrozen(args[0])).toBe(true);
    expect(await f.runtime.translate(f.event, f.payload)).toEqual({ ok: false, code: 'denied' });
    f.runtime.dispose();
  });

  it.each([
    ['extra endpoint', { url: 'https://example.invalid/' }],
    ['extra credential', { apiKey: 'synthetic-key-must-not-forward' }],
    ['wrong nonce', { nonce: 'b'.repeat(32) }],
    ['unknown lease', { leaseId: 'missing' }],
    ['language object', { sourceLanguage: {} }],
    ['auto destination', { targetLanguage: 'auto' }],
    [
      'duplicate paragraphs',
      {
        paragraphs: [
          { id: 'p1', text: 'one' },
          { id: 'p1', text: 'two' },
        ],
      },
    ],
    [
      'extra paragraph field',
      { paragraphs: [{ id: 'p1', text: 'one', url: 'https://example.invalid' }] },
    ],
    ['empty batch', { paragraphs: [] }],
    [
      'too many paragraphs',
      { paragraphs: Array.from({ length: 33 }, (_, i) => ({ id: `p${i}`, text: 'one' })) },
    ],
    ['oversized paragraph', { paragraphs: [{ id: 'p1', text: 'a'.repeat(8193) }] }],
    [
      'oversized batch',
      {
        paragraphs: Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, text: 'a'.repeat(8192) })),
      },
    ],
  ])('rejects %s before calling an adapter', async (_name, change) => {
    const f = fixture();
    expect(await f.runtime.translate(f.event, { ...f.payload, ...change })).toEqual({
      ok: false,
      code: 'denied',
    });
    expect(f.translate).not.toHaveBeenCalled();
    f.runtime.dispose();
  });

  it('rejects other tabs, child frames and missing frames despite identical request data', async () => {
    const f = fixture();
    for (const event of [
      { sender: {} as WebContents, senderFrame: f.event.senderFrame },
      { sender: f.event.sender, senderFrame: {} as WebFrameMain },
      { sender: f.event.sender, senderFrame: null },
    ]) {
      expect(await f.runtime.translate(event, f.payload)).toEqual({ ok: false, code: 'denied' });
    }
    expect(f.translate).not.toHaveBeenCalled();
    f.runtime.dispose();
  });

  it.each([
    [[]],
    [[{ id: 'wrong', text: 'value' }]],
    [[{ id: 'p1', text: 'value', key: 'synthetic-secret' }]],
    [[{ id: 'p1', text: '' }]],
    [[{ id: 'p1', text: 'a'.repeat(32769) }]],
    [{ translations: [{ id: 'p1', text: 'value' }] }],
  ])('rejects incomplete, oversized or non-closed adapter output %#', async (output) => {
    const f = fixture({ translate: async () => output });
    expect(await f.runtime.translate(f.event, f.payload)).toEqual({
      ok: false,
      code: 'service-error',
    });
    f.runtime.dispose();
  });

  it('does not echo adapter failures or mutate input, even with hostile property access', async () => {
    const f = fixture({
      translate: async () => {
        throw new Error('synthetic-key-and-private-body');
      },
    });
    expect(await f.runtime.translate(f.event, f.payload)).toEqual({
      ok: false,
      code: 'service-error',
    });
    const evil = {
      ...f.payload,
      get paragraphs(): never {
        throw new Error('private');
      },
    };
    expect(await f.runtime.translate(f.event, evil)).toEqual({ ok: false, code: 'denied' });
    f.runtime.dispose();
  });

  it('revokes on navigation and discards a late result even if the service ignores cancellation', async () => {
    const d = deferred();
    let signal: AbortSignal | undefined;
    const f = fixture({
      translate: async (_batch, current) => {
        signal = current;
        return d.promise;
      },
    });
    const reply = f.runtime.translate(f.event, f.payload);
    await Promise.resolve();
    f.controller.abort();
    expect(signal?.aborted).toBe(true);
    expect(await reply).toEqual({ ok: false, code: 'cancelled' });
    d.resolve([{ id: 'p1', text: 'late secret' }]);
    await Promise.resolve();
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'r2' })).toEqual({
      ok: false,
      code: 'denied',
    });
    f.runtime.dispose();
  });

  it('holds concurrency capacity for cancelled operations until the underlying promises settle', async () => {
    const d = deferred();
    const f = fixture({ translate: async () => d.promise });
    const replies = Array.from({ length: 4 }, (_, index) =>
      f.runtime.translate(f.event, { ...f.payload, requestId: `r${index}` }),
    );
    await Promise.resolve();
    for (let index = 0; index < 4; index++) expect(f.cancel(`r${index}`)).toBe(true);
    expect(await Promise.all(replies)).toEqual(
      Array.from({ length: 4 }, () => ({ ok: false, code: 'cancelled' })),
    );
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'r4' })).toEqual({
      ok: false,
      code: 'budget',
    });
    d.resolve([{ id: 'p1', text: 'late' }]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'r4' })).toEqual({
      ok: true,
      translations: [{ id: 'p1', text: 'late' }],
    });
    f.runtime.dispose();
  });

  it('times out without exposing late output and bounds errors after disposal', async () => {
    vi.useFakeTimers();
    const d = deferred();
    const f = fixture({ translate: async () => d.promise });
    const pending = f.runtime.translate(f.event, f.payload);
    await vi.advanceTimersByTimeAsync(30000);
    expect(await pending).toEqual({ ok: false, code: 'timeout' });
    f.runtime.dispose();
    f.runtime.dispose();
    expect(f.runtime.grant(f.lease, { translate: async () => [] })).toBe(false);
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'after' })).toEqual({
      ok: false,
      code: 'denied',
    });
    d.resolve([]);
  });

  it('rejects forged cancellation and keeps request ids consumed after errors', async () => {
    const d = deferred();
    const f = fixture({ translate: async () => d.promise });
    const pending = f.runtime.translate(f.event, f.payload);
    await Promise.resolve();
    expect(
      f.runtime.cancel(
        { sender: {} as WebContents, senderFrame: f.event.senderFrame },
        { leaseId: f.lease.id, nonce: f.payload.nonce, requestId: 'r1' },
      ),
    ).toBe(false);
    expect(
      f.runtime.cancel(f.event, {
        leaseId: f.lease.id,
        nonce: f.payload.nonce,
        requestId: 'r1',
        url: 'extra',
      }),
    ).toBe(false);
    expect(f.cancel()).toBe(true);
    expect(await pending).toEqual({ ok: false, code: 'cancelled' });
    expect(await f.runtime.translate(f.event, f.payload)).toEqual({ ok: false, code: 'denied' });
    d.resolve([]);
    f.runtime.dispose();
  });

  it('does not truncate source text when the document character budget is exhausted', async () => {
    const f = fixture({
      translate: async (batch) =>
        batch.paragraphs.map((p): TranslationParagraph => ({ id: p.id, text: 'translation' })),
    });
    const paragraphs = Array.from({ length: 8 }, (_, i) => ({
      id: `p${i}`,
      text: 'a'.repeat(8192),
    }));
    for (let index = 0; index < 16; index++)
      expect(
        (await f.runtime.translate(f.event, { ...f.payload, paragraphs, requestId: `b${index}` }))
          .ok,
      ).toBe(true);
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'exhausted' })).toEqual({
      ok: false,
      code: 'budget',
    });
    f.runtime.dispose();
  });

  it('bounds total requests independently of characters', async () => {
    const f = fixture();
    for (let index = 0; index < 512; index++) {
      expect(
        (await f.runtime.translate(f.event, { ...f.payload, requestId: `b${index}` })).ok,
      ).toBe(true);
    }
    expect(await f.runtime.translate(f.event, { ...f.payload, requestId: 'exhausted' })).toEqual({
      ok: false,
      code: 'budget',
    });
    f.runtime.dispose();
  });

  it('does not invoke a service when the document is revoked before the queued call starts', async () => {
    const f = fixture();
    const pending = f.runtime.translate(f.event, f.payload);
    f.controller.abort();
    expect(await pending).toEqual({ ok: false, code: 'cancelled' });
    expect(f.translate).not.toHaveBeenCalled();
    f.runtime.dispose();
  });

  it('enforces the global limit across independently granted documents', async () => {
    const d = deferred();
    const fixtures = Array.from({ length: 3 }, () => fixture());
    const byId = new Map(fixtures.map((f) => [f.lease.id, f]));
    const runtime = new TranslationTextRuntime({
      validate: (id, nonce, sender, frame) =>
        byId.get(id)?.leases.validate(id, nonce, sender, frame) ?? null,
    });
    for (const f of fixtures) runtime.grant(f.lease, { translate: async () => d.promise });
    const pending = fixtures
      .slice(0, 2)
      .flatMap((f) =>
        Array.from({ length: 4 }, (_, index) =>
          runtime.translate(f.event, { ...f.payload, requestId: `batch${index}` }),
        ),
      );
    await Promise.resolve();
    expect(await runtime.translate(fixtures[2].event, fixtures[2].payload)).toEqual({
      ok: false,
      code: 'budget',
    });
    runtime.dispose();
    expect(
      (await Promise.all(pending)).every((reply) => !reply.ok && reply.code === 'cancelled'),
    ).toBe(true);
    d.resolve([]);
    for (const f of fixtures) {
      f.runtime.dispose();
      f.leases.dispose();
    }
  });
});

describe('字幕purpose与真实lease/shared capacity整合', () => {
  const start = (operationId = 'subtitle_one') => ({
    operationId,
    mediaId: 'media',
    trackId: 'track',
    trackRevision: 1,
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    cues: [{ id: 'p1', start: 0, end: 2, text: 'Original text' }],
  });
  function subtitleFixture(delegate?: TextTranslationAdapter, capacity = new RequestCapacity()) {
    const f = fixture();
    const translate = vi.fn(async () => [{ id: 'p1', text: '字幕译文' }]);
    const resolveAdapter = vi.fn(async () => delegate ?? { translate });
    const subtitle = new SubtitleTranslationSession({
      signal: f.controller.signal,
      service: 'bing',
      targetLanguage: 'zh-CN',
      isCurrent: () => !f.controller.signal.aborted,
      supportsLanguage: () => true,
      resolveAdapter,
    });
    const runtime = new TranslationTextRuntime(f.leases, capacity);
    runtime.grant(f.lease, { translate: f.translate }, undefined, undefined, undefined, subtitle);
    const auth = { leaseId: f.lease.id, nonce: f.payload.nonce };
    return {
      ...f,
      runtime,
      subtitle,
      translate,
      resolveAdapter,
      auth,
      begin: (operationId = 'subtitle_one') =>
        runtime.beginSubtitle(f.event, { ...auth, ...start(operationId) }),
      close: () => {
        runtime.dispose();
        f.runtime.dispose();
        f.leases.dispose();
      },
    };
  }
  it('无字幕session的operation不得回退普通adapter', async () => {
    const f = fixture();
    expect(
      await f.runtime.beginSubtitle(f.event, {
        leaseId: f.lease.id,
        nonce: f.payload.nonce,
        ...start(),
      }),
    ).toBeNull();
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        subtitleOperation: { operationId: 'x', generation: 1 },
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(f.translate).not.toHaveBeenCalled();
    f.runtime.dispose();
    f.leases.dispose();
  });
  it('四purpose严格互斥，错目录/语言/termRefs在Provider和预算前拒绝', async () => {
    const capacity = new RequestCapacity(),
      acquire = vi.spyOn(capacity, 'tryAcquire');
    const f = subtitleFixture(undefined, capacity),
      grant = await f.begin();
    const token = { operationId: grant!.operationId, generation: grant!.generation };
    const payload = { ...f.payload, subtitleOperation: token };
    for (const extra of [
      { inputOperation: token },
      { hoverOperation: token },
      { selectionOperation: token },
      { paragraphs: [{ id: 'p1', text: 'Changed' }] },
      { paragraphs: [{ id: 'unknown', text: 'Original text' }] },
      { sourceLanguage: 'auto' },
      { targetLanguage: 'ja' },
      { termRefs: [] },
      { mediaId: 'forged' },
      { subtitleOperation: { ...token, generation: token.generation + 1 } },
    ])
      expect(await f.runtime.translate(f.event, { ...payload, ...extra })).toEqual({
        ok: false,
        code: 'denied',
      });
    expect(acquire).not.toHaveBeenCalled();
    expect(f.translate).not.toHaveBeenCalled();
    expect(await f.runtime.translate(f.event, payload)).toEqual({
      ok: true,
      translations: [{ id: 'p1', text: '字幕译文' }],
    });
    expect(f.resolveAdapter).toHaveBeenCalledOnce();
    expect(f.translate).toHaveBeenCalledOnce();
    f.close();
  });
  it('begin/cancel绑定sender、main frame、nonce，取消先到形成不可复用tombstone', async () => {
    const f = subtitleFixture();
    const begin = { ...f.auth, ...start() };
    for (const event of [
      { ...f.event, sender: {} as WebContents },
      { ...f.event, senderFrame: {} as WebFrameMain },
      { ...f.event, senderFrame: null },
    ])
      expect(await f.runtime.beginSubtitle(event, begin)).toBeNull();
    expect(await f.runtime.beginSubtitle(f.event, { ...begin, nonce: 'wrong' })).toBeNull();
    expect(
      await f.runtime.beginSubtitle(f.event, { ...begin, url: 'https://outside.invalid' }),
    ).toBeNull();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    expect(f.runtime.cancelSubtitle(f.event, { ...f.auth, operationId: 'subtitle_one' })).toBe(
      true,
    );
    expect(await f.begin()).toBeNull();
    f.close();
  });
  it('cancel立即返回但subtitle/普通翻译共享物理槽直到不合作adapter实际settle', async () => {
    const held = deferred(),
      capacity = new RequestCapacity(1);
    const f = subtitleFixture({ translate: () => held.promise }, capacity),
      grant = await f.begin();
    const token = { operationId: grant!.operationId, generation: grant!.generation };
    const work = f.runtime.translate(f.event, { ...f.payload, subtitleOperation: token });
    await Promise.resolve();
    expect(f.runtime.cancelSubtitle(f.event, { ...f.auth, ...token })).toBe(true);
    expect(await work).toEqual({ ok: false, code: 'cancelled' });
    expect(
      await f.runtime.translate(f.event, { ...f.payload, requestId: 'ordinary_held' }),
    ).toEqual({ ok: false, code: 'budget' });
    expect(f.translate).not.toHaveBeenCalled();
    held.resolve([{ id: 'p1', text: 'LATE' }]);
    await vi.waitFor(async () =>
      expect(
        await f.runtime.translate(f.event, { ...f.payload, requestId: 'ordinary_after' }),
      ).toEqual({ ok: true, translations: [{ id: 'p1', text: '原文翻译' }] }),
    );
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        requestId: 'old_generation',
        subtitleOperation: token,
      }),
    ).toEqual({ ok: false, code: 'denied' });
    f.close();
  });
  it('新媒体操作代撤旧，在途结果不能变成新目录结果', async () => {
    const held = deferred(),
      f = subtitleFixture({ translate: () => held.promise });
    const first = await f.begin(),
      token = { operationId: first!.operationId, generation: first!.generation };
    const work = f.runtime.translate(f.event, { ...f.payload, subtitleOperation: token });
    await Promise.resolve();
    const second = await f.runtime.beginSubtitle(f.event, {
      ...f.auth,
      ...start('next'),
      mediaId: 'new_media',
    });
    expect(second!.generation).toBeGreaterThan(first!.generation);
    expect(await work).toEqual({ ok: false, code: 'cancelled' });
    held.resolve([{ id: 'p1', text: 'OLD-MEDIA' }]);
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        requestId: 'old',
        subtitleOperation: token,
      }),
    ).toEqual({ ok: false, code: 'denied' });
    f.close();
  });
  it('begin待解析时文档退役，迟到delegate不能复活lease', async () => {
    let finish!: (value: TextTranslationAdapter) => void;
    const f = subtitleFixture();
    f.resolveAdapter.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = f.begin();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    f.controller.abort();
    expect(await pending).toBeNull();
    finish({ translate: f.translate });
    await Promise.resolve();
    expect(
      await f.runtime.translate(f.event, {
        ...f.payload,
        subtitleOperation: { operationId: 'subtitle_one', generation: 1 },
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(f.translate).not.toHaveBeenCalled();
    f.close();
  });
});

it('字幕重复begin拒绝不会取消已成立的同ID当前operation', async () => {
  const f = fixture(),
    subtitle = new SubtitleTranslationSession({
      signal: f.controller.signal,
      service: 'google',
      targetLanguage: 'zh-CN',
      isCurrent: () => true,
      supportsLanguage: () => true,
      resolveAdapter: async () => ({ translate: f.translate }),
    });
  const runtime = new TranslationTextRuntime(f.leases);
  runtime.grant(f.lease, { translate: f.translate }, undefined, undefined, undefined, subtitle);
  const auth = { leaseId: f.lease.id, nonce: f.payload.nonce },
    source = {
      operationId: 's',
      mediaId: 'media',
      trackId: 'track',
      trackRevision: 1,
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      cues: [{ id: 'p1', start: 0, end: 2, text: 'Original text' }],
    };
  const grant = await runtime.beginSubtitle(f.event, { ...auth, ...source });
  const token = { operationId: grant!.operationId, generation: grant!.generation };
  expect(await runtime.beginSubtitle(f.event, { ...auth, ...source })).toBeNull();
  expect(await runtime.translate(f.event, { ...f.payload, subtitleOperation: token })).toEqual({
    ok: true,
    translations: [{ id: 'p1', text: '原文翻译' }],
  });
  runtime.dispose();
  f.runtime.dispose();
  f.leases.dispose();
});

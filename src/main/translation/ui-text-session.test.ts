import { afterEach, expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import type { DocumentLease } from './document-leases';
import {
  TranslationTextRuntime,
  type TextTranslationAdapter,
  type TranslationBatch,
} from './text-runtime';
import { RequestCapacity } from './request-capacity';
import { UiTextSession } from './ui-text-session';

afterEach(() => vi.useRealTimers());
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const selection = {
  sourceLanguage: 'auto',
  targetLanguages: ['zh-CN', 'fr'],
  services: ['google', 'bing', 'aibrowse-model'],
};
function fixture(
  options: {
    capacity?: RequestCapacity;
    resolveAdapter?: (
      service: 'google' | 'bing' | 'aibrowse-model',
    ) => Promise<TextTranslationAdapter | null>;
  } = {},
) {
  const controller = new AbortController();
  let current = true;
  const adapter = {
    translate: vi.fn(async (batch: TranslationBatch) =>
      batch.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
    ),
  };
  const session = new UiTextSession({
    capacity: options.capacity ?? new RequestCapacity(),
    isCurrent: () => current,
    resolveAdapter: options.resolveAdapter ?? (async () => adapter),
    signal: controller.signal,
  });
  const { generation } = session.begin(selection);
  const request = {
    generation,
    requestId: 'r1',
    service: 'google',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p1', text: 'source' }],
  };
  return {
    session,
    controller,
    request,
    adapter,
    retire: () => {
      current = false;
    },
  };
}

it('真实选集冻结，多服务语种可用，恶意字段和越界组合拒绝', async () => {
  const f = fixture();
  for (const change of [
    { generation: 0 },
    { service: 'evil' },
    { sourceLanguage: 'en!' },
    { targetLanguage: 'de' },
    { termRefs: [] },
    { url: 'https://invalid/' },
    { paragraphs: [{ id: 'p1', text: 'x', html: '<b>' }] },
  ])
    expect(await f.session.translate({ ...f.request, ...change })).toEqual({
      ok: false,
      code: 'denied',
    });
  expect(f.adapter.translate).not.toHaveBeenCalled();
  expect((await f.session.translate(f.request)).ok).toBe(true);
  expect(await f.session.translate(f.request)).toEqual({ ok: false, code: 'denied' });
  expect(
    (
      await f.session.translate({
        ...f.request,
        requestId: 'r2',
        service: 'bing',
        targetLanguage: 'fr',
      })
    ).ok,
  ).toBe(true);
  f.session.dispose();
});

it('begin闭合且无重复，失败不撤销原代；clear之后只能新begin', async () => {
  const f = fixture();
  for (const invalid of [
    { ...selection, services: ['google', 'google'] },
    { ...selection, targetLanguages: ['auto'] },
    { ...selection, targetLanguages: ['en', 'fr', 'de', 'es', 'ja'] },
    { ...selection, extra: true },
    { ...selection, services: [] },
  ])
    expect(() => f.session.begin(invalid)).toThrow();
  expect((await f.session.translate(f.request)).ok).toBe(true);
  f.session.clear();
  expect(await f.session.translate({ ...f.request, requestId: 'next' })).toEqual({
    ok: false,
    code: 'denied',
  });
  expect(f.session.begin(selection).generation).toBeGreaterThan(f.request.generation);
  f.session.dispose();
});

it('新begin取消旧代但忽略abort的物理调用继续占局部槽，排水等待真实结束', async () => {
  const pending = deferred<unknown>();
  const translate = vi.fn(async () => pending.promise);
  const f = fixture({ resolveAdapter: async () => ({ translate }) });
  const replies = Array.from({ length: 4 }, (_, i) =>
    f.session.translate({ ...f.request, requestId: 'r' + i }),
  );
  await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(4));
  const next = f.session.begin(selection);
  expect(await Promise.all(replies)).toEqual(
    Array.from({ length: 4 }, () => ({ ok: false, code: 'cancelled' })),
  );
  expect(
    await f.session.translate({ ...f.request, generation: next.generation, requestId: 'fresh' }),
  ).toEqual({ ok: false, code: 'budget' });
  let drained = false;
  const drain = f.session.drain().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  pending.resolve([{ id: 'p1', text: 'late' }]);
  await drain;
  expect(drained).toBe(true);
  expect(
    (await f.session.translate({ ...f.request, generation: next.generation, requestId: 'fresh' }))
      .ok,
  ).toBe(true);
  f.session.dispose();
});

it('占槽包含异步resolver，关闭后晚adapter不调用', async () => {
  const pending = deferred<TextTranslationAdapter | null>();
  const adapter = { translate: vi.fn(async () => [{ id: 'p1', text: 'late' }]) };
  const capacity = new RequestCapacity(1);
  const f = fixture({ capacity, resolveAdapter: async () => pending.promise });
  const reply = f.session.translate(f.request);
  await Promise.resolve();
  f.controller.abort();
  expect(await reply).toEqual({ ok: false, code: 'cancelled' });
  expect(capacity.tryAcquire()).toBeNull();
  pending.resolve(adapter);
  await f.session.drain();
  expect(adapter.translate).not.toHaveBeenCalled();
  const release = capacity.tryAcquire();
  expect(release).not.toBeNull();
  release!();
});

it('超时立即回固定结果，但物理请求settle前不释放槽', async () => {
  vi.useFakeTimers();
  const pending = deferred<unknown>();
  const capacity = new RequestCapacity(1);
  const f = fixture({
    capacity,
    resolveAdapter: async () => ({ translate: async () => pending.promise }),
  });
  const reply = f.session.translate(f.request);
  await vi.advanceTimersByTimeAsync(30000);
  expect(await reply).toEqual({ ok: false, code: 'timeout' });
  expect(capacity.tryAcquire()).toBeNull();
  pending.resolve([]);
  await f.session.drain();
  const release = capacity.tryAcquire();
  expect(release).not.toBeNull();
  release!();
  f.session.dispose();
});

it('累计512次和1Mi字符不因begin/clear重置', async () => {
  const f = fixture();
  for (let i = 0; i < 512; i++) {
    const { generation } = f.session.begin(selection);
    expect((await f.session.translate({ ...f.request, generation })).ok).toBe(true);
  }
  f.session.clear();
  expect(await f.session.translate({ ...f.request, ...f.session.begin(selection) })).toEqual({
    ok: false,
    code: 'budget',
  });
  f.session.dispose();
  const large = fixture();
  const paragraphs = Array.from({ length: 8 }, (_, i) => ({
    id: 'p' + i,
    text: '中'.repeat(8192),
  }));
  for (let i = 0; i < 16; i++)
    expect(
      (
        await large.session.translate({
          ...large.request,
          ...large.session.begin(selection),
          paragraphs,
        })
      ).ok,
    ).toBe(true);
  expect(
    await large.session.translate({ ...large.request, ...large.session.begin(selection) }),
  ).toEqual({ ok: false, code: 'budget' });
  large.session.dispose();
});

it('取消只当前代和正确ID；退役、坏输出与raw错误均不泄漏', async () => {
  for (const output of [
    [{ id: 'wrong', text: 'x' }],
    [{ id: 'p1', text: 'x', html: '<img>' }],
    [],
    [{ id: 'p1', text: 'x'.repeat(32769) }],
  ]) {
    const f = fixture({ resolveAdapter: async () => ({ translate: async () => output }) });
    expect(await f.session.translate(f.request)).toEqual({ ok: false, code: 'service-error' });
    f.session.dispose();
  }
  const f = fixture({
    resolveAdapter: async () => {
      throw Error('private provider raw');
    },
  });
  expect(await f.session.translate(f.request)).toEqual({ ok: false, code: 'service-error' });
  expect(f.session.cancel({ generation: 0 })).toBe(false);
  expect(f.session.cancel({ generation: f.request.generation, requestId: 'unknown' })).toBe(false);
  expect(f.session.cancel({ generation: f.request.generation, extra: true })).toBe(false);
  f.retire();
  expect(() => f.session.begin(selection)).toThrow();
  f.session.dispose();
});

it('网页和侧栏共用八个真实槽，网页四个加侧栏四个后均不得越额', async () => {
  const capacity = new RequestCapacity();
  const pending = deferred<unknown>();
  const adapter = { translate: vi.fn(async () => pending.promise) };
  const sender = {} as WebContents,
    frame = {} as WebFrameMain;
  const life = new AbortController();
  const lease = {
    id: 'lease',
    nonce: 'n'.repeat(32),
    identity: { tabId: 'tab', webContentsId: 1, generation: 1, navigationSerial: 1, loadSerial: 1 },
    signal: life.signal,
  } as DocumentLease;
  const runtime = new TranslationTextRuntime({ validate: () => lease }, capacity);
  runtime.grant(lease, adapter);
  const f = fixture({ capacity, resolveAdapter: async () => adapter });
  const event = { sender, senderFrame: frame };
  const content = {
    leaseId: lease.id,
    nonce: 'n'.repeat(32),
    sourceLanguage: 'auto',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p1', text: 'content' }],
  };
  const contentReplies = Array.from({ length: 4 }, (_, i) =>
    runtime.translate(event, { ...content, requestId: 'c' + i }),
  );
  const uiReplies = Array.from({ length: 4 }, (_, i) =>
    f.session.translate({ ...f.request, requestId: 'u' + i }),
  );
  await vi.waitFor(() => expect(adapter.translate).toHaveBeenCalledTimes(8));
  const second = fixture({ capacity, resolveAdapter: async () => adapter });
  expect(await second.session.translate(second.request)).toEqual({ ok: false, code: 'budget' });
  runtime.dispose();
  f.session.dispose();
  await Promise.all([...contentReplies, ...uiReplies]);
  expect(await second.session.translate(second.request)).toEqual({ ok: false, code: 'budget' });
  pending.resolve([{ id: 'p1', text: 'translated' }]);
  await f.session.drain();
  await Promise.resolve();
  expect((await second.session.translate(second.request)).ok).toBe(true);
  second.session.dispose();
});

it('自动源语言允许合法检测结果，明确源语言和目标语义名必须保持', async () => {
  const f = fixture();
  expect((await f.session.translate({ ...f.request, sourceLanguage: 'en' })).ok).toBe(true);
  expect(
    (
      await f.session.translate({
        ...f.request,
        requestId: 'second',
        sourceLanguage: 'zh-CN',
        targetLanguage: 'fr',
      })
    ).ok,
  ).toBe(true);
  const { generation } = f.session.begin({ ...selection, sourceLanguage: 'en' });
  expect(await f.session.translate({ ...f.request, generation, sourceLanguage: 'auto' })).toEqual({
    ok: false,
    code: 'denied',
  });
  expect(
    await f.session.translate({
      ...f.request,
      generation,
      sourceLanguage: 'en',
      targetLanguage: 'zh-Hans',
    }),
  ).toEqual({ ok: false, code: 'denied' });
  expect((await f.session.translate({ ...f.request, generation, sourceLanguage: 'en' })).ok).toBe(
    true,
  );
  f.session.dispose();
});

it('精确取消一个请求不影响同代另一个，旧代取消不能作用于重用ID', async () => {
  const pending = deferred<unknown>();
  const adapter = { translate: vi.fn(async () => pending.promise) };
  const f = fixture({ resolveAdapter: async () => adapter });
  const first = f.session.translate(f.request);
  const second = f.session.translate({ ...f.request, requestId: 'r2' });
  await vi.waitFor(() => expect(adapter.translate).toHaveBeenCalledTimes(2));
  expect(f.session.cancel({ generation: f.request.generation, requestId: 'r1' })).toBe(true);
  expect(await first).toEqual({ ok: false, code: 'cancelled' });
  pending.resolve([{ id: 'p1', text: 'ok' }]);
  expect((await second).ok).toBe(true);
  await f.session.drain();
  const { generation } = f.session.begin(selection);
  expect(f.session.cancel({ generation: f.request.generation })).toBe(false);
  expect((await f.session.translate({ ...f.request, generation })).ok).toBe(true);
  f.session.dispose();
});

it('begin复制选集，输入访问器不执行；配置失效拒绝已返回的晚结果', async () => {
  const pending = deferred<unknown>();
  const translate = vi.fn(async () => pending.promise);
  const f = fixture({ resolveAdapter: async () => ({ translate }) });
  const chosen = { sourceLanguage: 'en', targetLanguages: ['fr'], services: ['bing'] };
  const { generation } = f.session.begin(chosen);
  chosen.targetLanguages.push('de');
  chosen.services.push('google');
  expect(
    await f.session.translate({
      ...f.request,
      generation,
      sourceLanguage: 'en',
      service: 'google',
      targetLanguage: 'de',
    }),
  ).toEqual({ ok: false, code: 'denied' });
  let reads = 0;
  const paragraphs = [{ id: 'p1', text: 'x' }];
  Object.defineProperty(paragraphs, '0', {
    enumerable: true,
    get() {
      reads++;
      return { id: 'p1', text: 'x' };
    },
  });
  expect(
    await f.session.translate({
      ...f.request,
      generation,
      sourceLanguage: 'en',
      service: 'bing',
      targetLanguage: 'fr',
      paragraphs,
    }),
  ).toEqual({ ok: false, code: 'denied' });
  expect(reads).toBe(0);
  const reply = f.session.translate({
    ...f.request,
    generation,
    sourceLanguage: 'en',
    service: 'bing',
    targetLanguage: 'fr',
  });
  await vi.waitFor(() => expect(translate).toHaveBeenCalledOnce());
  f.retire();
  pending.resolve([{ id: 'p1', text: 'late' }]);
  expect(await reply).toEqual({ ok: false, code: 'cancelled' });
  await f.session.drain();
  f.session.dispose();
});

it('旧代resolver晚返回不启动adapter，新代仍可提交', async () => {
  const pending = deferred<TextTranslationAdapter | null>();
  const adapter = { translate: vi.fn(async () => [{ id: 'p1', text: 'ok' }]) };
  const resolveAdapter = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(adapter);
  const f = fixture({ resolveAdapter });
  const old = f.session.translate(f.request);
  await Promise.resolve();
  const { generation } = f.session.begin(selection);
  expect(await old).toEqual({ ok: false, code: 'cancelled' });
  pending.resolve(adapter);
  await f.session.drain();
  expect(adapter.translate).not.toHaveBeenCalled();
  expect((await f.session.translate({ ...f.request, generation })).ok).toBe(true);
  f.session.dispose();
});

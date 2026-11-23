import { it, expect, vi } from 'vitest';
import { FreeServiceTranslationAdapter, extractGoogleClientKey } from './free-service-adapter';
const batch = {
  sourceLanguage: 'en',
  targetLanguage: 'zh-Hans',
  paragraphs: [
    { id: 'p0', text: '<b>Hello</b>' },
    { id: 'p1', text: 'world' },
  ],
};
it('Bing固定端点/无cookie/拒重定向，段序保留且不重试', async () => {
  const transport = vi.fn<typeof fetch>(async () =>
    Response.json([{ translations: [{ text: '你好' }] }, { translations: [{ text: '世界' }] }]),
  );
  const result = await new FreeServiceTranslationAdapter('bing', undefined, transport).translate(
    batch,
    new AbortController().signal,
  );
  expect(result).toEqual([
    { id: 'p0', text: '你好' },
    { id: 'p1', text: '世界' },
  ]);
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    'https://edge.microsoft.com/translate/translatetext?from=en&to=zh-Hans&isEnterpriseClient=false',
    expect.objectContaining({
      credentials: 'omit',
      redirect: 'error',
      method: 'POST',
      body: JSON.stringify(batch.paragraphs.map((p) => p.text)),
    }),
  );
});
it('Google仅host提供协议常量，缺失不外发；公开程序摘要不匹配拒绝提取', async () => {
  const transport = vi.fn<typeof fetch>(async () => Response.json([['hello', 'world']]));
  await expect(
    new FreeServiceTranslationAdapter('google', undefined, transport).translate(
      batch,
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
  const result = await new FreeServiceTranslationAdapter(
    'google',
    'a'.repeat(39),
    transport,
  ).translate(batch, new AbortController().signal);
  expect(result.map((p) => p.id)).toEqual(['p0', 'p1']);
  expect(transport.mock.calls[0][0]).toBe('https://translate-pa.googleapis.com/v1/translateHtml');
  expect(() => extractGoogleClientKey('unverified')).toThrow();
});
it('取消、畸形段数/空段/超大响应/网络错误固定失败且无fallback', async () => {
  for (const response of [
    Response.json([]),
    Response.json([{ translations: [{ text: '' }] }]),
    new Response('x'.repeat(262145)),
  ]) {
    const transport = vi.fn<typeof fetch>(async () => response);
    await expect(
      new FreeServiceTranslationAdapter('bing', undefined, transport).translate(
        batch,
        new AbortController().signal,
      ),
    ).rejects.toThrow('免费翻译服务不可用');
    expect(transport).toHaveBeenCalledOnce();
  }
  const controller = new AbortController();
  controller.abort();
  const transport = vi.fn<typeof fetch>();
  await expect(
    new FreeServiceTranslationAdapter('bing', undefined, transport).translate(
      batch,
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
  const failing = vi.fn<typeof fetch>(async () => {
    throw new Error('private text');
  });
  await expect(
    new FreeServiceTranslationAdapter('bing', undefined, failing).translate(
      batch,
      new AbortController().signal,
    ),
  ).rejects.toThrow('免费翻译服务不可用');
  expect(failing).toHaveBeenCalledOnce();
});
it('30秒超时和外部取消实际中止固定fetch并清计时器', async () => {
  vi.useFakeTimers();
  try {
    for (const cancel of [true, false]) {
      const controller = new AbortController();
      let seen: AbortSignal | null = null;
      const transport = vi.fn<typeof fetch>(
        async (_url, init) =>
          new Promise((_resolve, reject) => {
            seen = init?.signal ?? null;
            seen?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          }),
      );
      const pending = new FreeServiceTranslationAdapter('bing', undefined, transport).translate(
        batch,
        controller.signal,
      );
      const rejected = expect(pending).rejects.toThrow('免费翻译服务不可用');
      if (cancel) controller.abort();
      else await vi.advanceTimersByTimeAsync(30000);
      await rejected;
      expect((seen as AbortSignal | null)?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(transport).toHaveBeenCalledOnce();
    }
  } finally {
    vi.useRealTimers();
  }
});

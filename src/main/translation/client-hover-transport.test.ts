import { describe, expect, it, vi } from 'vitest';
import { createClientHoverTransport, type ClientHoverHost } from './client-hover-transport';
import { createFixedClientProtocol } from './client-protocol';
import { createTranslationHoverProtocol } from '../../shared/types/translation-hover';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';

function fixture() {
  const grant = {
    operationId: 'hover_1',
    generation: 1,
    service: 'aibrowse-model',
    targetLanguages: ['pt'],
  };
  const beginHover = vi.fn(async (): Promise<unknown> => grant);
  const cancelHover = vi.fn(async () => true);
  const translate = vi.fn<ClientHoverHost['translate']>(async (input) => ({
    ok: true,
    translations: input.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
  }));
  const release = vi.fn();
  const acquire = vi.fn(() => ({ requestId: 'client_1', release }));
  let active = true;
  const transport = createClientHoverTransport({
    host: { beginHover, cancelHover, translate },
    protocol: createFixedClientProtocol(parseTranslationTermReferences),
    hoverProtocol: createTranslationHoverProtocol(),
    isActive: () => active,
    acquire,
  });
  return {
    ...transport,
    beginHover,
    cancelHover,
    translate,
    release,
    acquire,
    grant,
    retire: () => {
      active = false;
    },
  };
}
const begin = { operationId: 'hover_1', purpose: 'hover' as const, requestedTargetLanguage: 'pt' };
const operation = { operationId: 'hover_1', generation: 1 };
const request = (target = 'pt') => ({
  url: 'https://aibrowse-translation.invalid/text',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ source_lang: 'en', target_lang: target, text_list: ['one'] }),
});
describe('原悬停独立私有传输', () => {
  it('仅以独立用途及冻结唯一目标请求，无输入或偏好权限', async () => {
    const f = fixture();
    expect(await f.begin(begin)).toEqual(f.grant);
    await f.fetch({ ...operation, request: request() });
    expect(f.translate).toHaveBeenCalledExactlyOnceWith({
      requestId: 'client_1',
      sourceLanguage: 'en',
      targetLanguage: 'pt',
      paragraphs: [{ id: 'p0', text: 'one' }],
      hoverOperation: operation,
    });
    expect(f.release).toHaveBeenCalledOnce();
    expect('commitTarget' in f).toBe(false);
    f.dispose();
  });
  it('错误用途、重复id、访问器和额外字段均不授予操作', async () => {
    const f = fixture();
    const getter = vi.fn(() => 'pt');
    for (const value of [
      { ...begin, purpose: 'input' },
      { ...begin, extra: 1 },
      Object.defineProperty({ ...begin }, 'requestedTargetLanguage', { get: getter }),
    ])
      await expect(Reflect.apply(f.begin, f, [value])).rejects.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(f.beginHover).not.toHaveBeenCalled();
    await f.begin(begin);
    await expect(f.begin(begin)).rejects.toThrow();
    f.dispose();
  });
  it('单目标外、输入字段和错误世代在获取物理槽前拒绝', async () => {
    const f = fixture();
    await f.begin(begin);
    for (const value of [
      { ...operation, request: request('en') },
      { ...operation, generation: 2, request: request() },
      { ...operation, inputOperation: operation, request: request() },
    ])
      await expect(Reflect.apply(f.fetch, f, [value])).rejects.toThrow();
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.translate).not.toHaveBeenCalled();
    f.dispose();
  });
  it('错误/双目标grant拒绝并取消，不把输入fallback带入悬停', async () => {
    for (const change of [
      { targetLanguages: ['pt', 'en'] },
      { targetLanguages: ['en'] },
      { operationId: 'wrong' },
      { generation: 0 },
    ]) {
      const f = fixture();
      f.beginHover.mockResolvedValue({ ...f.grant, ...change });
      await expect(f.begin(begin)).rejects.toThrow();
      expect(f.cancelHover).toHaveBeenCalledExactlyOnceWith({ operationId: 'hover_1' });
      expect(f.translate).not.toHaveBeenCalled();
      f.dispose();
    }
  });
  it('取消pending begin留墓碑，晚grant不能复活', async () => {
    const f = fixture();
    let done!: (value: unknown) => void;
    f.beginHover.mockReturnValue(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    const pending = expect(f.begin(begin)).rejects.toThrow();
    await f.cancel({ operationId: 'hover_1' });
    done(f.grant);
    await pending;
    await expect(f.begin(begin)).rejects.toThrow();
    expect(f.translate).not.toHaveBeenCalled();
    f.dispose();
  });
  it.each(['cancel', 'retire', 'dispose'] as const)(
    '在途%s不提前归还槽，晚结果不得编码',
    async (action) => {
      const f = fixture();
      await f.begin(begin);
      let done!: (value: Awaited<ReturnType<ClientHoverHost['translate']>>) => void;
      f.translate.mockReturnValue(
        new Promise((resolve) => {
          done = resolve;
        }),
      );
      const pending = expect(f.fetch({ ...operation, request: request() })).rejects.toThrow();
      if (action === 'cancel') await f.cancel(operation);
      else f[action]();
      expect(f.release).not.toHaveBeenCalled();
      done({ ok: true, translations: [{ id: 'p0', text: '旧译文' }] });
      await pending;
      expect(f.release).toHaveBeenCalledOnce();
      f.dispose();
    },
  );
});

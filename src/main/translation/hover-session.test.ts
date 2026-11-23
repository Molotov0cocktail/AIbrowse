import { afterEach, describe, expect, it, vi } from 'vitest';
import { HoverTranslationSession, type HoverTranslationSessionOptions } from './hover-session';
import type { TextTranslationAdapter } from './text-runtime';

function fixture(overrides: Partial<HoverTranslationSessionOptions> = {}) {
  const controller = new AbortController();
  const adapter = { translate: vi.fn(async () => []) };
  const resolveAdapter = vi.fn(async () => adapter);
  const current = vi.fn(() => true);
  const session = new HoverTranslationSession({
    signal: controller.signal,
    service: 'bing',
    targetLanguage: 'zh-CN',
    supportsLanguage: (code) => ['en', 'zh-CN'].includes(code),
    isCurrent: current,
    resolveAdapter,
    ...overrides,
  });
  const begin = (operationId = 'h', requestedTargetLanguage = 'zh-CN') =>
    session.begin({ operationId, requestedTargetLanguage });
  return { session, begin, adapter, resolveAdapter, controller, current };
}
afterEach(() => vi.useRealTimers());
describe('悬停独立用途会话', () => {
  it('冻结单目标和服务，拒绝非主配置目标、重放、错误世代', async () => {
    const f = fixture();
    expect(await f.begin('wrong', 'en')).toBeNull();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    const grant = (await f.begin())!;
    expect(grant).toEqual({
      operationId: 'h',
      generation: 1,
      service: 'bing',
      targetLanguages: ['zh-CN'],
    });
    expect(await f.begin()).toBeNull();
    const token = { operationId: 'h', generation: 1 };
    expect(f.session.resolve(token, 'zh-CN')?.adapter).toBe(f.adapter);
    expect(f.session.resolve(token, 'en')).toBeNull();
    expect(f.session.resolve({ ...token, generation: 2 }, 'zh-CN')).toBeNull();
    expect(f.session.cancel({ ...token, generation: 2 })).toBe(false);
    expect(f.session.cancel(token)).toBe(true);
    expect(f.session.resolve(token, 'zh-CN')).toBeNull();
    f.session.dispose();
  });
  it('cancel-before-begin有界且不会重授，晚resolver不复活', async () => {
    let finish!: (value: TextTranslationAdapter) => void;
    const pending = new Promise<TextTranslationAdapter>((resolve) => {
      finish = resolve;
    });
    const f = fixture({ resolveAdapter: () => pending });
    expect(f.session.cancel({ operationId: 'before' })).toBe(true);
    expect(await f.begin('before')).toBeNull();
    const begin = f.begin();
    await Promise.resolve();
    expect(f.session.cancel({ operationId: 'h' })).toBe(true);
    expect(await begin).toBeNull();
    finish(f.adapter);
    await pending;
    await Promise.resolve();
    expect(f.session.resolve({ operationId: 'h', generation: 1 }, 'zh-CN')).toBeNull();
    for (let i = 0; i < 510; i++)
      expect(f.session.cancel({ operationId: `cancel_${i}` })).toBe(true);
    expect(f.session.cancel({ operationId: 'overflow' })).toBe(false);
    expect(await f.begin('overflow')).toBeNull();
    f.session.dispose();
  });
  it('30秒逻辑终态不释放未settle的16个resolver槽', async () => {
    vi.useFakeTimers();
    let finish!: (value: TextTranslationAdapter) => void;
    const pending = new Promise<TextTranslationAdapter>((resolve) => {
      finish = resolve;
    });
    const f = fixture({ resolveAdapter: () => pending });
    const begun = Array.from({ length: 16 }, (_, i) => f.begin(`h${i}`));
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30000);
    expect(await Promise.all(begun)).toEqual(Array(16).fill(null));
    expect(await f.begin('full')).toBeNull();
    finish(f.adapter);
    await vi.runAllTimersAsync();
    expect(await f.begin('next')).not.toBeNull();
    f.session.dispose();
  });
  it('撤销、导航及配置失效均拒绝新旧route，访问器零执行', async () => {
    const getter = vi.fn(() => 'h');
    const f = fixture();
    expect(
      await f.session.begin(
        Object.defineProperty({ requestedTargetLanguage: 'zh-CN' }, 'operationId', {
          get: getter,
          enumerable: true,
        }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    const grant = (await f.begin())!;
    f.current.mockReturnValue(false);
    expect(
      f.session.resolve({ operationId: grant.operationId, generation: grant.generation }, 'zh-CN'),
    ).toBeNull();
    expect(await f.begin('next')).toBeNull();
    const other = fixture();
    await other.begin();
    other.controller.abort();
    expect(await other.begin('next')).toBeNull();
  });
});

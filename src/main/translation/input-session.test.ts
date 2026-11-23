import { afterEach, describe, expect, it, vi } from 'vitest';
import { InputTranslationSession, type InputTranslationSessionOptions } from './input-session';
import type { TextTranslationAdapter } from './text-runtime';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}
function fixture(overrides: Partial<InputTranslationSessionOptions> = {}) {
  const controller = new AbortController();
  const translate = vi.fn(async () => []);
  const adapter = { translate };
  const resolveAdapter = vi.fn(async () => adapter);
  const current = vi.fn(() => true);
  const options: InputTranslationSessionOptions = {
    signal: controller.signal,
    service: 'bing',
    supportsLanguage: (code) => ['en', 'zh-CN', 'ja'].includes(code),
    isCurrent: current,
    resolveAdapter,
    ...overrides,
  };
  const session = new InputTranslationSession(options);
  const begin = (operationId = 'input-one', requestedTargetLanguage = 'zh-CN') =>
    session.begin({ operationId, requestedTargetLanguage });
  return { session, begin, controller, translate, adapter, resolveAdapter, current, options };
}
afterEach(() => vi.useRealTimers());

describe('输入用途主进程冻结会话', () => {
  it('安装base冻结：A保存后取消，B回执跨过A仍携同base；重建session取新base', async () => {
    let preference = { revision: 7, targetLanguage: 'en' };
    const save = vi.fn((revision: number, targetLanguage: string) => {
      if (revision !== preference.revision) return null;
      preference = { revision: revision + 1, targetLanguage };
      // A main callback cannot choose the session's installation identity.
      return { ...preference, previousRevision: revision, baseRevision: 999 };
    });
    const f = fixture({ readPreference: () => preference, saveTargetPreference: save });
    const first = (await f.begin('A', 'ja'))!;
    const a = { operationId: 'A', generation: first.generation };
    f.session.markTranslated(a, 'ja');
    const delayedA = f.session.commitTarget({ ...a, targetLanguage: 'ja' });
    expect(delayedA).toEqual({
      ...a,
      targetLanguage: 'ja',
      baseRevision: 7,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
      previousRevision: 7,
      revision: 8,
    });
    f.session.cancel(a);
    const second = (await f.begin('B', 'zh-CN'))!;
    const b = { operationId: 'B', generation: second.generation };
    f.session.markTranslated(b, 'zh-CN');
    expect(f.session.commitTarget({ ...b, targetLanguage: 'zh-CN' })).toEqual({
      ...b,
      targetLanguage: 'zh-CN',
      baseRevision: 7,
      preferences: { inputTargetLanguage: 'zh-CN', selectionService: 'bing' },
      previousRevision: 8,
      revision: 9,
    });
    expect(f.session.commitTarget({ ...a, targetLanguage: 'ja' })).toBeNull();
    expect(preference).toEqual({ revision: 9, targetLanguage: 'zh-CN' });
    expect(delayedA?.baseRevision).toBe(7);
    const next = fixture({ readPreference: () => preference, saveTargetPreference: save });
    const third = (await next.begin('C', 'ja'))!;
    const c = { operationId: 'C', generation: third.generation };
    next.session.markTranslated(c, 'ja');
    expect(next.session.commitTarget({ ...c, targetLanguage: 'ja' })).toEqual({
      ...c,
      targetLanguage: 'ja',
      baseRevision: 9,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
      previousRevision: 9,
      revision: 10,
    });
    f.session.dispose();
    next.session.dispose();
  });
  it('base在构造时冻结而非首次begin；无readPreference沿旧默认0', async () => {
    let preference = { revision: 2, targetLanguage: 'en' };
    const f = fixture({
      readPreference: () => preference,
      saveTargetPreference: (revision, targetLanguage) => ({
        previousRevision: revision,
        revision,
        targetLanguage,
      }),
    });
    preference = { revision: 3, targetLanguage: 'ja' };
    await f.begin('one', 'ja');
    const token = { operationId: 'one', generation: 1 };
    f.session.markTranslated(token, 'ja');
    expect(f.session.commitTarget({ ...token, targetLanguage: 'ja' })?.baseRevision).toBe(2);
    f.session.dispose();
    const legacy = fixture({
      saveTargetPreference: (revision, targetLanguage) => ({
        previousRevision: revision,
        revision,
        targetLanguage,
      }),
    });
    await legacy.begin('one', 'en');
    legacy.session.markTranslated(token, 'en');
    expect(legacy.session.commitTarget({ ...token, targetLanguage: 'en' })?.baseRevision).toBe(0);
    legacy.session.dispose();
  });
  it('pending begin保留开始时fallback/revision，另一提交后旧操作不能退回偏好', async () => {
    let preference = { revision: 0, targetLanguage: 'en' };
    const save = vi.fn((revision: number, targetLanguage: string) => {
      preference = { revision: revision + 1, targetLanguage };
      return { previousRevision: revision, ...preference };
    });
    const f = fixture({ readPreference: () => preference, saveTargetPreference: save });
    const first = await f.begin('first', 'ja');
    const wait = deferred<TextTranslationAdapter | null>();
    f.resolveAdapter.mockImplementationOnce(async () => {
      await wait.promise;
      return f.adapter;
    });
    const pending = f.begin('old', 'zh-CN');
    await Promise.resolve();
    const token = { operationId: 'first', generation: first!.generation };
    f.session.markTranslated(token, 'ja');
    expect(f.session.commitTarget({ ...token, targetLanguage: 'ja' })).not.toBeNull();
    wait.resolve(f.adapter);
    const old = (await pending)!;
    expect(old.targetLanguages).toEqual(['zh-CN', 'en']);
    const oldToken = { operationId: 'old', generation: old.generation };
    f.session.markTranslated(oldToken, 'en');
    expect(f.session.commitTarget({ ...oldToken, targetLanguage: 'en' })).toBeNull();
    expect(save).toHaveBeenCalledOnce();
    f.session.cancel(token);
    expect(f.session.commitTarget({ ...token, targetLanguage: 'ja' })).toBeNull();
    f.session.dispose();
  });
  it('失败提交只尝试一次，取消/伪世代/getter不获得提交权', async () => {
    const save = vi.fn(() => {
      throw Error('IO');
    });
    const f = fixture({ saveTargetPreference: save });
    await f.begin('one', 'ja');
    const token = { operationId: 'one', generation: 1 };
    f.session.markTranslated(token, 'ja');
    expect(f.session.commitTarget({ ...token, generation: 2, targetLanguage: 'ja' })).toBeNull();
    const getter = vi.fn(() => 'ja');
    expect(
      f.session.commitTarget(
        Object.defineProperty({ ...token }, 'targetLanguage', { get: getter, enumerable: true }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++)
      expect(f.session.commitTarget({ ...token, targetLanguage: 'ja' })).toBeNull();
    expect(save).toHaveBeenCalledOnce();
    f.session.dispose();
  });
  it('目标提交只准已成功的目标，一次CAS；旧grant冻结，新begin读取新fallback', async () => {
    let preference = { revision: 3, targetLanguage: 'en' };
    const save = vi.fn((revision: number, targetLanguage: string) => {
      if (revision !== preference.revision) return null;
      preference = { revision: revision + 1, targetLanguage };
      return { previousRevision: revision, ...preference };
    });
    const f = fixture({ readPreference: () => preference, saveTargetPreference: save });
    const first = await f.begin('first', 'ja');
    const token = { operationId: 'first', generation: first!.generation };
    const input = { ...token, targetLanguage: 'ja' };
    expect(f.session.commitTarget(input)).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(f.session.markTranslated(token, 'zh-CN')).toBe(false);
    expect(f.session.markTranslated(token, 'ja')).toBe(true);
    const reply = {
      ...input,
      baseRevision: 3,
      previousRevision: 3,
      revision: 4,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
    };
    expect(f.session.commitTarget(input)).toEqual(reply);
    expect(f.session.commitTarget(input)).toEqual(reply);
    expect(f.session.commitTarget({ ...input, targetLanguage: 'en' })).toBeNull();
    expect(save).toHaveBeenCalledOnce();
    expect(first!.targetLanguages).toEqual(['ja', 'en']);
    expect(f.session.resolve(token, 'en')).not.toBeNull();
    expect((await f.begin('next', 'zh-CN'))!.targetLanguages).toEqual(['zh-CN', 'ja']);
    preference = { revision: 5, targetLanguage: 'en' };
    expect(f.session.commitTarget(input)).toBeNull();
    expect(save).toHaveBeenCalledOnce();
    f.session.dispose();
  });
  it('begin在30秒逻辑取消但未settle的resolver仍保留16槽和已用ID', async () => {
    vi.useFakeTimers();
    const d = deferred<TextTranslationAdapter | null>();
    const f = fixture({ resolveAdapter: () => d.promise });
    const pending = Array.from({ length: 16 }, (_, i) => f.begin(`op${i}`));
    await vi.advanceTimersByTimeAsync(30000);
    expect((await Promise.all(pending)).every((reply) => reply === null)).toBe(true);
    expect(await f.begin('overflow')).toBeNull();
    d.resolve(f.adapter);
    await vi.advanceTimersByTimeAsync(0);
    expect(await f.begin('op0')).toBeNull();
    expect(await f.begin('overflow')).not.toBeNull();
    f.session.dispose();
  });
  it('返回请求目标和冻结默认en，服务仅来自main且不调用翻译', async () => {
    const f = fixture();
    const grant = await f.begin();
    expect(grant).toEqual({
      operationId: 'input-one',
      generation: 1,
      service: 'bing',
      targetLanguages: ['zh-CN', 'en'],
    });
    expect(f.resolveAdapter).toHaveBeenCalledExactlyOnceWith('bing');
    expect(f.translate).not.toHaveBeenCalled();
    const token = { operationId: 'input-one', generation: 1 };
    expect(f.session.resolve(token, 'zh-CN')?.adapter).toBe(f.adapter);
    expect(f.session.resolve(token, 'en')?.adapter).toBe(f.adapter);
    expect(f.session.resolve(token, 'ja')).toBeNull();
    expect(Object.isFrozen(grant)).toBe(true);
    expect(Object.isFrozen(grant?.targetLanguages)).toBe(true);
    f.session.dispose();
  });
  it('冻结非默认fallback且两目标相同去重', async () => {
    const f = fixture({ inputTargetLanguage: 'ja' });
    const grant = await f.begin('one', 'ja');
    expect(grant?.targetLanguages).toEqual(['ja']);
    expect((await f.begin('two', 'en'))?.targetLanguages).toEqual(['en', 'ja']);
    f.session.dispose();
  });
  it('拒绝不在main目录的requested和fallback及无目录配置', async () => {
    const f = fixture();
    expect(await f.begin('unknown', 'xx')).toBeNull();
    expect(await f.begin('auto', 'auto')).toBeNull();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    expect(() => fixture({ inputTargetLanguage: 'xx' })).toThrow('冻结配置无效');
    expect(() => fixture({ supportsLanguage: () => false })).toThrow('冻结配置无效');
    f.session.dispose();
  });
  it('开始前失效拒绝，resolver等待期间revision变化废弃旧grant', async () => {
    const d = deferred<TextTranslationAdapter | null>();
    const f = fixture({ resolveAdapter: () => d.promise });
    const pending = f.begin();
    await Promise.resolve();
    f.current.mockReturnValue(false);
    d.resolve(f.adapter);
    expect(await pending).toBeNull();
    expect(await f.begin('new')).toBeNull();
    expect(f.session.resolve({ operationId: 'input-one', generation: 1 }, 'en')).toBeNull();
  });
  it('resolver失败消耗ID且不产生可复活的route', async () => {
    const f = fixture({
      resolveAdapter: async () => {
        throw Error('凭据不可用');
      },
    });
    expect(await f.begin()).toBeNull();
    expect(await f.begin()).toBeNull();
    expect(f.session.resolve({ operationId: 'input-one', generation: 1 }, 'en')).toBeNull();
    f.session.dispose();
  });
  it('同ID重放与跨操作generation错配拒绝', async () => {
    const f = fixture();
    const first = await f.begin();
    const second = await f.begin('second');
    expect(first?.generation).toBe(1);
    expect(second?.generation).toBe(2);
    expect(await f.begin()).toBeNull();
    expect(f.session.resolve({ operationId: 'input-one', generation: 2 }, 'en')).toBeNull();
    expect(f.session.cancel({ operationId: 'input-one', generation: 2 })).toBe(false);
    expect(f.session.resolve({ operationId: 'input-one', generation: 1 }, 'en')).not.toBeNull();
    f.session.dispose();
  });
  it('只撤销目标操作，取消幂等且不允许同ID重新begin', async () => {
    const f = fixture();
    await f.begin();
    await f.begin('second');
    const first = { operationId: 'input-one', generation: 1 };
    const second = { operationId: 'second', generation: 2 };
    const signal = f.session.resolve(first, 'en')!.signal;
    const other = f.session.resolve(second, 'en')!.signal;
    expect(f.session.cancel(first)).toBe(true);
    expect(f.session.cancel(first)).toBe(true);
    expect(signal.aborted).toBe(true);
    expect(other.aborted).toBe(false);
    expect(f.session.resolve(first, 'en')).toBeNull();
    expect(await f.begin()).toBeNull();
    f.session.dispose();
    expect(other.aborted).toBe(true);
  });
  it('cancel先到产生墓碑，含伪generation的未知取消不能占用ID', async () => {
    const f = fixture();
    expect(f.session.cancel({ operationId: 'future', generation: 1 })).toBe(false);
    expect(f.session.cancel({ operationId: 'future' })).toBe(true);
    expect(await f.begin('future')).toBeNull();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    expect(await f.begin('valid')).not.toBeNull();
    f.session.dispose();
  });
  it('await begin期间无generation可取消，立即返回null且晚resolver不恢复', async () => {
    const d = deferred<TextTranslationAdapter | null>();
    const f = fixture({ resolveAdapter: () => d.promise });
    const pending = f.begin();
    await Promise.resolve();
    expect(f.session.cancel({ operationId: 'input-one' })).toBe(true);
    expect(await pending).toBeNull();
    d.resolve(f.adapter);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.session.resolve({ operationId: 'input-one', generation: 1 }, 'en')).toBeNull();
    f.session.dispose();
  });
  it('当前最多16操作，取消后可开新操作而不复用旧ID', async () => {
    const f = fixture();
    for (let i = 0; i < 16; i++) expect(await f.begin(`op${i}`)).not.toBeNull();
    expect(await f.begin('overflow')).toBeNull();
    f.session.cancel({ operationId: 'op0' });
    expect(await f.begin('overflow')).not.toBeNull();
    expect(await f.begin('op0')).toBeNull();
    f.session.dispose();
  });
  it('取消未完成resolver不释放当前上限直到物理promise完成', async () => {
    const d = deferred<TextTranslationAdapter | null>();
    const f = fixture({ resolveAdapter: () => d.promise });
    const pending = Array.from({ length: 16 }, (_, i) => f.begin(`op${i}`));
    await Promise.resolve();
    for (let i = 0; i < 16; i++) f.session.cancel({ operationId: `op${i}` });
    expect((await Promise.all(pending)).every((x) => x === null)).toBe(true);
    expect(await f.begin('overflow')).toBeNull();
    d.resolve(f.adapter);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(await f.begin('overflow')).not.toBeNull();
    f.session.dispose();
  });
  it('累计512操作ID不随取消重置，未知取消同样有界', async () => {
    const f = fixture();
    for (let i = 0; i < 512; i++) {
      if (i % 2 === 0) expect(await f.begin(`op${i}`)).not.toBeNull();
      expect(f.session.cancel({ operationId: `op${i}` })).toBe(true);
    }
    expect(await f.begin('overflow')).toBeNull();
    expect(f.session.cancel({ operationId: 'overflow' })).toBe(false);
    expect(f.session.cancel({ operationId: 'op0' })).toBe(true);
    f.session.dispose();
  });
  it('导航/显式dispose撤所有操作且立即结束等待begin', async () => {
    const d = deferred<TextTranslationAdapter | null>();
    const f = fixture({ resolveAdapter: () => d.promise });
    const pending = f.begin();
    await Promise.resolve();
    f.controller.abort();
    expect(await pending).toBeNull();
    expect(await f.begin('other')).toBeNull();
    expect(f.session.cancel({ operationId: 'input-one' })).toBe(false);
    f.session.dispose();
    f.session.dispose();
    d.resolve(f.adapter);
  });
  it('getter/继承/额外service与Proxy形状错误安全拒绝', async () => {
    const f = fixture();
    const getter = vi.fn(() => 'bing');
    const invalid = [
      { operationId: 'one', requestedTargetLanguage: 'en', service: 'google' },
      Object.create({ operationId: 'one', requestedTargetLanguage: 'en' }),
      {
        get operationId() {
          getter();
          return 'one';
        },
        requestedTargetLanguage: 'en',
      },
      new Proxy(
        {},
        {
          ownKeys() {
            throw Error('不可信');
          },
        },
      ),
    ];
    for (const value of invalid) {
      expect(await f.session.begin(value)).toBeNull();
      expect(f.session.cancel(value)).toBe(false);
      expect(f.session.resolve(value, 'en')).toBeNull();
    }
    expect(getter).not.toHaveBeenCalled();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    f.session.dispose();
  });
});

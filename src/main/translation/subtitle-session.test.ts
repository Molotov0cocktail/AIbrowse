import { expect, it, vi } from 'vitest';
import { SubtitleTranslationSession, parseSubtitleOperation } from './subtitle-session';
import type { TranslationBatch, TextTranslationAdapter } from './text-runtime';

const begin = (operationId = 'operation_a') => ({
  operationId,
  mediaId: 'media_a',
  trackId: 'track_a',
  trackRevision: 1,
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  cues: [
    { id: 'cue_a', start: 3, end: 6, text: 'Ada counted 17 stars.' },
    { id: 'cue_b', start: 4, end: 5.5, text: 'I can see them too.' },
  ],
});
const batch = (): TranslationBatch => ({
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  paragraphs: begin().cues.map(({ id, text }) => ({ id, text })),
});
function fixture(delegate?: TextTranslationAdapter) {
  const abort = new AbortController();
  let current = true;
  const translate = vi.fn(async (input: TranslationBatch) => input.paragraphs);
  const resolveAdapter = vi.fn(async () => delegate ?? { translate });
  const session = new SubtitleTranslationSession({
    signal: abort.signal,
    service: 'google',
    targetLanguage: 'zh-CN',
    isCurrent: () => current,
    supportsLanguage: (value) => value === 'zh-CN',
    resolveAdapter,
  });
  return {
    session,
    abort,
    translate,
    resolveAdapter,
    retire: () => {
      current = false;
    },
  };
}

it('原cue ID/文字精确绑定，保留合法重叠，仅冻结服务与语言可调用', async () => {
  const f = fixture();
  const grant = await f.session.begin(begin());
  expect(grant).toMatchObject({ service: 'google', targetLanguage: 'zh-CN' });
  const token = { operationId: grant!.operationId, generation: grant!.generation };
  const route = f.session.resolve(token, 'zh-CN')!;
  expect(await route.adapter.translate(batch(), route.signal)).toEqual(batch().paragraphs);
  expect(f.resolveAdapter).toHaveBeenCalledWith('google');
  expect(f.translate).toHaveBeenCalledOnce();
  expect(f.session.resolve(token, 'ja')).toBeNull();
  expect(f.session.resolve({ ...token, generation: token.generation + 1 }, 'zh-CN')).toBeNull();
  f.session.dispose();
});

it('错文字/额外cue/重复ID/语言变化在Provider前拒绝', async () => {
  const f = fixture();
  const grant = await f.session.begin(begin());
  const route = f.session.resolve(
    { operationId: grant!.operationId, generation: grant!.generation },
    'zh-CN',
  )!;
  for (const changed of [
    { ...batch(), paragraphs: [{ id: 'cue_a', text: 'Ada counted 18 stars.' }] },
    { ...batch(), paragraphs: [{ id: 'unknown', text: batch().paragraphs[0].text }] },
    { ...batch(), paragraphs: [batch().paragraphs[0], batch().paragraphs[0]] },
    { ...batch(), targetLanguage: 'ja' },
    { ...batch(), sourceLanguage: 'auto' },
  ])
    await expect(route.adapter.translate(changed, route.signal)).rejects.toThrow();
  expect(f.translate).not.toHaveBeenCalled();
  f.session.dispose();
});

it('源目录复制冻结；同轨同revision不同源拒绝、旧revision不能ABA复用', async () => {
  const f = fixture();
  const source = begin();
  const grant = await f.session.begin(source);
  source.cues[0].text = 'forged';
  const route = f.session.resolve(
    { operationId: grant!.operationId, generation: grant!.generation },
    'zh-CN',
  )!;
  expect(await route.adapter.translate(batch(), route.signal)).toEqual(batch().paragraphs);
  expect(await f.session.begin({ ...source, operationId: 'forged' })).toBeNull();
  expect(route.signal.aborted).toBe(false);
  const newer = await f.session.begin({ ...begin('newer'), trackRevision: 2 });
  expect(newer).not.toBeNull();
  expect(route.signal.aborted).toBe(true);
  expect(await f.session.begin(begin('old_revision'))).toBeNull();
  expect(await f.session.begin(begin())).toBeNull();
  f.session.dispose();
});

it('seek/切媒体新的操作代撤旧代；同字串不能让迟到译文进入新媒体', async () => {
  let finish!: (value: unknown) => void;
  const f = fixture({
    translate: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const first = await f.session.begin(begin());
  const oldToken = { operationId: first!.operationId, generation: first!.generation };
  const old = f.session.resolve(oldToken, 'zh-CN')!;
  const work = old.adapter.translate(batch(), old.signal);
  const assertion = expect(work).rejects.toThrow('字幕操作已失效');
  const next = await f.session.begin({ ...begin('next'), mediaId: 'media_b' });
  expect(next!.generation).toBeGreaterThan(first!.generation);
  expect(old.signal.aborted).toBe(true);
  expect(f.session.resolve(oldToken, 'zh-CN')).toBeNull();
  finish(batch().paragraphs);
  await assertion;
  f.session.dispose();
});

it('取消先到阻止后续begin；错generation不能取消当前代，停用/文档退役幂等', async () => {
  const f = fixture();
  expect(f.session.cancel({ operationId: 'cancel_first' })).toBe(true);
  expect(await f.session.begin(begin('cancel_first'))).toBeNull();
  const grant = await f.session.begin(begin());
  const token = { operationId: grant!.operationId, generation: grant!.generation };
  const route = f.session.resolve(token, 'zh-CN')!;
  expect(f.session.cancel({ ...token, generation: token.generation + 1 })).toBe(false);
  expect(route.signal.aborted).toBe(false);
  f.retire();
  expect(f.session.resolve(token, 'zh-CN')).toBeNull();
  expect(route.signal.aborted).toBe(true);
  f.session.dispose();
  f.abort.abort();
});

it('恶意schema/访问器不触发外部解析；混入URL/服务/原型字段整次拒绝', async () => {
  const f = fixture();
  const getter = vi.fn(() => begin().cues);
  const accessor = Object.defineProperty(begin(), 'cues', { get: getter, enumerable: true });
  for (const value of [
    accessor,
    { ...begin(), url: 'https://example.test/' },
    { ...begin(), service: 'other' },
    Object.create(begin()),
    { ...begin(), trackRevision: 0 },
  ])
    expect(await f.session.begin(value)).toBeNull();
  expect(getter).not.toHaveBeenCalled();
  expect(f.resolveAdapter).not.toHaveBeenCalled();
  expect(parseSubtitleOperation({ operationId: 'x', generation: 1, mediaId: 'forged' })).toBeNull();
  f.session.dispose();
});

it('取消后的不合作resolver仍占有有界解析槽，迟到结果不能复活', async () => {
  const releases: ((adapter: TextTranslationAdapter) => void)[] = [];
  const f = fixture();
  f.resolveAdapter.mockImplementation(() => new Promise((resolve) => releases.push(resolve)));
  const pending = [];
  for (let index = 0; index < 16; index++) {
    pending.push(f.session.begin(begin('operation_' + index)));
    await vi.waitFor(() => expect(releases).toHaveLength(index + 1));
  }
  expect(await f.session.begin(begin('overflow'))).toBeNull();
  f.session.dispose();
  for (const release of releases) release({ translate: f.translate });
  expect(await Promise.all(pending)).toEqual(Array.from({ length: 16 }, () => null));
  expect(f.translate).not.toHaveBeenCalled();
});

it('字幕直接adapter边界严格拒绝64KiB加一和额外schema字段', async () => {
  const f = fixture();
  const source = {
    ...begin(),
    cues: Array.from({ length: 9 }, (_, index) => ({
      id: 'cue_' + index,
      start: index,
      end: index + 1,
      text: index < 8 ? 'x'.repeat(8192) : 'x',
    })),
  };
  const grant = await f.session.begin(source);
  const route = f.session.resolve(
    { operationId: grant!.operationId, generation: grant!.generation },
    'zh-CN',
  )!;
  const over = {
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: source.cues.map(({ id, text }) => ({ id, text })),
  };
  await expect(route.adapter.translate(over, route.signal)).rejects.toThrow('字幕操作已失效');
  await expect(
    route.adapter.translate(
      { ...batch(), url: 'https://outside.invalid/' } as TranslationBatch,
      route.signal,
    ),
  ).rejects.toThrow('字幕操作已失效');
  expect(f.translate).not.toHaveBeenCalled();
  f.session.dispose();
});

it('batch字段访问器不执行，合法64KiB副本在异步delegate期间不可被调用者改写', async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture({
    translate: async (input) => {
      await wait;
      return input.paragraphs;
    },
  });
  const source = {
    ...begin(),
    cues: Array.from({ length: 8 }, (_, index) => ({
      id: 'p' + index,
      start: index,
      end: index + 1,
      text: 'x'.repeat(8192),
    })),
  };
  const grant = await f.session.begin(source);
  const route = f.session.resolve(
    { operationId: grant!.operationId, generation: grant!.generation },
    'zh-CN',
  )!;
  const getter = vi.fn(() => source.cues.map(({ id, text }) => ({ id, text })));
  await expect(
    route.adapter.translate(
      Object.defineProperty(batch(), 'paragraphs', { get: getter, enumerable: true }),
      route.signal,
    ),
  ).rejects.toThrow('字幕操作已失效');
  expect(getter).not.toHaveBeenCalled();
  const mutable = {
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: source.cues.map(({ id, text }) => ({ id, text })),
  };
  const pending = route.adapter.translate(mutable, route.signal);
  mutable.paragraphs[0].text = 'MUTATED';
  release();
  expect(await pending).toEqual(source.cues.map(({ id, text }) => ({ id, text })));
  f.session.dispose();
});

it('64个媒体轨道身份及512个seen operation都严格有界', async () => {
  const f = fixture();
  for (let index = 0; index < 64; index++)
    expect(
      await f.session.begin({ ...begin('op_' + index), trackId: 'track_' + index }),
    ).not.toBeNull();
  expect(await f.session.begin({ ...begin('overflow'), trackId: 'track_overflow' })).toBeNull();
  f.session.dispose();
  const g = fixture();
  for (let index = 0; index < 512; index++)
    expect(g.session.cancel({ operationId: 'cancel_' + index })).toBe(true);
  expect(g.session.cancel({ operationId: 'overflow' })).toBe(false);
  expect(await g.session.begin(begin('over_seen'))).toBeNull();
  expect(g.resolveAdapter).not.toHaveBeenCalled();
  g.session.dispose();
});

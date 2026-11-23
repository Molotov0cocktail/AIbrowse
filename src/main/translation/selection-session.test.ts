import { describe, expect, it, vi } from 'vitest';
import { SelectionTranslationSession } from './selection-session';

function fixture() {
  const controller = new AbortController();
  let preference = {
    revision: 1,
    inputTargetLanguage: 'en',
    selectionService: 'aibrowse-model' as 'google' | 'bing' | 'aibrowse-model',
  };
  const translate = vi.fn(async () => [{ id: 'p', text: '译文' }]);
  const resolveAdapter = vi.fn(async () => ({ translate }));
  const save = vi.fn((revision: number, service: typeof preference.selectionService) => {
    if (revision !== preference.revision) return null;
    const previousRevision = revision;
    preference = { ...preference, revision: revision + 1, selectionService: service };
    return { previousRevision, revision: preference.revision, service };
  });
  const session = new SelectionTranslationSession({
    signal: controller.signal,
    targetLanguage: 'zh-CN',
    isCurrent: () => true,
    supportsLanguage: (code) => ['zh-CN', 'en', 'ja'].includes(code),
    readPreference: () => preference,
    saveServicePreference: save,
    resolveAdapter,
  });
  return {
    session,
    controller,
    translate,
    resolveAdapter,
    save,
    setPreference: (p: typeof preference) => {
      preference = p;
    },
  };
}
describe('划词冻结服务与窄CAS', () => {
  it('取消先于begin/错误世代/越界目标/getter/重放均拒绝，seen和current有界', () => {
    const f = fixture();
    expect(f.session.cancel({ operationId: 'early' })).toBe(true);
    expect(f.session.begin({ operationId: 'early', requestedTargetLanguage: 'zh-CN' })).toBeNull();
    expect(f.session.begin({ operationId: 'wrong', requestedTargetLanguage: 'en' })).toBeNull();
    const getter = vi.fn(() => 'one');
    expect(
      f.session.begin(
        Object.defineProperty({ requestedTargetLanguage: 'zh-CN' }, 'operationId', {
          get: getter,
          enumerable: true,
        }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    for (let i = 0; i < 16; i++)
      expect(
        f.session.begin({ operationId: `a${i}`, requestedTargetLanguage: 'zh-CN' }),
      ).not.toBeNull();
    expect(f.session.begin({ operationId: 'full', requestedTargetLanguage: 'zh-CN' })).toBeNull();
    expect(f.session.cancel({ operationId: 'a0', generation: 2 })).toBe(false);
    expect(f.session.cancel({ operationId: 'a0', generation: 1 })).toBe(true);
    expect(
      f.session.commitService({ operationId: 'a0', generation: 1, service: 'google' }),
    ).toBeNull();
    expect(f.session.begin({ operationId: 'a0', requestedTargetLanguage: 'zh-CN' })).toBeNull();
    for (let i = 0; i < 495; i++) expect(f.session.cancel({ operationId: `t${i}` })).toBe(true);
    expect(f.session.cancel({ operationId: 'overflow' })).toBe(false);
    f.controller.abort();
    expect(f.session.resolve({ operationId: 'a1', generation: 2 }, 'zh-CN')).toBeNull();
  });
  it('begin不解析Key，提交无需翻译成功且新begin采用保存服务，旧grant冻结', async () => {
    const f = fixture();
    f.resolveAdapter.mockResolvedValueOnce(null as never);
    const grant = (await f.session.begin({ operationId: 'a', requestedTargetLanguage: 'zh-CN' }))!;
    const token = { operationId: 'a', generation: grant.generation };
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    const route = f.session.resolve(token, 'zh-CN')!;
    expect(grant.service).toBe('aibrowse-model');
    await expect(
      route.adapter.translate(
        { sourceLanguage: 'en', targetLanguage: 'zh-CN', paragraphs: [{ id: 'p', text: 'text' }] },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(f.session.commitService({ ...token, service: 'google' })).toEqual({
      ...token,
      service: 'google',
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: 'en', selectionService: 'google' },
    });
    expect(f.session.resolve(token, 'zh-CN')).toBe(route);
    expect(
      (await f.session.begin({ operationId: 'b', requestedTargetLanguage: 'zh-CN' }))?.service,
    ).toBe('google');
    expect(f.session.commitService({ ...token, service: 'bing' })).toBeNull();
    f.session.dispose();
  });
  it('跨purpose丢回执后后继回执携完整偏好，旧op不能覆盖新revision', async () => {
    const f = fixture();
    await f.session.begin({ operationId: 'old', requestedTargetLanguage: 'zh-CN' });
    f.setPreference({ revision: 2, inputTargetLanguage: 'ja', selectionService: 'aibrowse-model' });
    expect(
      f.session.commitService({ operationId: 'old', generation: 1, service: 'bing' }),
    ).toBeNull();
    await f.session.begin({ operationId: 'new', requestedTargetLanguage: 'zh-CN' });
    expect(
      f.session.commitService({ operationId: 'new', generation: 2, service: 'bing' }),
    ).toMatchObject({
      baseRevision: 1,
      previousRevision: 2,
      revision: 3,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
    });
    f.session.dispose();
  });
});

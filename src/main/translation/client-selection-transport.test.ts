import { describe, expect, it, vi } from 'vitest';
import {
  createClientSelectionTransport,
  type ClientSelectionHost,
} from './client-selection-transport';
import { createFixedClientProtocol } from './client-protocol';
import { createTranslationSelectionProtocol } from '../../shared/types/translation-selection';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';

function fixture() {
  const grant = {
    operationId: 'selection_1',
    generation: 1,
    service: 'aibrowse-model',
    targetLanguages: ['pt'],
  };
  const beginSelection = vi.fn(async (): Promise<unknown> => grant);
  const cancelSelection = vi.fn(async () => true);
  const translate = vi.fn<ClientSelectionHost['translate']>(async (input) => ({
    ok: true,
    translations: input.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
  }));
  const release = vi.fn();
  const acquire = vi.fn(() => ({ requestId: 'client_1', release }));
  const commitSelectionService = vi.fn<NonNullable<ClientSelectionHost['commitSelectionService']>>(
    async (input) => ({
      ...input,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: 'en', selectionService: input.service },
    }),
  );
  const onServiceCommitted = vi.fn(() => true);
  let active = true;
  const transport = createClientSelectionTransport({
    host: { beginSelection, cancelSelection, translate, commitSelectionService },
    protocol: createFixedClientProtocol(parseTranslationTermReferences),
    selectionProtocol: createTranslationSelectionProtocol(),
    isActive: () => active,
    acquire,
    onServiceCommitted,
  });
  return {
    ...transport,
    beginSelection,
    cancelSelection,
    translate,
    release,
    acquire,
    grant,
    commitSelectionService,
    onServiceCommitted,
    retire: () => {
      active = false;
    },
  };
}
const begin = {
  operationId: 'selection_1',
  purpose: 'selection' as const,
  requestedTargetLanguage: 'pt',
};
const operation = { operationId: 'selection_1', generation: 1 };
const request = (target = 'pt') => ({
  url: 'https://aibrowse-translation.invalid/text',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ source_lang: 'en', target_lang: target, text_list: ['one'] }),
});
describe('原划词独立私有传输', () => {
  it('未调用Provider也能在有效操作内切换服务；旧grant不能用于新服务请求', async () => {
    const f = fixture();
    const input = { ...operation, service: 'google' as const };
    await expect(f.commitService(input)).rejects.toThrow();
    await f.begin(begin);
    expect((await f.commitService(input)).preferences.selectionService).toBe('google');
    expect(f.translate).not.toHaveBeenCalled();
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.onServiceCommitted).toHaveBeenCalledOnce();
    await expect(
      f.fetch({ ...operation, request: { url: 'https://translate.googleapis.com/translate_a/t' } }),
    ).rejects.toThrow();
    f.dispose();
  });
  it('提交进行中取消不丢已保存偏好事实，但绝不恢复旧操作', async () => {
    const f = fixture();
    await f.begin(begin);
    const input = { ...operation, service: 'google' as const };
    let resolve!: (value: unknown) => void;
    f.commitSelectionService.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = expect(f.commitService(input)).rejects.toThrow();
    await f.cancel(operation);
    resolve({
      ...input,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: 'pt', selectionService: 'google' },
    });
    await pending;
    expect(f.onServiceCommitted).toHaveBeenCalledOnce();
    await expect(f.fetch({ ...operation, request: request() })).rejects.toThrow();
    f.dispose();
  });
  it('偏好投影与请求服务不符或嵌套getter不得提交到facade', async () => {
    const f = fixture();
    await f.begin(begin);
    const input = { ...operation, service: 'google' as const };
    const getter = vi.fn(() => 'google');
    for (const preferences of [
      { inputTargetLanguage: 'pt', selectionService: 'bing' },
      Object.defineProperty({ inputTargetLanguage: 'pt' }, 'selectionService', {
        get: getter,
        enumerable: true,
      }),
    ]) {
      f.commitSelectionService.mockResolvedValue({
        ...input,
        baseRevision: 1,
        previousRevision: 1,
        revision: 2,
        preferences,
      });
      await expect(f.commitService(input)).rejects.toThrow();
    }
    expect(getter).not.toHaveBeenCalled();
    expect(f.onServiceCommitted).not.toHaveBeenCalled();
    f.dispose();
  });
  it('仅以独立用途及冻结唯一目标请求，无输入目标偏好权限', async () => {
    const f = fixture();
    expect(await f.begin(begin)).toEqual(f.grant);
    await f.fetch({ ...operation, request: request() });
    expect(f.translate).toHaveBeenCalledExactlyOnceWith({
      requestId: 'client_1',
      sourceLanguage: 'en',
      targetLanguage: 'pt',
      paragraphs: [{ id: 'p0', text: 'one' }],
      selectionOperation: operation,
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
    expect(f.beginSelection).not.toHaveBeenCalled();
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
  it('错误/双目标grant拒绝并取消，不把输入fallback带入划词', async () => {
    for (const change of [
      { targetLanguages: ['pt', 'en'] },
      { targetLanguages: ['en'] },
      { operationId: 'wrong' },
      { generation: 0 },
    ]) {
      const f = fixture();
      f.beginSelection.mockResolvedValue({ ...f.grant, ...change });
      await expect(f.begin(begin)).rejects.toThrow();
      expect(f.cancelSelection).toHaveBeenCalledExactlyOnceWith({ operationId: 'selection_1' });
      expect(f.translate).not.toHaveBeenCalled();
      f.dispose();
    }
  });
  it('取消pending begin留墓碑，晚grant不能复活', async () => {
    const f = fixture();
    let done!: (value: unknown) => void;
    f.beginSelection.mockReturnValue(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    const pending = expect(f.begin(begin)).rejects.toThrow();
    await f.cancel({ operationId: 'selection_1' });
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
      let done!: (value: Awaited<ReturnType<ClientSelectionHost['translate']>>) => void;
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

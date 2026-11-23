import { describe, expect, it, vi } from 'vitest';
import { createClientInputTransport } from './client-input-transport';
import { createFixedClientProtocol } from './client-protocol';
import {
  createTranslationInputProtocol,
  type TranslationInputGrant,
} from '../../shared/types/translation-input';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';
import type { ClientInputHost } from './client-input-transport';
function fixture(service: TranslationInputGrant['service'] = 'aibrowse-model') {
  const grant = { operationId: 'input_1', generation: 1, service, targetLanguages: ['pt', 'en'] };
  const beginInput = vi.fn(async (): Promise<unknown> => grant);
  const cancelInput = vi.fn(async () => true);
  const translate = vi.fn<ClientInputHost['translate']>(async (input) => ({
    ok: true,
    translations: input.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
  }));
  const release = vi.fn();
  const commitInputTarget = vi.fn<NonNullable<ClientInputHost['commitInputTarget']>>(
    async (input) => ({
      ...input,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: {
        inputTargetLanguage: input.targetLanguage,
        selectionService: 'aibrowse-model',
      },
    }),
  );
  const onTargetCommitted = vi.fn(() => true);
  const acquire = vi.fn(() => ({ requestId: 'client_1', release }));
  let active = true;
  const options = {
    host: { beginInput, cancelInput, translate, commitInputTarget },
    protocol: createFixedClientProtocol(parseTranslationTermReferences),
    inputProtocol: createTranslationInputProtocol(),
    isActive: () => active,
    acquire,
    onTargetCommitted,
  };
  const transport = createClientInputTransport(options);
  const begin = {
    operationId: 'input_1',
    purpose: 'input' as const,
    requestedTargetLanguage: 'pt',
  };
  return {
    ...transport,
    beginValue: begin,
    grant,
    options,
    beginInput,
    cancelInput,
    translate,
    release,
    acquire,
    commitInputTarget,
    onTargetCommitted,
    retire: () => {
      active = false;
    },
  };
}
const request = (target = 'pt') => ({
  url: 'https://aibrowse-translation.invalid/text',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ source_lang: 'en', target_lang: target, text_list: ['one'] }),
});
describe('原输入私有传输', () => {
  it('只有实际成功并编码的目标可提交偏好，不新发翻译或复用错误票据', async () => {
    const f = fixture();
    const input = { operationId: 'input_1', generation: 1, targetLanguage: 'pt' };
    await f.begin(f.beginValue);
    await expect(f.commitTarget(input)).rejects.toThrow();
    expect(f.commitInputTarget).not.toHaveBeenCalled();
    await f.fetch({ operationId: 'input_1', generation: 1, request: request() });
    for (const changed of [{ targetLanguage: 'en' }, { generation: 2 }, { operationId: 'old' }])
      await expect(f.commitTarget({ ...input, ...changed })).rejects.toThrow();
    expect(await f.commitTarget(input)).toEqual({
      ...input,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: 'pt', selectionService: 'aibrowse-model' },
    });
    expect(f.commitInputTarget).toHaveBeenCalledExactlyOnceWith(input);
    expect(f.onTargetCommitted).toHaveBeenCalledOnce();
    expect(f.translate).toHaveBeenCalledOnce();
    expect(f.acquire).toHaveBeenCalledOnce();
    f.dispose();
  });
  it('失败或畸形译文不会产生目标保存资格', async () => {
    for (const reply of [
      { ok: false as const, code: 'service-error' as const },
      { ok: true as const, translations: [{ id: 'wrong', text: '译文' }] },
    ]) {
      const f = fixture();
      await f.begin(f.beginValue);
      f.translate.mockResolvedValue(reply);
      await expect(
        f.fetch({ operationId: 'input_1', generation: 1, request: request() }),
      ).rejects.toThrow();
      await expect(
        f.commitTarget({ operationId: 'input_1', generation: 1, targetLanguage: 'pt' }),
      ).rejects.toThrow();
      expect(f.commitInputTarget).not.toHaveBeenCalled();
      f.dispose();
    }
  });
  it('错回执与访问器拒绝；取消后的真实保存回执只通知配置，不恢复旧请求', async () => {
    const input = { operationId: 'input_1', generation: 1, targetLanguage: 'pt' };
    for (const change of [
      { operationId: 'input_2' },
      { generation: 2 },
      { targetLanguage: 'en' },
      { revision: 3 },
    ]) {
      const f = fixture();
      await f.begin(f.beginValue);
      await f.fetch({ operationId: 'input_1', generation: 1, request: request() });
      f.commitInputTarget.mockResolvedValue({
        ...input,
        baseRevision: 1,
        previousRevision: 1,
        revision: 2,
        preferences: { inputTargetLanguage: 'pt', selectionService: 'aibrowse-model' },
        ...change,
      });
      await expect(f.commitTarget(input)).rejects.toThrow();
      expect(f.onTargetCommitted).not.toHaveBeenCalled();
      f.dispose();
    }
    const f = fixture();
    await f.begin(f.beginValue);
    await f.fetch({ operationId: 'input_1', generation: 1, request: request() });
    const getter = vi.fn(() => 'pt');
    await expect(
      f.commitTarget(Object.defineProperty({ ...input }, 'targetLanguage', { get: getter })),
    ).rejects.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(f.commitInputTarget).not.toHaveBeenCalled();
    let resolve!: (value: unknown) => void;
    f.commitInputTarget.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = expect(f.commitTarget(input)).rejects.toThrow();
    await f.cancel({ operationId: 'input_1', generation: 1 });
    resolve({
      ...input,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: 'pt', selectionService: 'aibrowse-model' },
    });
    await pending;
    expect(f.onTargetCommitted).toHaveBeenCalledExactlyOnceWith({
      ...input,
      baseRevision: 1,
      previousRevision: 1,
      revision: 2,
      preferences: { inputTargetLanguage: 'pt', selectionService: 'aibrowse-model' },
    });
    f.dispose();
  });
  it('两冻结目标均可解析，HTTP对象不穿过主进程typed边界', async () => {
    const f = fixture();
    await f.begin(f.beginValue);
    for (const targetLanguage of ['pt', 'en']) {
      expect(
        await f.fetch({ operationId: 'input_1', generation: 1, request: request(targetLanguage) }),
      ).toEqual({ translations: [{ text: '译文' }] });
      expect(f.translate).toHaveBeenLastCalledWith({
        requestId: 'client_1',
        sourceLanguage: 'en',
        targetLanguage,
        paragraphs: [{ id: 'p0', text: 'one' }],
        inputOperation: { operationId: 'input_1', generation: 1 },
      });
    }
    expect(f.release).toHaveBeenCalledTimes(2);
    await expect(
      f.fetch({ operationId: 'input_1', generation: 1, request: request('ja') }),
    ).rejects.toThrow();
    expect(f.acquire).toHaveBeenCalledTimes(2);
    f.dispose();
  });
  it('免费wire语种逆映射为canonical，main不会二次转换成另一语言', async () => {
    const f = fixture('google');
    await f.begin(f.beginValue);
    const original = {
      url: 'https://translate-pa.googleapis.com/v1/translateHtml',
      method: 'POST',
      headers: {
        'content-type': 'application/json+protobuf',
        'x-goog-api-key': 'aibrowse-public-client',
      },
      body: JSON.stringify([[['one'], 'en', 'pt-PT'], 'te_lib']),
      retry: 1,
      requestType: 'json',
    };
    expect(await f.fetch({ operationId: 'input_1', generation: 1, request: original })).toEqual([
      ['译文'],
    ]);
    expect(f.translate.mock.calls[0][0].targetLanguage).toBe('pt');
    f.dispose();
  });
  it('等待授权时取消，晚begin不会恢复票据或发请求', async () => {
    const f = fixture();
    let resolve!: (value: unknown) => void;
    f.beginInput.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = f.begin(f.beginValue);
    const rejected = expect(pending).rejects.toThrow();
    expect(await f.cancel({ operationId: 'input_1' })).toBe(true);
    resolve(f.grant);
    await rejected;
    await expect(f.begin(f.beginValue)).rejects.toThrow();
    await expect(
      f.fetch({ operationId: 'input_1', generation: 1, request: request() }),
    ).rejects.toThrow();
    expect(f.translate).not.toHaveBeenCalled();
    f.dispose();
  });
  it('取消一操作不接受错世代；退役后晚响应不可编码回原输入', async () => {
    const f = fixture();
    await f.begin(f.beginValue);
    expect(await f.cancel({ operationId: 'input_1', generation: 2 })).toBe(false);
    let resolve!: (value: Awaited<ReturnType<ClientInputHost['translate']>>) => void;
    f.translate.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = f.fetch({ operationId: 'input_1', generation: 1, request: request() });
    const rejected = expect(pending).rejects.toThrow();
    f.retire();
    resolve({ ok: true, translations: [{ id: 'p0', text: '晚译文' }] });
    await rejected;
    expect(f.release).toHaveBeenCalledOnce();
    f.dispose();
  });
  it('拒绝访问器与非数据开始参数，不执行getter或向host发送', async () => {
    const f = fixture();
    const getter = vi.fn(() => 'input_1');
    const begin = { ...f.beginValue };
    Object.defineProperty(begin, 'operationId', { get: getter, enumerable: true });
    await expect(f.begin(begin)).rejects.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(f.beginInput).not.toHaveBeenCalled();
    f.dispose();
  });
  it('独立序列化工厂保持私有接口，不依赖模块变量', async () => {
    const f = fixture();
    const factory = new Function(
      `return (${createClientInputTransport.toString()})`,
    )() as typeof createClientInputTransport;
    const transport = factory(f.options);
    expect(await transport.begin(f.beginValue)).toEqual(f.grant);
    transport.dispose();
    f.dispose();
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  createTranslationInputProtocol,
  parseTranslationInputBegin,
  parseTranslationInputCancel,
  parseTranslationInputGrant,
  parseTranslationInputOperation,
  parseTranslationInputTargetCommit,
  parseTranslationInputTargetResult,
} from './translation-input';

describe('输入翻译闭合用途协议', () => {
  it('回执必须有受限base，不能从提交请求指定且getter零执行', () => {
    const input = { operationId: 'one', generation: 1, targetLanguage: 'ja' };
    const reply = {
      ...input,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
      baseRevision: 2,
      previousRevision: 4,
      revision: 5,
    };
    expect(parseTranslationInputTargetResult(reply)).toEqual(reply);
    expect(
      parseTranslationInputTargetResult({ ...input, previousRevision: 4, revision: 5 }),
    ).toBeNull();
    for (const baseRevision of [-1, 0.5, '2', NaN, Infinity, 5, Number.MAX_SAFE_INTEGER + 1])
      expect(parseTranslationInputTargetResult({ ...reply, baseRevision })).toBeNull();
    expect(
      parseTranslationInputTargetCommit({
        ...input,
        preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
        baseRevision: 2,
      }),
    ).toBeNull();
    const getter = vi.fn(() => 2);
    expect(
      parseTranslationInputTargetResult(
        Object.defineProperty({ ...reply }, 'baseRevision', { get: getter, enumerable: true }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    const parsed = parseTranslationInputTargetResult(reply)!;
    reply.baseRevision = 0;
    expect(parsed.baseRevision).toBe(2);
    expect(Object.isFrozen(parsed)).toBe(true);
  });
  it('偏好提交只有op/gen/target，回执revision只能同值或递增一', () => {
    const commit = { operationId: 'one', generation: 1, targetLanguage: 'ja' };
    expect(parseTranslationInputTargetCommit(commit)).toEqual(commit);
    for (const extra of [{ revision: 3 }, { values: {} }, { service: 'google' }])
      expect(parseTranslationInputTargetCommit({ ...commit, ...extra })).toBeNull();
    const getter = vi.fn(() => 'ja');
    expect(
      parseTranslationInputTargetCommit(
        Object.defineProperty({ ...commit }, 'targetLanguage', { get: getter }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    for (const revision of [4, 5])
      expect(
        parseTranslationInputTargetResult({
          ...commit,
          preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
          baseRevision: 1,
          previousRevision: 4,
          revision,
        }),
      ).not.toBeNull();
    for (const revision of [3, 6, '5', NaN, Infinity, 4.5])
      expect(
        parseTranslationInputTargetResult({
          ...commit,
          preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
          baseRevision: 1,
          previousRevision: 4,
          revision,
        }),
      ).toBeNull();
    expect(
      parseTranslationInputTargetResult({
        ...commit,
        preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
        baseRevision: 1,
        previousRevision: Number.MAX_SAFE_INTEGER,
        revision: Number.MAX_SAFE_INTEGER + 1,
      }),
    ).toBeNull();
  });
  const begin = { operationId: 'input_1', requestedTargetLanguage: 'ja' };
  const operation = { operationId: 'input_1', generation: 1 };
  const grant = { ...operation, service: 'google', targetLanguages: ['ja', 'en'] };
  it('复制并冻结主进程授予的语种，不保留可变输入引用', () => {
    const input = { ...grant, targetLanguages: [...grant.targetLanguages] };
    const result = parseTranslationInputGrant(input);
    input.targetLanguages[0] = 'de';
    expect(result).toEqual(grant);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result?.targetLanguages)).toBe(true);
  });
  it('开始与取消不接受服务端点、正文或伪造权限字段', () => {
    expect(parseTranslationInputBegin(begin)).toEqual(begin);
    for (const extra of [
      { service: 'google' },
      { url: 'https://example.test' },
      { text: '正文' },
      { purpose: 'page' },
    ]) {
      expect(parseTranslationInputBegin({ ...begin, ...extra })).toBeNull();
      expect(parseTranslationInputCancel({ operationId: 'input_1', ...extra })).toBeNull();
    }
    expect(parseTranslationInputCancel({ operationId: 'input_1' })).toEqual({
      operationId: 'input_1',
    });
    expect(parseTranslationInputCancel(operation)).toEqual(operation);
  });
  it('拒绝无效世代、未知服务及重复或非目标语言', () => {
    for (const generation of [
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      '1',
      undefined,
    ]) {
      expect(parseTranslationInputOperation({ ...operation, generation })).toBeNull();
      expect(parseTranslationInputCancel({ ...operation, generation })).toBeNull();
    }
    expect(parseTranslationInputOperation(operation)).toEqual(operation);
    expect(parseTranslationInputGrant({ ...grant, service: 'custom2' })).toBeNull();
    for (const targetLanguages of [[], ['auto'], ['ja', 'ja'], ['ja', 'en', 'de'], ['../x']]) {
      expect(parseTranslationInputGrant({ ...grant, targetLanguages })).toBeNull();
    }
  });
  it('在读取getter前拒绝继承、访问器和隐藏字段', () => {
    const getter = vi.fn(() => 'input_1');
    for (const parse of [
      parseTranslationInputBegin,
      parseTranslationInputOperation,
      parseTranslationInputCancel,
      parseTranslationInputGrant,
    ]) {
      expect(parse(Object.create(begin))).toBeNull();
    }
    const malicious = { requestedTargetLanguage: 'ja' };
    Object.defineProperty(malicious, 'operationId', { get: getter, enumerable: true });
    expect(parseTranslationInputBegin(malicious)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    const hidden = { ...begin };
    Object.defineProperty(hidden, 'operationId', { value: 'input_1', enumerable: false });
    expect(parseTranslationInputBegin(hidden)).toBeNull();
  });
  it('语种列表不接受稀疏、额外键或索引getter', () => {
    const sparse = Array<string>(2);
    sparse[1] = 'en';
    const extra = Object.assign(['ja'], { hidden: true });
    const getter = vi.fn(() => 'ja');
    const access: string[] = [];
    Object.defineProperty(access, '0', { get: getter, enumerable: true });
    for (const targetLanguages of [sparse, extra, access]) {
      expect(parseTranslationInputGrant({ ...grant, targetLanguages })).toBeNull();
    }
    expect(getter).not.toHaveBeenCalled();
  });
  it('序列化工厂不依赖main或模块外闭包', () => {
    const protocol = new Function(
      `return (${createTranslationInputProtocol.toString()})()`,
    )() as ReturnType<typeof createTranslationInputProtocol>;
    expect(protocol.parseBegin(begin)).toEqual(begin);
    expect(protocol.parseGrant(grant)).toEqual(grant);
  });
});

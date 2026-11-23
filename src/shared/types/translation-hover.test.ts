import { describe, expect, it, vi } from 'vitest';
import { createTranslationHoverProtocol } from './translation-hover';

describe('悬停用途闭合协议', () => {
  const protocol = createTranslationHoverProtocol();
  const begin = { operationId: 'hover_1', requestedTargetLanguage: 'zh-CN' };
  const operation = { operationId: 'hover_1', generation: 1 };
  const grant = { ...operation, service: 'bing', targetLanguages: ['zh-CN'] };
  it('仅授权单目标和固定服务，不授输入偏好权限', () => {
    expect(Object.keys(protocol).sort()).toEqual([
      'parseBegin',
      'parseCancel',
      'parseGrant',
      'parseOperation',
    ]);
    expect(protocol.parseBegin(begin)).toEqual(begin);
    expect(protocol.parseCancel({ operationId: 'hover_1' })).toEqual({ operationId: 'hover_1' });
    expect(protocol.parseOperation(operation)).toEqual(operation);
    const parsed = protocol.parseGrant(grant)!;
    expect(parsed).toEqual(grant);
    expect(Object.isFrozen(parsed.targetLanguages)).toBe(true);
    for (const targetLanguages of [[], ['zh-CN', 'en'], ['auto'], new Array(1)])
      expect(protocol.parseGrant({ ...grant, targetLanguages })).toBeNull();
    expect(protocol.parseGrant({ ...grant, service: 'custom' })).toBeNull();
    for (const extra of [
      { service: 'bing' },
      { purpose: 'input' },
      { endpoint: 'https://example.test' },
    ])
      expect(protocol.parseBegin({ ...begin, ...extra })).toBeNull();
  });
  it('拒绝getter、隐藏字段、继承数据和无效世代', () => {
    const getter = vi.fn(() => 'hover_1');
    expect(
      protocol.parseBegin(Object.defineProperty({ ...begin }, 'operationId', { get: getter })),
    ).toBeNull();
    expect(protocol.parseBegin(Object.create(begin))).toBeNull();
    expect(
      protocol.parseBegin(Object.defineProperty({ ...begin }, 'extra', { value: 1 })),
    ).toBeNull();
    const targets = Object.defineProperty(['zh-CN'], '0', { get: getter });
    expect(protocol.parseGrant({ ...grant, targetLanguages: targets })).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    for (const generation of [
      0,
      -1,
      NaN,
      Infinity,
      0.5,
      Number.MAX_SAFE_INTEGER + 1,
      '1',
      undefined,
    ])
      expect(protocol.parseOperation({ ...operation, generation })).toBeNull();
  });
  it('序列化函数不依赖输入协议或模块闭包', () => {
    const copy = new Function(
      `return (${createTranslationHoverProtocol.toString()})()`,
    )() as typeof protocol;
    expect(copy.parseGrant(grant)).toEqual(grant);
    expect(copy.parseBegin({ ...begin, targetLanguage: 'en' })).toBeNull();
  });
});

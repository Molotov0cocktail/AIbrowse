import { describe, expect, it } from 'vitest';
import {
  allowedModelRequest,
  MODEL_BUDGET,
  MODEL_CASES,
  MODEL_ENDPOINT,
  terminalModelStatus,
} from './model-live-policy';

describe('真实模型资格出口', () => {
  const request = { method: 'POST', redirect: 'error' as const };
  it('预检与准备模式无网络授权', () => {
    for (const mode of ['preflight', 'prepare', 'unknown'])
      expect(allowedModelRequest(mode, MODEL_ENDPOINT, request, true, 0, false)).toBe(false);
  });
  it('固定目标、方法、重定向、用途、预算和停止状态均不可绕过', () => {
    expect(allowedModelRequest('execute', MODEL_ENDPOINT, request, true, 5, false)).toBe(true);
    expect(allowedModelRequest('execute', MODEL_ENDPOINT + '?x=1', request, true, 0, false)).toBe(
      false,
    );
    expect(
      allowedModelRequest(
        'execute',
        MODEL_ENDPOINT,
        { ...request, redirect: 'follow' },
        true,
        0,
        false,
      ),
    ).toBe(false);
    expect(
      allowedModelRequest('execute', MODEL_ENDPOINT, { ...request, method: 'GET' }, true, 0, false),
    ).toBe(false);
    expect(allowedModelRequest('execute', MODEL_ENDPOINT, request, false, 0, false)).toBe(false);
    expect(allowedModelRequest('execute', MODEL_ENDPOINT, request, true, 6, false)).toBe(false);
    expect(allowedModelRequest('execute', MODEL_ENDPOINT, request, true, 0, true)).toBe(false);
  });
  it('鉴权余额与限流状态立即停止', () => {
    for (const status of [401, 402, 403, 429]) expect(terminalModelStatus(status)).toBe(true);
    expect(terminalModelStatus(200)).toBe(false);
  });
  it('合成PDF模式只允许一次同目标请求', () => {
    expect(allowedModelRequest('workspace-pdf', MODEL_ENDPOINT, request, true, 0, false)).toBe(
      true,
    );
    expect(allowedModelRequest('workspace-pdf', MODEL_ENDPOINT, request, true, 1, false)).toBe(
      false,
    );
  });
  it('六个固定自写批次在预算内并具有独立段ID', () => {
    expect(MODEL_CASES).toHaveLength(MODEL_BUDGET.requests);
    const ids = MODEL_CASES.flatMap((fixture) =>
      fixture.batch.paragraphs.map((paragraph) => paragraph.id),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});

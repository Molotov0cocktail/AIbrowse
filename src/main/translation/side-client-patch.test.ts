import { describe, expect, it } from 'vitest';
import { patchSideClient, SIDE_CLIENT_SHA256 } from './side-client-patch';

describe('原侧栏脚本身份门', () => {
  it('拒绝未知脚本而不产生部分修补结果', () => {
    expect(() => patchSideClient('function VAe(){}')).toThrow('身份不匹配');
    expect(SIDE_CLIENT_SHA256).toMatch(/^[a-f0-9]{64}$/);
  });
});

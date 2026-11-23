import { expect, it } from 'vitest';
import { patchClientHover } from './client-hover-patch';
it('悬停补丁拒绝未绑定原件', () => {
  expect(() => patchClientHover('', '')).toThrow('悬停原模块身份不符');
});

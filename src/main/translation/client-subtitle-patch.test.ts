import { expect, it } from 'vitest';
import { patchClientSubtitle } from './client-subtitle-patch';
it('字幕补丁拒绝未绑定原件，不按相似函数回退', () => {
  expect(() => patchClientSubtitle('', '')).toThrow('字幕原模块身份不符');
});

import { expect, it } from 'vitest';
import { patchClientSelection } from './client-selection-patch';
it('划词接点不接受未知原件', () => {
  expect(() => patchClientSelection('', '')).toThrow('划词原模块身份不符');
});

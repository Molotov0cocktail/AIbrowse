import { expect, it } from 'vitest';
import { patchClientInput } from './client-input-patch';

it('原输入补丁不接受缺失或重复的固定入口', () => {
  expect(() => patchClientInput('')).toThrow('固定原输入函数边界不唯一');
  expect(() => patchClientInput('B$e(o).catch(a=>{})B$e(o).catch(a=>{})')).toThrow(
    '固定原输入函数边界不唯一',
  );
});
it('生命周期适配先核对完整原件身份', () => {
  expect(() => patchClientInput('changed', 'B$e(o).catch(a=>{})')).toThrow(
    '生命周期原模块身份不符',
  );
});

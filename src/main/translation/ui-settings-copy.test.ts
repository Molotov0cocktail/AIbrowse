import { expect, it, vi } from 'vitest';
import { copyUiSettingsPatch } from './ui-settings-copy';

it('复制实际嵌套偏好并隔离调用后的原对象修改', () => {
  const input = { generalRule: { 'selectionTranslation.add': { enable: false } } };
  const copied = copyUiSettingsPatch(input);
  input.generalRule['selectionTranslation.add'].enable = true;
  expect(copied).toEqual({ generalRule: { 'selectionTranslation.add': { enable: false } } });
});
it('拒绝访问器和序列化钩子且不执行它们', () => {
  const get = vi.fn(() => 'ignored');
  for (const input of [
    Object.defineProperty({}, 'popupMode', { get, enumerable: true }),
    { generalRule: Object.defineProperty({}, 'mouseHoverHoldKey', { get, enumerable: true }) },
    { toJSON: get },
    Object.create({ toJSON: get }) as object,
    { nested: Object.create({ toJSON: get }) as object },
  ])
    expect(() => copyUiSettingsPatch(input)).toThrow();
  expect(get).not.toHaveBeenCalled();
});
it('拒绝循环、稀疏或带隐藏/符号字段的数据及超预算快照', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const sparse: string[] = Array(2);
  sparse[1] = 'input';
  for (const input of [
    cyclic,
    { disabled: sparse },
    Object.defineProperty({}, 'hidden', { value: 1 }),
    { [Symbol('hidden')]: true },
    { text: 'x'.repeat(16384) },
    { value: NaN },
    { value: undefined },
  ])
    expect(() => copyUiSettingsPatch(input)).toThrow();
});

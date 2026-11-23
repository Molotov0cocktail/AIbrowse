import { expect, it, vi } from 'vitest';
import { refineSmallTextBounds } from './local-ocr-text-bounds';

const size = { width: 1000, height: 1000 };
const line = {
  x: 100,
  y: 200,
  width: 100,
  height: 32,
  source: 'Small type',
  confidence: 'clear' as const,
};

it('encloses faint antialias and every foreground pixel even when high contrast is sparse', () => {
  const bitmap = Buffer.alloc(100 * 32 * 4, 255);
  bitmap.writeUInt32LE(0xffebebeb, (9 * 100 + 11) * 4);
  bitmap.writeUInt32LE(0xff181818, (19 * 100 + 85) * 4);
  const accepted = Object.freeze([Object.freeze(line)]);
  expect(refineSmallTextBounds(accepted, size, () => bitmap)).toEqual([
    { ...line, x: 109, y: 207, width: 79, height: 15 },
  ]);
});

it.each([
  ['仅低对比内容', 9, 11, 0xfffefefe],
  ['半透明内容', 9, 11, 0x78444444],
  ['异色触及外圈', 0, 11, 0xff212121],
] as const)('%s 保留原框', (_case, row, column, pixel) => {
  const bitmap = Buffer.alloc(100 * 32 * 4, 255);
  bitmap.writeUInt32LE(pixel, (row * 100 + column) * 4);
  const original = [line];
  expect(refineSmallTextBounds(original, size, () => bitmap)).toBe(original);
});

it('keeps the original when exact pixels are unavailable', () => {
  const original = [line];
  expect(refineSmallTextBounds(original, size, () => Buffer.alloc(0))).toBe(original);
  expect(
    refineSmallTextBounds(original, size, () => {
      throw new Error('测试栅格失效');
    }),
  ).toBe(original);
});

it('does not read an uncertain or elongated vertical box', () => {
  const original = [
    { ...line, confidence: 'uncertain' as const },
    { ...line, width: 32, height: 100 },
  ];
  const read = vi.fn(() => Buffer.alloc(0));
  expect(refineSmallTextBounds(original, size, read)).toBe(original);
  expect(read).not.toHaveBeenCalled();
});

it('shares the scan budget across eligible results', () => {
  const wide = { ...line, x: 0, width: 1000 };
  const original = [wide, { ...wide, y: 280 }];
  const read = vi.fn(() => Buffer.alloc(0));
  expect(refineSmallTextBounds(original, { width: 4000, height: 1000 }, read)).toBe(original);
  expect(read).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 200, width: 4000, height: 32 });
});

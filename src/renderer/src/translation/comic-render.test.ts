import { expect, it } from 'vitest';
import { planComicMasks } from './comic-render';
import type { VisualTranslationBox } from '../../../shared/types/translation-region';

const box: VisualTranslationBox = {
  x: 100,
  y: 100,
  width: 600,
  height: 600,
  source: 'か',
  target: '你好',
  confidence: 'clear',
};

function raster() {
  const width = 60;
  const height = 40;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x: number, y: number, rgba: readonly number[]) =>
    data.set(rgba, (y * width + x) * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++)
      paint(x, y, x > 4 && x < 44 && y > 2 && y < 30 ? [255, 255, 255, 255] : [220, 90, 20, 255]);
  }
  for (let y = 10; y <= 14; y++) paint(22, y, [33, 33, 33, 255]);
  return { width, height, data, paint };
}

it('纯色边缘和可分离的原字只生成精确气泡遮罩，规划不改任何像素', () => {
  const input = raster();
  const original = Uint8ClampedArray.from(input.data);
  expect(planComicMasks(input, [box])).toEqual([
    { x: 6, y: 4, width: 36, height: 24, background: [255, 255, 255], foreground: 0, text: '你好' },
  ]);
  expect(input.data).toEqual(original);
});

it('不确定文字、重叠框、彩图纹理、透明与边缘切到内容都阻止整图成图', () => {
  expect(planComicMasks(raster(), [{ ...box, confidence: 'uncertain' }])).toBeNull();
  expect(planComicMasks(raster(), [box, box])).toBeNull();
  for (const [x, y, rgba] of [
    [12, 12, [130, 180, 140, 255]],
    [6, 8, [0, 0, 0, 255]],
    [36, 10, [255, 255, 255, 90]],
  ] as const) {
    const input = raster();
    input.paint(x, y, rgba);
    expect(planComicMasks(input, [box])).toBeNull();
  }
});

it('离散黑点网纹不会被当作可擦除的原文字', () => {
  const input = raster();
  for (let y = 10; y <= 14; y++) input.paint(22, y, [255, 255, 255, 255]);
  for (let y = 8; y <= 22; y += 4) {
    for (let x = 9; x <= 38; x += 4) input.paint(x, y, [0, 0, 0, 255]);
  }
  expect(planComicMasks(input, [box])).toBeNull();
});

it('明确选择单一气泡时只替换缓变浅底上的相连原字', () => {
  const input = raster();
  const color = (x: number, y: number) => [205 + (x % 17), 230 + (y % 11), 192 + (x % 23), 255];
  for (let y = 4; y < 28; y++) {
    for (let x = 6; x < 42; x++) input.paint(x, y, color(x, y));
  }
  for (let y = 10; y <= 14; y++) input.paint(22, y, [12, 12, 12, 255]);
  input.paint(24, 10, [12, 12, 12, 255]);
  expect(planComicMasks(input, [box])).toBeNull();
  const [mask] = planComicMasks(input, [box], true)!;
  expect(mask.patch).toBeDefined();
  const changed: [number, number][] = [];
  for (let row = 0; row < mask.height; row++) {
    for (let column = 0; column < mask.width; column++) {
      const before = ((mask.y + row) * input.width + mask.x + column) * 4;
      const after = (row * mask.width + column) * 4;
      if (
        mask.patch!.subarray(after, after + 4).some((value, i) => value !== input.data[before + i])
      )
        changed.push([mask.x + column, mask.y + row]);
    }
  }
  for (let row = 10; row <= 14; row++) expect(changed).toContainEqual([22, row]);
  expect(changed).not.toContainEqual([24, 10]);
  expect(changed.every(([x, y]) => Math.abs(x - 22) + Math.max(10 - y, 0, y - 14) <= 2)).toBe(true);
  input.paint(6, 6, [0, 0, 0, 255]);
  expect(planComicMasks(input, [box], true)).toBeNull();
});

it('浅底高频纹理不会因另有相连文字而被判成可修补气泡', () => {
  const input = raster();
  for (let y = 4; y < 28; y++) {
    for (let x = 6; x < 42; x++) {
      const green = (x + y) % 2 ? 212 : 245;
      input.paint(x, y, [green - 5, green, green - 8, 255]);
    }
  }
  for (let y = 10; y <= 14; y++) input.paint(22, y, [12, 12, 12, 255]);
  expect(planComicMasks(input, [box], true)).toBeNull();
});

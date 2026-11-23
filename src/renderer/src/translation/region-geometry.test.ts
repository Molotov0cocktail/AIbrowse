import { expect, it } from 'vitest';
import { previewPoint, selectionPixels } from './region-geometry';

it('受页面位置与缩放影响的反向拖选对应同一预览的向内取整像素', () => {
  const frame = { left: 40, top: -20, width: 400, height: 200 } as DOMRectReadOnly;
  const from = previewPoint(240.5, 130.25, frame);
  const to = previewPoint(80.25, -10.5, frame);
  expect(selectionPixels(from, to, 800, 400)).toEqual({ x: 81, y: 19, width: 320, height: 281 });
  expect(previewPoint(1000, -200, frame)).toEqual({ x: 1, y: 0 });
  expect(selectionPixels(from, from, 800, 400)).toBeNull();
});

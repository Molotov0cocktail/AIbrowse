import {
  translationRegionLimits,
  type PixelSelection,
} from '../../../shared/types/translation-region';

export interface PreviewPoint {
  x: number;
  y: number;
}

export function previewPoint(
  clientX: number,
  clientY: number,
  frame: DOMRectReadOnly,
): PreviewPoint {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return {
    x: clamp((clientX - frame.left) / frame.width),
    y: clamp((clientY - frame.top) / frame.height),
  };
}

export function selectionPixels(
  a: PreviewPoint,
  b: PreviewPoint,
  width: number,
  height: number,
): PixelSelection | null {
  const x = Math.ceil(Math.min(a.x, b.x) * width);
  const y = Math.ceil(Math.min(a.y, b.y) * height);
  const right = Math.floor(Math.max(a.x, b.x) * width);
  const bottom = Math.floor(Math.max(a.y, b.y) * height);
  if (
    right - x < translationRegionLimits.minimumEdge ||
    bottom - y < translationRegionLimits.minimumEdge
  )
    return null;
  return { x, y, width: right - x, height: bottom - y };
}

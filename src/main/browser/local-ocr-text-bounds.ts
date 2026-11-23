import type { PixelSelection, VisualOcrBox } from '../../shared/types/translation-region';

const scanLimit = 250_000;
const padding = 2;

function inkBounds(bitmap: Buffer, width: number, height: number): PixelSelection | null {
  if (bitmap.length !== width * height * 4) return null;
  // Windows NativeImage N32 pixels have three color bytes followed by the alpha byte.
  const background = bitmap.readUInt32LE(0);
  if (background >>> 24 !== 255) return null;
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  let highContrast = false;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = 4 * (y * width + x);
      const pixel = bitmap.readUInt32LE(offset);
      if (pixel === background) continue;
      if (pixel >>> 24 !== 255 || x === 0 || y === 0 || x === width - 1 || y === height - 1)
        return null;
      highContrast ||=
        Math.abs(bitmap[offset]! - bitmap[0]!) >= 64 ||
        Math.abs(bitmap[offset + 1]! - bitmap[1]!) >= 64 ||
        Math.abs(bitmap[offset + 2]! - bitmap[2]!) >= 64;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  return highContrast ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

/** Tighten only short, clear horizontal lines on a solid opaque background. */
export function refineSmallTextBounds(
  boxes: readonly VisualOcrBox[],
  size: { width: number; height: number },
  readBitmap: (rect: PixelSelection) => Buffer,
): readonly VisualOcrBox[] {
  let remaining = scanLimit;
  let changed = false;
  try {
    const refined = boxes.map((box) => {
      if (box.confidence !== 'clear') return box;
      const x = Math.floor((box.x * size.width) / 1000);
      const y = Math.floor((box.y * size.height) / 1000);
      const right = Math.ceil(((box.x + box.width) * size.width) / 1000);
      const bottom = Math.ceil(((box.y + box.height) * size.height) / 1000);
      const width = right - x;
      const height = bottom - y;
      const area = width * height;
      if (height < 12 || height > 36 || width < 3 * height || area > remaining) return box;
      remaining -= area;
      const ink = inkBounds(readBitmap({ x, y, width, height }), width, height);
      if (!ink) return box;
      const leftEdge = Math.max(box.x, Math.floor(((x + ink.x - padding) * 1000) / size.width));
      const topEdge = Math.max(box.y, Math.floor(((y + ink.y - padding) * 1000) / size.height));
      const rightEdge = Math.min(
        box.x + box.width,
        Math.ceil(((x + ink.x + ink.width + padding) * 1000) / size.width),
      );
      const bottomEdge = Math.min(
        box.y + box.height,
        Math.ceil(((y + ink.y + ink.height + padding) * 1000) / size.height),
      );
      const bounds = {
        x: leftEdge,
        y: topEdge,
        width: rightEdge - leftEdge,
        height: bottomEdge - topEdge,
      };
      if (
        bounds.width <= 0 ||
        bounds.height <= 0 ||
        (bounds.width === box.width && bounds.height === box.height)
      )
        return box;
      changed = true;
      return { ...box, ...bounds };
    });
    return changed ? refined : boxes;
  } catch {
    // The original detector boxes still represent an accepted OCR result.
    return boxes;
  }
}

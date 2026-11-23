import {
  translationRegionLimits as limits,
  type PixelSelection,
  type VisualTranslationBox,
} from '../../../shared/types/translation-region';

interface ComicMask extends PixelSelection {
  background: readonly [number, number, number];
  foreground: 0 | 255;
  text: string;
  patch?: Uint8ClampedArray<ArrayBuffer>;
}

type Background = readonly [number, number, number];
const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function flatInk(
  data: ImageData['data'],
  stride: number,
  { x, y, width, height }: PixelSelection,
  background: Background,
  foreground: 0 | 255,
): boolean {
  const channel = background.reduce(
    (selected, value, index) =>
      Math.abs(value - foreground) > Math.abs(background[selected] - foreground) ? index : selected,
    0,
  );
  const backgroundAt = (position: number) =>
    background.every((value, index) => value === data[position + index]);
  let ink = 0;
  let connected = 0;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const position = (y + row) * stride + (x + column) * 4;
      if (data[position + 3] !== 255) return false;
      if (backgroundAt(position)) continue;
      if (row === 0 || column === 0 || row === height - 1 || column === width - 1) return false;
      const opacity =
        (data[position + channel] - background[channel]) / (foreground - background[channel]);
      if (
        opacity < 0 ||
        opacity > 1 ||
        !background.every(
          (value, index) =>
            Math.abs(data[position + index] - (value + (foreground - value) * opacity)) <= 2,
        )
      )
        return false;
      ink++;
      if (
        !backgroundAt(position - 4) ||
        !backgroundAt(position + 4) ||
        !backgroundAt(position - stride) ||
        !backgroundAt(position + stride)
      )
        connected++;
    }
  }
  return ink >= 3 && connected * 2 >= ink && ink <= (width * height) / 2;
}

function shadedInkPatch(
  data: ImageData['data'],
  stride: number,
  { x, y, width, height }: PixelSelection,
) {
  if (width * height > 300_000) return null;
  const output = new Uint8ClampedArray(width * height * 4);
  const ink = new Uint8Array(width * height);
  const offset = (column: number, row: number) => (y + row) * stride + (x + column) * 4;
  let count = 0;
  for (let row = 0; row < height; row++) {
    const v = row / (height - 1);
    for (let column = 0; column < width; column++) {
      const u = column / (width - 1);
      const at = offset(column, row);
      const i = row * width + column;
      if (data[at + 3] !== 255) return null;
      output.set(data.subarray(at, at + 4), i * 4);
      const light = luminance(data[at], data[at + 1], data[at + 2]);
      if (row === 0 || column === 0 || row === height - 1 || column === width - 1) {
        if (light < 120) return null;
        continue;
      }
      const expected = [0, 1, 2].map(
        (c) =>
          ((1 - u) * data[offset(0, row) + c] +
            u * data[offset(width - 1, row) + c] +
            (1 - v) * data[offset(column, 0) + c] +
            v * data[offset(column, height - 1) + c]) /
          2,
      );
      const shade = luminance(expected[0], expected[1], expected[2]);
      const contrast = shade - light;
      if (contrast < 32) continue;
      const inkColor = expected.every(
        (value, c) => Math.abs(data[at + c] - value * (light / shade)) <= 28,
      );
      if (!inkColor) return null;
      ink[i] = 1;
      count++;
      output.set(expected, i * 4);
    }
  }
  if (count < 3 || count > (width * height) / 3) return null;
  let connected = 0;
  let backgroundPairs = 0;
  let roughPairs = 0;
  for (let row = 1; row < height - 1; row++) {
    for (let column = 1; column < width - 1; column++) {
      const i = row * width + column;
      const at = offset(column, row);
      if (ink[i] === 1) {
        const neighbors = [ink[i - 1], ink[i + 1], ink[i - width], ink[i + width]];
        if (neighbors.some((value) => value === 1 || value === 3)) {
          ink[i] = 3;
          connected++;
        } else {
          ink[i] = 4;
          output.set(data.subarray(at, at + 4), i * 4);
        }
        continue;
      }
      for (const [neighbor, other] of [
        [i + 1, at + 4],
        [i + width, at + stride],
      ]) {
        if (ink[neighbor] === 1 || ink[neighbor] === 3) continue;
        backgroundPairs++;
        if ([0, 1, 2].some((channel) => Math.abs(data[at + channel] - data[other + channel]) >= 20))
          roughPairs++;
      }
    }
  }
  if (connected < 3 || connected * 4 < count * 3 || roughPairs * 10 > backgroundPairs) return null;
  const mask = new Uint8Array(ink.length);
  for (let row = 1; row < height - 1; row++) {
    for (let column = 1; column < width - 1; column++) {
      if (ink[row * width + column] !== 3) continue;
      for (let y = Math.max(1, row - 2); y <= Math.min(height - 2, row + 2); y++) {
        const reach = 2 - Math.abs(y - row);
        for (let x = Math.max(1, column - reach); x <= Math.min(width - 2, column + reach); x++) {
          const i = y * width + x;
          if (ink[i] !== 4) mask[i] = 1;
        }
      }
    }
  }
  const replacement: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) replacement.push(i * 4);
  if (replacement.length * 2 > width * height) return null;
  const pixels = Float32Array.from(output);
  const line = width * 4;
  // Relax the ink mask against the neighboring original pixels before quantizing once.
  for (let pass = 0; pass < 24; pass++) {
    for (const at of replacement) {
      for (let channel = at; channel < at + 3; channel++)
        pixels[channel] =
          (pixels[channel - 4] +
            pixels[channel + 4] +
            pixels[channel - line] +
            pixels[channel + line]) /
          4;
    }
  }
  for (const at of replacement) output.set(pixels.subarray(at, at + 3), at);
  return output;
}

/** Only flat, opaque bubbles with separable ink qualify for rectangular reconstruction. */
export function planComicMasks(
  { data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>,
  boxes: readonly VisualTranslationBox[],
  allowShadedBubble = false,
): ComicMask[] | null {
  if (
    !width ||
    !height ||
    width > limits.edge ||
    height > limits.edge ||
    width * height > limits.pixels ||
    data.length !== width * height * 4 ||
    !boxes.length ||
    boxes.length > 64
  )
    return null;
  const masks: ComicMask[] = [];
  const offset = (x: number, y: number) => (y * width + x) * 4;
  for (const box of boxes) {
    if (box.confidence !== 'clear') return null;
    const x = Math.floor((box.x * width) / 1000);
    const y = Math.floor((box.y * height) / 1000);
    const right = Math.ceil(((box.x + box.width) * width) / 1000);
    const bottom = Math.ceil(((box.y + box.height) * height) / 1000);
    if (
      x < 0 ||
      y < 0 ||
      right > width ||
      bottom > height ||
      right - x < 12 ||
      bottom - y < 12 ||
      masks.some(
        (mask) =>
          x < mask.x + mask.width && mask.x < right && y < mask.y + mask.height && mask.y < bottom,
      )
    )
      return null;
    const first = offset(x, y);
    const background = [data[first], data[first + 1], data[first + 2]] as const;
    const foreground = luminance(...background) < 128 ? 255 : 0;
    const bounds = { x, y, width: right - x, height: bottom - y };
    const flat = flatInk(data, width * 4, bounds, background, foreground);
    const patch =
      !flat && allowShadedBubble && boxes.length === 1
        ? shadedInkPatch(data, width * 4, bounds)
        : null;
    if (!flat && !patch) return null;
    masks.push({
      ...bounds,
      background,
      foreground: patch ? 0 : foreground,
      text: box.target,
      ...(patch ? { patch } : {}),
    });
  }
  return masks;
}

function fitBubbleText(ctx: CanvasRenderingContext2D, mask: ComicMask) {
  const maxWidth = mask.width - 8;
  const maxHeight = mask.height - 6;
  if (mask.text.length > 512) return null;
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const units = Array.from(graphemes.segment(mask.text), ({ segment }) => segment);
  for (let size = Math.min(48, Math.floor(maxHeight / 1.25)); size >= 12; size--) {
    const font = `${size}px system-ui, sans-serif`;
    ctx.font = font;
    const lines: string[] = [];
    let line = '';
    for (const unit of units) {
      if (unit === '\n' || ctx.measureText(line + unit).width > maxWidth) {
        if (line.trim()) lines.push(line.trim());
        line = unit === '\n' ? '' : unit.trimStart();
      } else line += unit;
    }
    if (line.trim()) lines.push(line.trim());
    const lineHeight = size * 1.25;
    if (
      lines.length &&
      lines.length * lineHeight <= maxHeight &&
      (lines.length === 1 || (lines.at(-1)?.match(/[\p{L}\p{N}]/gu)?.length ?? 0) > 1) &&
      lines.every((value) => ctx.measureText(value).width <= maxWidth)
    )
      return { font, lines, lineHeight };
  }
  return null;
}

export async function composeComicImage(
  png: string,
  boxes: readonly VisualTranslationBox[],
  allowShadedBubble = false,
): Promise<string | null> {
  const image = new Image();
  image.src = png;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0);
  const masks = planComicMasks(
    ctx.getImageData(0, 0, canvas.width, canvas.height),
    boxes,
    allowShadedBubble,
  );
  if (!masks) return null;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const mask of masks) {
    const typography = fitBubbleText(ctx, mask);
    if (!typography) return null;
    if (mask.patch)
      ctx.putImageData(new ImageData(mask.patch, mask.width, mask.height), mask.x, mask.y);
    else {
      ctx.fillStyle = `rgb(${mask.background.join(' ')})`;
      ctx.fillRect(mask.x, mask.y, mask.width, mask.height);
    }
    ctx.font = typography.font;
    const ink = mask.foreground;
    ctx.fillStyle = `rgb(${ink} ${ink} ${ink})`;
    const firstLine =
      mask.y + (mask.height - (typography.lines.length - 1) * typography.lineHeight) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(mask.x, mask.y, mask.width, mask.height);
    ctx.clip();
    typography.lines.forEach((line, index) =>
      ctx.fillText(line, mask.x + mask.width / 2, firstLine + index * typography.lineHeight),
    );
    ctx.restore();
  }
  return canvas.toDataURL('image/png');
}

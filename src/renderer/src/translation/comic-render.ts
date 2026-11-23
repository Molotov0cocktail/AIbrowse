import {
  translationRegionLimits as limits,
  type PixelSelection,
  type VisualTranslationBox,
} from '../../../shared/types/translation-region';

interface ComicMask extends PixelSelection {
  background: readonly [number, number, number];
  foreground: 0 | 255;
  text: string;
}

/** Only flat, opaque bubbles with separable ink qualify for rectangular reconstruction. */
export function planComicMasks(
  { data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>,
  boxes: readonly VisualTranslationBox[],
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
    const luminosity = 0.2126 * background[0] + 0.7152 * background[1] + 0.0722 * background[2];
    const foreground = luminosity < 128 ? 255 : 0;
    const channel = background.reduce(
      (selected, value, index) =>
        Math.abs(value - foreground) > Math.abs(background[selected] - foreground)
          ? index
          : selected,
      0,
    );
    let ink = 0;
    let connected = 0;
    const backgroundAt = (position: number) =>
      background.every((value, index) => value === data[position + index]);
    for (let row = y; row < bottom; row++) {
      for (let column = x; column < right; column++) {
        const position = offset(column, row);
        if (data[position + 3] !== 255) return null;
        if (backgroundAt(position)) continue;
        if (row === y || column === x || row === bottom - 1 || column === right - 1) return null;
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
          return null;
        ink++;
        if (
          !backgroundAt(position - 4) ||
          !backgroundAt(position + 4) ||
          !backgroundAt(position - width * 4) ||
          !backgroundAt(position + width * 4)
        )
          connected++;
      }
    }
    if (ink < 3 || connected * 2 < ink || ink > ((right - x) * (bottom - y)) / 2) return null;
    masks.push({
      x,
      y,
      width: right - x,
      height: bottom - y,
      background,
      foreground,
      text: box.target,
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
      lines.every((value) => ctx.measureText(value).width <= maxWidth)
    )
      return { font, lines, lineHeight };
  }
  return null;
}

export async function composeComicImage(
  png: string,
  boxes: readonly VisualTranslationBox[],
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
  const masks = planComicMasks(ctx.getImageData(0, 0, canvas.width, canvas.height), boxes);
  if (!masks) return null;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const mask of masks) {
    const typography = fitBubbleText(ctx, mask);
    if (!typography) return null;
    ctx.fillStyle = `rgb(${mask.background.join(' ')})`;
    ctx.fillRect(mask.x, mask.y, mask.width, mask.height);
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

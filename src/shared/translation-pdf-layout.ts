import type { RegionOcrReply, VisualOcrBox } from './types/translation-region';
import type { TranslationWorkspaceSaveReply } from './types/translation-workspace';

export type PdfMatrix = readonly [number, number, number, number, number, number];
type Point = readonly [number, number];
export interface PdfRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export type PdfGraphic =
  | { kind: 'push' | 'pop' | 'image' | 'unmapped' }
  | { kind: 'transform'; matrix: PdfMatrix }
  | { kind: 'rule'; from: Point; to: Point };

export interface PdfLayoutLine {
  readonly id: string;
  readonly text: string;
  readonly box: PdfRect;
}

export type PdfRegion =
  | { kind: 'line'; line: PdfLayoutLine; box: PdfRect }
  | {
      kind: 'table';
      cells: readonly (readonly (readonly PdfLayoutLine[])[])[];
      columnEdges: readonly number[];
      rowEdges: readonly number[];
      box: PdfRect;
    }
  | { kind: 'ocr'; box: PdfRect };

export interface PdfPageLayout {
  readonly width: number;
  readonly height: number;
  readonly regions: readonly PdfRegion[];
  readonly incomplete: boolean;
  readonly uncertain: boolean;
}

export function resolvePdfPage(
  page: PdfPageLayout,
  number: number,
  recognized: ReadonlyMap<string, readonly VisualOcrBox[]>,
): PdfPageLayout {
  let incomplete = page.uncertain;
  const regions = page.regions.flatMap<PdfRegion>((region, index) => {
    if (region.kind !== 'ocr') return [region];
    const rows = recognized.get(`${number}-${index}`);
    if (!rows?.length || rows.some(({ confidence }) => confidence !== 'clear')) {
      incomplete = true;
      return [region];
    }
    const bounds = region.box;
    const x = (offset: number) => bounds.left + ((bounds.right - bounds.left) * offset) / 1000;
    const y = (offset: number) => bounds.top + ((bounds.bottom - bounds.top) * offset) / 1000;
    return rows.map((row, position) => {
      const box = {
        left: x(row.x),
        right: x(row.x + row.width),
        top: y(row.y),
        bottom: y(row.y + row.height),
      };
      return {
        kind: 'line',
        line: { id: `${number}-ocr-${index}-${position}`, text: row.source, box },
        box,
      };
    });
  });
  return { ...page, regions, incomplete };
}

export const pdfWorkspaceLimits = Object.freeze({
  bytes: 16 * 1024 ** 2,
  pages: 24,
  characters: 48_000,
  regions: 1100,
});
export const pdfReaderChannels = Object.freeze({
  input: 'pdf-reader:input',
  result: 'pdf-reader:result',
  printed: 'pdf-reader:printed',
});

export type PdfReadResult =
  | { ok: true; pages: readonly PdfPageLayout[] }
  | { ok: false; code: 'invalid' | 'limit' | 'cancelled' | 'unavailable' };

export type PdfExportFormat = 'translated' | 'bilingual';
export interface PdfLineTranslation {
  id: string;
  target: string;
}
export type PdfWorkerInput =
  | { kind: 'read'; bytes: ArrayBuffer }
  | { kind: 'raster'; bytes: ArrayBuffer; page: number; region: number }
  | {
      kind: 'export';
      bytes: ArrayBuffer;
      rows: readonly PdfLineTranslation[];
      recognized: ReadonlyMap<string, readonly VisualOcrBox[]>;
      format: PdfExportFormat;
    };

export type PdfRasterResult =
  { ok: true; png: ArrayBuffer } | Extract<PdfReadResult, { ok: false }>;
export type PdfRecognitionReply =
  | { ok: true; boxes: readonly VisualOcrBox[]; preview: ArrayBuffer }
  | Extract<RegionOcrReply, { ok: false }>;
export type PdfExportResult =
  { ok: true; pdf: ArrayBuffer } | Extract<PdfReadResult, { ok: false }>;
export type PdfSaveReply =
  TranslationWorkspaceSaveReply | 'saved-cleanup-failed' | 'cleanup-failed';
export interface PdfPrintReady {
  print: true;
  width: number;
  height: number;
  pages: number;
}

const axisTolerance = 0.75;
const close = (first: number, second: number) => Math.abs(first - second) <= axisTolerance;
const finite = (value: number) => Number.isFinite(value) && Math.abs(value) <= 1_000_000;
const boxNumbers = ({ left, top, right, bottom }: PdfRect) => [left, top, right, bottom];
const inBox = (candidate: PdfRect, parent: PdfRect) =>
  candidate.left >= parent.left - axisTolerance &&
  candidate.top >= parent.top - axisTolerance &&
  candidate.right <= parent.right + axisTolerance &&
  candidate.bottom <= parent.bottom + axisTolerance;

function multiply([a, b, c, d, e, f]: PdfMatrix, [g, h, i, j, k, l]: PdfMatrix): PdfMatrix {
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ];
}

function transform([a, b, c, d, e, f]: PdfMatrix, [x, y]: Point): Point {
  return [a * x + c * y + e, b * x + d * y + f];
}

function boxFor(points: readonly Point[]): PdfRect {
  const x = points.map(([value]) => value);
  const y = points.map(([, value]) => value);
  return {
    left: Math.min(...x),
    right: Math.max(...x),
    top: Math.min(...y),
    bottom: Math.max(...y),
  };
}

function ruledTables(rules: readonly PdfRect[], lines: readonly PdfLayoutLine[]) {
  const tables: Extract<PdfRegion, { kind: 'table' }>[] = [];
  const horizontal = rules.filter(
    (rule) => close(rule.top, rule.bottom) && rule.right - rule.left >= 12,
  );
  const remaining = new Set(horizontal);
  for (const edge of horizontal) {
    if (!remaining.has(edge)) continue;
    const rows = horizontal.filter(
      (line) => close(line.left, edge.left) && close(line.right, edge.right),
    );
    rows.forEach((row) => remaining.delete(row));
    if (rows.length < 3 || rows.length > 33) continue;
    const y = rows.map((line) => line.top).sort((a, b) => a - b);
    const top = y[0],
      bottom = y[y.length - 1];
    const x = rules
      .filter(
        (rule) =>
          close(rule.left, rule.right) && close(rule.top, top) && close(rule.bottom, bottom),
      )
      .map((rule) => rule.left)
      .sort((a, b) => a - b);
    if (
      x.length < 3 ||
      x.length > 17 ||
      !close(x[0], edge.left) ||
      !close(x[x.length - 1], edge.right)
    )
      continue;
    if (
      [x, y].some((axis) => axis.some((value, index) => index > 0 && value - axis[index - 1] < 4))
    )
      continue;
    const box = { left: x[0], top, right: x[x.length - 1], bottom };
    const contained = lines.filter((line) => inBox(line.box, box));
    const cells = y
      .slice(0, -1)
      .map((rowTop, row) =>
        x
          .slice(0, -1)
          .map((left, column) =>
            contained.filter((line) =>
              inBox(line.box, { left, top: rowTop, right: x[column + 1], bottom: y[row + 1] }),
            ),
          ),
      );
    const placed = cells.flat(2);
    if (
      placed.length < 2 ||
      placed.length !== contained.length ||
      new Set(placed).size !== contained.length
    )
      continue;
    tables.push({ kind: 'table', cells, columnEdges: x, rowEdges: y, box });
  }
  return tables;
}

function readingOrder(regions: readonly PdfRegion[], width: number) {
  const topThenLeft = (a: PdfRegion, b: PdfRegion) =>
    a.box.top - b.box.top || a.box.left - b.box.left;
  const ordered = [...regions].sort(topThenLeft);
  const center = width / 2;
  const left = (block: PdfRegion) => block.kind === 'line' && block.box.right <= center - 4;
  const right = (block: PdfRegion) => block.kind === 'line' && block.box.left >= center + 4;
  const uncertain = ordered.some((first, index) => {
    if (first.kind !== 'line') return false;
    const a = first.box;
    for (let next = index + 1; next < ordered.length && ordered[next].box.top < a.bottom; next++) {
      const second = ordered[next];
      if (second.kind !== 'line') continue;
      const b = second.box;
      const gap = Math.max(a.left - b.right, b.left - a.right);
      if (Math.abs(gap) <= 3 && !close(a.bottom, b.bottom)) return true;
      const opposite = (left(first) && right(second)) || (left(second) && right(first));
      if (gap >= 12 && !opposite) return true;
    }
    return false;
  });
  const flow: PdfRegion[] = [];
  let section: PdfRegion[] = [];
  const flush = () => {
    const first = section.filter(left);
    const second = section.filter(right);
    const overlap =
      first.length >= 2 &&
      second.length >= 2 &&
      Math.min(first.at(-1)!.box.bottom, second.at(-1)!.box.bottom) >
        Math.max(first[0].box.top, second[0].box.top);
    if (overlap) {
      flow.push(...first, ...second);
    } else flow.push(...section);
    section = [];
  };
  for (const block of ordered) {
    if (left(block) || right(block)) section.push(block);
    else {
      flush();
      flow.push(block);
    }
  }
  flush();
  return { flow, uncertain };
}

/** Project graphics onto the same page coordinates as native lines. Unknown image geometry stays visible as a coverage gap. */
export function analyzePdfPage({
  width,
  height,
  viewport,
  lines,
  graphics,
}: {
  width: number;
  height: number;
  viewport: PdfMatrix;
  lines: readonly PdfLayoutLine[];
  graphics: readonly PdfGraphic[];
}): { regions: readonly PdfRegion[]; incomplete: boolean; uncertain: boolean } | null {
  if (
    !finite(width) ||
    !finite(height) ||
    width <= 0 ||
    height <= 0 ||
    !viewport.every(finite) ||
    lines.length > 2_000 ||
    graphics.length > 20_000
  )
    return null;
  const page = { left: 0, top: 0, right: width, bottom: height };
  if (
    new Set(lines.map(({ id }) => id)).size !== lines.length ||
    lines.some(
      ({ text, box }) =>
        !text.trim() ||
        text.length > 4096 ||
        !boxNumbers(box).every(finite) ||
        !inBox(box, page) ||
        box.right <= box.left ||
        box.bottom <= box.top,
    )
  )
    return null;
  let current = viewport;
  let incomplete = false;
  const stack: PdfMatrix[] = [];
  const rules: PdfRect[] = [];
  const raster: PdfRegion[] = [];
  for (const op of graphics) {
    switch (op.kind) {
      case 'push':
        if (stack.length >= 64) return null;
        stack.push(current);
        break;
      case 'pop': {
        const prior = stack.pop();
        if (!prior) return null;
        current = prior;
        break;
      }
      case 'transform':
        current = multiply(current, op.matrix);
        if (!current.every(finite)) return null;
        break;
      case 'rule': {
        const box = boxFor([transform(current, op.from), transform(current, op.to)]);
        if (!boxNumbers(box).every(finite)) return null;
        if (inBox(box, page) && rules.length < 192) rules.push(box);
        break;
      }
      case 'image': {
        const box = boxFor(
          (
            [
              [0, 0],
              [0, 1],
              [1, 0],
              [1, 1],
            ] as const
          ).map((point) => transform(current, point)),
        );
        if (!boxNumbers(box).every(finite)) return null;
        const clipped = {
          left: Math.max(0, box.left),
          top: Math.max(0, box.top),
          right: Math.min(width, box.right),
          bottom: Math.min(height, box.bottom),
        };
        if (clipped.left >= clipped.right || clipped.top >= clipped.bottom) break;
        if (raster.length >= 128) return null;
        raster.push({ kind: 'ocr', box: clipped });
        break;
      }
      case 'unmapped':
        incomplete = true;
        break;
    }
  }
  if (stack.length) return null;
  const tables = ruledTables(rules, lines);
  const used = new Set(tables.flatMap(({ cells }) => cells.flat(2)));
  const regions: PdfRegion[] = [
    ...lines
      .filter((line) => !used.has(line))
      .map((line) => ({ kind: 'line' as const, line, box: line.box })),
    ...tables,
    ...raster,
  ];
  const order = readingOrder(regions, width);
  const uncertain =
    incomplete ||
    order.uncertain ||
    raster.some(({ box }) =>
      lines.some(
        (line) =>
          line.box.left < box.right &&
          line.box.right > box.left &&
          line.box.top < box.bottom &&
          line.box.bottom > box.top,
      ),
    );
  return { regions: order.flow, incomplete: uncertain || raster.length > 0, uncertain };
}

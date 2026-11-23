import type {
  PdfLayoutLine,
  PdfLineTranslation,
  PdfPageLayout,
  PdfRect,
} from './translation-pdf-layout';
import { pdfNumeralSignature, protectedPdfLine } from './translation-pdf-text';

export interface PdfPrintPage {
  readonly width: number;
  readonly height: number;
  readonly blocks: readonly { text: string; box: PdfRect; font: number }[];
  readonly rules: readonly PdfRect[];
}

export function preparePdfPrint(
  pages: readonly PdfPageLayout[],
  translated: readonly PdfLineTranslation[],
): readonly PdfPrintPage[] | null {
  if (!pages.length || !translated.length) return null;
  const { width, height } = pages[0];
  if (width < 72 || width > 1440 || height < 72 || height > 1440) return null;
  const map = new Map(translated.map(({ id, target }) => [id, target]));
  if (map.size !== translated.length) return null;
  const used = new Set<string>();
  const output: PdfPrintPage[] = [];
  for (const page of pages) {
    if (
      page.incomplete ||
      Math.abs(page.width - width) > 0.01 ||
      Math.abs(page.height - height) > 0.01
    )
      return null;
    const blocks: { text: string; box: PdfRect; font: number }[] = [];
    const rules: PdfRect[] = [];
    const line = ({ id, text, box }: PdfLayoutLine, right: number, bottom: number) => {
      const preserve = protectedPdfLine(text);
      const target = preserve ? text : map.get(id);
      if (
        !target?.trim() ||
        pdfNumeralSignature(text) !== pdfNumeralSignature(target) ||
        used.has(id) ||
        right - box.left < 8 ||
        bottom - box.top < 7
      )
        return false;
      if (!preserve) used.add(id);
      blocks.push({
        text: target.replace(/\s+/gu, ' ').trim(),
        box: { ...box, right, bottom },
        font: Math.max(7, Math.min(28, (box.bottom - box.top) * 0.78)),
      });
      return true;
    };
    for (const region of page.regions) {
      if (region.kind === 'ocr') return null;
      if (region.kind === 'line') {
        const { box } = region;
        let right = width - 12;
        for (const neighbor of page.regions) {
          const b = neighbor.box;
          if (b.left > box.right && b.top < box.bottom && b.bottom > box.top)
            right = Math.min(right, b.left - 4);
        }
        if (!line(region.line, right, Math.min(height, box.bottom))) return null;
      } else {
        for (const x of region.columnEdges)
          rules.push({ left: x, right: x, top: region.box.top, bottom: region.box.bottom });
        for (const y of region.rowEdges)
          rules.push({ left: region.box.left, right: region.box.right, top: y, bottom: y });
        for (const [row, cells] of region.cells.entries()) {
          for (const [column, lines] of cells.entries()) {
            for (const item of lines) {
              if (
                !line(
                  item,
                  region.columnEdges[column + 1] - 2,
                  Math.min(item.box.bottom, region.rowEdges[row + 1] - 2),
                )
              )
                return null;
            }
          }
        }
      }
    }
    output.push({ width, height, blocks, rules });
  }
  return used.size === map.size ? output : null;
}

import type { PdfPageLayout } from './translation-pdf-layout';
import {
  translationWorkspaceLimits,
  type TranslationWorkspaceResult,
} from './types/translation-workspace';

export const protectedPdfLine = (text: string) => /[=≠≤≥∫∑√±∞]/u.test(text) || !/\p{L}/u.test(text);
export const pdfNumeralSignature = (text: string) =>
  (text.match(/[+\-−]?\p{Nd}+(?:[.,٫٬]\p{Nd}+)*/gu) ?? []).sort().join('\n');

export function preparePdfText(
  page: PdfPageLayout,
): { lines: { id: string; text: string }[]; text: string } | null {
  if (page.incomplete) return null;
  const lines = page.regions
    .flatMap((region) =>
      region.kind === 'table' ? region.cells.flat(2) : region.kind === 'line' ? [region.line] : [],
    )
    .filter(({ text }) => !protectedPdfLine(text))
    .map(({ id, text }) => ({ id, text: text.replace(/\s+/gu, ' ').trim() }));
  const text = lines.map((line) => line.text).join('\n\n');
  return lines.length > 0 &&
    lines.length <= translationWorkspaceLimits.articleParagraphs &&
    text.length <= translationWorkspaceLimits.articleCharacters
    ? { lines, text }
    : null;
}

export function acceptPdfText(
  lines: readonly { id: string; text: string }[],
  result: TranslationWorkspaceResult,
): readonly [string, string][] | null {
  if (result.kind !== 'article' || result.paragraphs.length !== lines.length) return null;
  const translated: [string, string][] = [];
  for (const [index, { source, target }] of result.paragraphs.entries()) {
    if (
      source !== lines[index].text ||
      !target.trim() ||
      pdfNumeralSignature(source) !== pdfNumeralSignature(target)
    )
      return null;
    translated.push([lines[index].id, target]);
  }
  return translated;
}

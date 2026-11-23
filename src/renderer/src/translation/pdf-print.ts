import { PDFArray, PDFDict, PDFDocument, PDFInvalidObject, PDFName, PDFStream } from 'pdf-lib';
import type {
  PdfExportFormat,
  PdfExportResult,
  PdfPageLayout,
  PdfPrintReady,
  PdfLineTranslation,
  PdfRect,
} from '../../../shared/translation-pdf-layout';
import { preparePdfPrint } from '../../../shared/translation-pdf-export';

const point = (value: number) => `${value}pt`;
const compact = (value: string) => value.replace(/\s+/gu, '');

const excludedKeys = new Set([
  'A',
  'AA',
  'AF',
  'EF',
  'RF',
  'OpenAction',
  'URI',
  'JS',
  'JavaScript',
  'EmbeddedFiles',
  'AcroForm',
  'XFA',
  'Collection',
  'RichMediaContent',
  'RichMediaSettings',
  'Ref',
  'OPI',
  'AlternatePresentations',
]);
const excludedNames = new Set([
  'Action',
  'Filespec',
  'EmbeddedFile',
  'JavaScript',
  'Launch',
  'URI',
  'SubmitForm',
  'ImportData',
  'GoToR',
  'GoToE',
  'RichMedia',
  'FileAttachment',
  'Rendition',
  'Sound',
  'Movie',
  '3D',
]);
const preservedPageKeys = new Set([
  'Type',
  'Parent',
  'Contents',
  'Resources',
  'MediaBox',
  'CropBox',
  'Rotate',
  'UserUnit',
  'Group',
]);

export function preparePassivePdfSource(source: PDFDocument): boolean {
  const budget = 150_000;
  const indirect = source.context.enumerateIndirectObjects();
  if (indirect.length > budget) return false;
  const remaining = indirect.map(([, object]) => object);
  let visited = 0;
  while (remaining.length) {
    const object = remaining.pop();
    if (++visited + remaining.length > budget || object instanceof PDFInvalidObject) return false;
    if (object instanceof PDFName && excludedNames.has(object.decodeText())) return false;
    if (object instanceof PDFStream) {
      if (['F', 'FFilter', 'FDecodeParms'].some((key) => object.dict.has(PDFName.of(key))))
        return false;
      remaining.push(object.dict);
    }
    if (object instanceof PDFDict) {
      for (const [key, value] of object.entries()) {
        if (excludedKeys.has(key.decodeText())) return false;
        remaining.push(value);
      }
    }
    if (object instanceof PDFArray) {
      for (const value of object.asArray()) remaining.push(value);
    }
  }
  for (const { node } of source.getPages()) {
    for (const key of node.keys()) if (!preservedPageKeys.has(key.decodeText())) node.delete(key);
  }
  return true;
}

function place(parent: HTMLElement, box: PdfRect) {
  const element = document.createElement('div');
  Object.assign(element.style, {
    position: 'absolute',
    left: point(box.left),
    top: point(box.top),
    width: point(Math.max(0, box.right - box.left)),
    height: point(Math.max(0, box.bottom - box.top)),
  });
  parent.append(element);
  return element;
}

export async function printPdfPages(
  pages: readonly PdfPageLayout[],
  rows: readonly PdfLineTranslation[],
  original: ArrayBuffer,
  format: PdfExportFormat,
  print: (ready: PdfPrintReady) => Promise<ArrayBuffer>,
  reopen: (file: ArrayBuffer, pages: number) => Promise<readonly string[] | null>,
): Promise<PdfExportResult> {
  const planned = preparePdfPrint(pages, rows);
  if (!planned) return { ok: false, code: 'invalid' };
  const source = await PDFDocument.load(original, { updateMetadata: false });
  if (!preparePassivePdfSource(source)) return { ok: false, code: 'invalid' };
  Object.assign(document.body.style, {
    margin: '0',
    padding: '0',
    background: '#fff',
    color: '#111',
  });
  document.body.replaceChildren();
  const checks: { element: HTMLElement; font: number }[] = [];
  for (const [i, page] of planned.entries()) {
    const panel = document.createElement('section');
    Object.assign(panel.style, {
      position: 'relative',
      width: point(page.width),
      height: point(page.height - 0.1),
      breakAfter: i < planned.length - 1 ? 'page' : 'auto',
    });
    document.body.append(panel);
    for (const rule of page.rules) {
      const item = place(panel, rule);
      if (rule.left === rule.right) item.style.borderLeft = '0.5pt solid #111';
      else item.style.borderTop = '0.5pt solid #111';
    }
    for (const block of page.blocks) {
      const item = place(panel, block.box);
      item.textContent = block.text;
      Object.assign(item.style, {
        fontFamily: 'Segoe UI, Microsoft YaHei, Yu Gothic, sans-serif',
        lineHeight: '1',
        whiteSpace: 'nowrap',
      });
      checks.push({ element: item, font: block.font });
    }
  }
  await document.fonts.ready;
  for (const { element, font } of checks) {
    let size = font;
    const fits = () =>
      element.scrollWidth <= element.clientWidth + 1 &&
      element.scrollHeight <= element.clientHeight + 1;
    element.style.fontSize = point(size);
    while (!fits() && size > 7) {
      size = Math.max(7, size - 0.5);
      element.style.fontSize = point(size);
    }
    if (!fits()) return { ok: false, code: 'limit' };
  }
  const bytes = await print({
    print: true,
    width: planned[0].width,
    height: planned[0].height,
    pages: planned.length,
  });
  const translation = await reopen(bytes, planned.length);
  const expected = planned.map((page) => compact(page.blocks.map(({ text }) => text).join('')));
  if (
    translation?.length !== planned.length ||
    translation.some((value, i) => compact(value) !== expected[i])
  )
    return { ok: false, code: 'unavailable' };
  if (format === 'translated') return { ok: true, pdf: bytes };
  const originalText = await reopen(original.slice(0), planned.length);
  if (!originalText || originalText.length !== planned.length)
    return { ok: false, code: 'invalid' };
  const target = await PDFDocument.load(bytes, { updateMetadata: false });
  const output = await PDFDocument.create({ updateMetadata: false });
  if (source.getPageCount() !== planned.length || target.getPageCount() !== planned.length)
    return { ok: false, code: 'unavailable' };
  for (let i = 0; i < planned.length; i++) {
    for (const document of [source, target]) {
      const [page] = await output.copyPages(document, [i]);
      output.addPage(page);
    }
  }
  const rendered = Uint8Array.from(
    await output.save({
      useObjectStreams: true,
      addDefaultPage: false,
      updateFieldAppearances: false,
    }),
  ).buffer;
  const pair = await reopen(rendered, planned.length * 2);
  if (
    pair?.length !== planned.length * 2 ||
    pair.some(
      (value, index) =>
        compact(value) !== (index % 2 ? expected[index >> 1] : compact(originalText[index >> 1])),
    )
  )
    return { ok: false, code: 'unavailable' };
  return { ok: true, pdf: rendered };
}

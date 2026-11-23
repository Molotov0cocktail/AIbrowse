import { getDocument, OPS, type PDFPageProxy } from 'pdfjs-dist';
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';
import { printPdfPages } from './pdf-print';
import {
  analyzePdfPage,
  resolvePdfPage,
  pdfWorkspaceLimits as limits,
  type PdfGraphic,
  type PdfLayoutLine,
  type PdfMatrix,
  type PdfPageLayout,
  type PdfRasterResult,
  type PdfReadResult,
  type PdfWorkerInput,
  type PdfPrintReady,
  type PdfExportResult,
} from '../../../shared/translation-pdf-layout';

// PDF.js uses its in-process worker protocol inside this dedicated sandboxed renderer.
const scope = globalThis as typeof globalThis & {
  pdfjsWorker: { WorkerMessageHandler: unknown };
  aibrowsePdfReader: {
    receive(accept: (input: PdfWorkerInput) => void): void;
    printed(accept: (bytes: ArrayBuffer) => void): void;
    respond(result: PdfReadResult | PdfRasterResult | PdfExportResult | PdfPrintReady): void;
  };
};
scope.pdfjsWorker = { WorkerMessageHandler };

const images = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
]);
const unmapped = new Set<number>(
  Object.entries(OPS)
    .filter(([name, id]) => !images.has(id) && /(?:Image|Shading|FormXObject|Group)/.test(name))
    .map(([, id]) => id),
);

function matrix(raw: unknown): PdfMatrix | null {
  if (
    !Array.isArray(raw) ||
    raw.length !== 6 ||
    !raw.every((value) => typeof value === 'number' && Number.isFinite(value))
  )
    return null;
  return raw as unknown as PdfMatrix;
}

async function readPage(page: PDFPageProxy, pageNumber: number): Promise<PdfPageLayout | null> {
  const viewport = page.getViewport({ scale: 1 });
  const transform = matrix(viewport.transform);
  if (!transform || viewport.width > 10_000 || viewport.height > 10_000) return null;
  const { items } = await page.getTextContent();
  if (items.length > 4_000) return null;
  const lines: PdfLayoutLine[] = [];
  let uncertain = (await page.getAnnotations({ intent: 'display' })).length > 0;
  const unit = page.userUnit;
  if (!Number.isFinite(unit) || unit <= 0 || unit > 100) return null;
  for (const [index, item] of items.entries()) {
    if (!('str' in item) || !item.str.trim()) continue;
    if (/[\uFFFD\p{Co}]/u.test(item.str)) uncertain = true;
    const raw = matrix(item.transform);
    if (!raw || item.dir !== 'ltr' || viewport.rotation !== 0 || raw[1] !== 0 || raw[2] !== 0) {
      uncertain = true;
      continue;
    }
    const [left, baseline] = viewport.convertToViewportPoint(raw[4], raw[5]);
    lines.push({
      id: `${pageNumber}-${index}`,
      text: item.str,
      box: {
        left,
        right: left + item.width * unit,
        top: baseline - item.height * unit,
        bottom: baseline + item.height * unit * 0.15,
      },
    });
  }
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: 0 });
  if (fnArray.length > 20_000 || argsArray.length !== fnArray.length) return null;
  const graphics: PdfGraphic[] = [];
  for (const [index, op] of fnArray.entries()) {
    const args: unknown = argsArray[index];
    if (op === OPS.save) graphics.push({ kind: 'push' });
    else if (op === OPS.restore) graphics.push({ kind: 'pop' });
    else if (op === OPS.transform) {
      const value = matrix(args);
      if (!value) return null;
      graphics.push({ kind: 'transform', matrix: value });
    } else if (images.has(op)) graphics.push({ kind: 'image' });
    else if (unmapped.has(op)) graphics.push({ kind: 'unmapped' });
    else if (op === OPS.constructPath) {
      const raw: unknown =
        Array.isArray(args) && args[0] === OPS.stroke && Array.isArray(args[1]) ? args[1][0] : null;
      if (
        raw instanceof Float32Array &&
        raw.length === 6 &&
        raw[0] === 0 &&
        raw[3] === 1 &&
        (raw[1] === raw[4] || raw[2] === raw[5])
      ) {
        graphics.push({ kind: 'rule', from: [raw[1], raw[2]], to: [raw[4], raw[5]] });
      } else uncertain = true;
    }
  }
  const result = analyzePdfPage({
    width: viewport.width,
    height: viewport.height,
    viewport: transform,
    lines,
    graphics,
  });
  return result
    ? {
        width: viewport.width,
        height: viewport.height,
        regions: result.regions,
        incomplete: result.incomplete || uncertain,
        uncertain: result.uncertain || uncertain,
      }
    : null;
}

async function raster(
  page: PDFPageProxy,
  pageNumber: number,
  region: number,
): Promise<PdfRasterResult> {
  const layout = await readPage(page, pageNumber);
  const candidate = layout?.regions[region];
  if (candidate?.kind !== 'ocr') return { ok: false, code: 'invalid' };
  const box = candidate.box;
  const width = box.right - box.left,
    height = box.bottom - box.top;
  const scale = Math.min(2.5, 4000 / width, 4000 / height, 3000 / Math.sqrt(width * height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  if (canvas.width < 8 || canvas.height < 8 || canvas.width * canvas.height > 12_000_000)
    return { ok: false, code: 'limit' };
  await page.render({
    canvas,
    viewport: page.getViewport({ scale }),
    transform: [1, 0, 0, 1, -box.left * scale, -box.top * scale],
    annotationMode: 0,
    // Print intent does not wait for frames in an unmounted, hidden WebContentsView.
    intent: 'print',
  }).promise;
  // Encoding is synchronous so a hidden renderer does not wait for a canvas idle callback.
  const prefix = 'data:image/png;base64,';
  const encoded = canvas.toDataURL('image/png');
  const maxBytes = 12 * 1024 ** 2;
  if (!encoded.startsWith(prefix) || encoded.length > prefix.length + Math.ceil(maxBytes / 3) * 4)
    return { ok: false, code: 'limit' };
  const binary = atob(encoded.slice(prefix.length));
  if (binary.length > maxBytes) return { ok: false, code: 'limit' };
  const png = new Uint8Array(binary.length);
  for (let i = 0; i < png.length; i++) png[i] = binary.charCodeAt(i);
  return { ok: true, png: png.buffer };
}

const loadPdf = (bytes: ArrayBuffer) =>
  getDocument({
    data: new Uint8Array(bytes),
    enableXfa: false,
    useWasm: false,
    useWorkerFetch: false,
    disableAutoFetch: true,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
    maxImageSize: 12_000_000,
    canvasMaxAreaInBytes: 48_000_000,
  });

async function reopen(file: ArrayBuffer, pageCount: number): Promise<readonly string[] | null> {
  if (!(file instanceof ArrayBuffer) || file.byteLength < 8 || file.byteLength > limits.bytes)
    return null;
  const task = loadPdf(file.slice(0));
  try {
    const pdf = await task.promise;
    if (pdf.numPages !== pageCount) return null;
    const result: string[] = [];
    for (let number = 1; number <= pageCount; number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      result.push(items.flatMap((item) => ('str' in item ? [item.str] : [])).join(''));
      page.cleanup();
    }
    return result;
  } finally {
    await task.destroy();
  }
}

async function read(
  input: PdfWorkerInput,
): Promise<PdfReadResult | PdfRasterResult | PdfExportResult> {
  const bytes = input.bytes;
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength === 0 || bytes.byteLength > limits.bytes)
    return { ok: false, code: 'limit' };
  const original = input.kind === 'export' ? bytes.slice(0) : null;
  const task = loadPdf(bytes);
  try {
    const pdf = await task.promise;
    if (pdf.numPages === 0 || pdf.numPages > limits.pages) return { ok: false, code: 'limit' };
    if (input.kind === 'export' && ((await pdf.hasJSActions()) || (await pdf.getOpenAction())))
      return { ok: false, code: 'invalid' };
    if (input.kind === 'raster') {
      if (
        !Number.isInteger(input.page) ||
        input.page < 1 ||
        input.page > pdf.numPages ||
        !Number.isInteger(input.region) ||
        input.region < 0 ||
        input.region >= limits.regions
      )
        return { ok: false, code: 'invalid' };
      const page = await pdf.getPage(input.page);
      try {
        return await raster(page, input.page, input.region);
      } finally {
        page.cleanup();
      }
    }
    const pages: PdfPageLayout[] = [];
    let regions = 0;
    let characters = 0;
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index);
      const layout = await readPage(page, index);
      page.cleanup();
      if (!layout) return { ok: false, code: 'limit' };
      regions += layout.regions.length;
      for (const region of layout.regions) {
        if (region.kind === 'line') characters += region.line.text.length;
        if (region.kind === 'table')
          for (const cell of region.cells.flat(2)) characters += cell.text.length;
      }
      if (regions > limits.regions || characters > limits.characters)
        return { ok: false, code: 'limit' };
      pages.push(layout);
    }
    if (input.kind === 'export' && original) {
      const resolved = pages.map((page, index) =>
        resolvePdfPage(page, index + 1, input.recognized),
      );
      return await printPdfPages(
        resolved,
        input.rows,
        original,
        input.format,
        (ready) => {
          const wait = new Promise<ArrayBuffer>((resolve) =>
            scope.aibrowsePdfReader.printed(resolve),
          );
          scope.aibrowsePdfReader.respond(ready);
          return wait;
        },
        reopen,
      );
    }
    return { ok: true, pages };
  } catch {
    return { ok: false, code: 'invalid' };
  } finally {
    await task.destroy();
  }
}

scope.aibrowsePdfReader.receive((input) => {
  void read(input).then(scope.aibrowsePdfReader.respond, () =>
    scope.aibrowsePdfReader.respond({ ok: false, code: 'invalid' }),
  );
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { analyzePdfPage } from '../../src/shared/translation-pdf-layout.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const evidence = path.join(root, 'log/translation-integration-20261107');
const fixture = fs.realpathSync(path.resolve(process.argv[2] ?? ''));
assert(
  path.dirname(fixture) === evidence && /^pdf-fixtures-[a-f0-9]+$/.test(path.basename(fixture)),
);
const library = new URL(
  '../../.local-dev/pdfjs-qualified-6.5.438/node_modules/pdfjs-dist/',
  import.meta.url,
);
assert.equal(
  JSON.parse(fs.readFileSync(new URL('package.json', library), 'utf8')).version,
  '6.5.438',
);
let fetchAttempts = 0;
globalThis.fetch = async () => {
  fetchAttempts++;
  throw Error('PDF几何验证禁止联网');
};
const { getDocument, OPS } = await import(new URL('legacy/build/pdf.mjs', library).href);
const image = new Set([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
]);
const unmapped = new Set(
  Object.entries(OPS)
    .filter(([name, id]) => !image.has(id) && /(?:Image|Shading|FormXObject|Group)/.test(name))
    .map(([, id]) => id),
);

function graphics({ fnArray, argsArray }) {
  const projected = [];
  for (const [index, op] of fnArray.entries()) {
    const args = argsArray[index];
    if (op === OPS.save) projected.push({ kind: 'push' });
    else if (op === OPS.restore) projected.push({ kind: 'pop' });
    else if (op === OPS.transform) projected.push({ kind: 'transform', matrix: args });
    else if (image.has(op)) projected.push({ kind: 'image' });
    else if (unmapped.has(op)) projected.push({ kind: 'unmapped' });
    else if (op === OPS.constructPath && args?.[0] === OPS.stroke) {
      const coordinates = args[1]?.[0];
      if (coordinates?.length === 6 && coordinates[0] === 0 && coordinates[3] === 1)
        projected.push({
          kind: 'rule',
          from: [coordinates[1], coordinates[2]],
          to: [coordinates[4], coordinates[5]],
        });
    }
  }
  return projected;
}

const result = [];
for (const file of ['native', 'scanned', 'mixed']) {
  const bytes = fs.readFileSync(path.join(fixture, file + '.pdf'));
  assert(bytes.byteLength <= 400_000);
  const task = getDocument({
    data: Uint8Array.from(bytes),
    stopAtErrors: true,
    isEvalSupported: false,
    enableXfa: false,
    useWasm: false,
    useWorkerFetch: false,
    disableAutoFetch: true,
    useSystemFonts: false,
    standardFontDataUrl: fileURLToPath(new URL('standard_fonts/', library)).replaceAll('\\', '/'),
  });
  try {
    const pdf = await task.promise;
    assert(pdf.numPages <= 3);
    const pages = [];
    for (let position = 1; position <= pdf.numPages; position++) {
      const page = await pdf.getPage(position);
      const viewport = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      const lines = [];
      for (const [index, item] of items.entries()) {
        if (!item.str?.trim()) continue;
        assert(
          item.dir === 'ltr' &&
            viewport.rotation === 0 &&
            item.transform[1] === 0 &&
            item.transform[2] === 0,
        );
        const [left, baseline] = viewport.convertToViewportPoint(
          item.transform[4],
          item.transform[5],
        );
        lines.push({
          id: `${position}-${index}`,
          text: item.str,
          box: {
            left,
            right: left + item.width,
            top: baseline - item.height,
            bottom: baseline + item.height * 0.15,
          },
        });
      }
      const layout = analyzePdfPage({
        width: viewport.width,
        height: viewport.height,
        viewport: viewport.transform,
        lines,
        graphics: graphics(await page.getOperatorList()),
      });
      pages.push({ position, layout });
      page.cleanup();
    }
    result.push({ file, pages });
  } finally {
    await task.destroy();
  }
}
const [native, scanned, mixed] = result;
const first = native.pages[0].layout;
const scan = scanned.pages[0].layout;
const hybrid = mixed.pages[2].layout;
const orderedText = first?.regions.flatMap((region) =>
  region.kind === 'line' ? [region.line.text] : [],
);
const table = first?.regions
  .find(({ kind }) => kind === 'table')
  ?.cells.map((row) => row.map((cell) => cell.map(({ text }) => text).join(' ')));
const checks = {
  localOnly: fetchAttempts === 0,
  textColumns:
    orderedText?.findIndex((value) => value.startsWith('Left column ends')) === 3 &&
    orderedText?.findIndex((value) => value.startsWith('Right column follows')) === 4,
  ruledCells:
    JSON.stringify(table) ===
    JSON.stringify([
      ['Item', 'Count', 'Note'],
      ['Quartz', '2', 'Keep'],
      ['Mica', '3', 'Do not discard'],
    ]),
  equationSource: orderedText?.at(-1) === 'E = mc²',
  scanCoordinates:
    isDeepStrictEqual(scan?.regions, [
      { kind: 'ocr', box: { left: 52, right: 552, top: 80, bottom: 260 } },
    ]) && scan.incomplete,
  hybridCoverage:
    hybrid?.regions.map(({ kind }) => kind).join(',') === 'line,ocr' &&
    hybrid.incomplete &&
    hybrid.regions[1].box.top === 90 &&
    hybrid.regions[1].box.bottom === 270,
  allPages:
    native.pages.length === 1 &&
    scanned.pages.length === 1 &&
    mixed.pages.length === 3 &&
    result.every(({ pages }) => pages.every(({ layout }) => layout)),
};
const passed = Object.values(checks).every(Boolean);
const output = path.join(fixture, 'pdfjs-geometry-' + randomUUID() + '.json');
fs.writeFileSync(output, JSON.stringify({ passed, checks, result }, null, 2), { flag: 'wx' });
process.stdout.write(JSON.stringify({ passed, checks, output }) + '\n');
process.exitCode = passed ? 0 : 1;

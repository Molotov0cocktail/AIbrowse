import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const repository = path.resolve(import.meta.dirname, '../..');
const evidence = path.join(repository, 'log/translation-integration-20261107');
const root = fs.realpathSync(path.resolve(process.argv[2] ?? ''));
assert(path.dirname(root) === evidence && /^pdf-fixtures-[a-f0-9]+$/.test(path.basename(root)));
const library = path.join(repository, '.local-dev/pdfjs-qualified-6.5.438/node_modules/pdfjs-dist');
const pkg = JSON.parse(fs.readFileSync(path.join(library, 'package.json'), 'utf8'));
assert.equal(pkg.version, '6.5.438');
let fetchAttempts = 0;
globalThis.fetch = async () => {
  fetchAttempts++;
  throw Error('拒绝离线PDF夹具联网');
};
const { getDocument, OPS } = await import(
  pathToFileURL(path.join(library, 'legacy/build/pdf.mjs')).href
);
const types = [
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat,
];
const report = [];
for (const fixture of ['native', 'scanned', 'mixed']) {
  const input = fs.readFileSync(path.join(root, fixture + '.pdf'));
  assert(input.byteLength <= 400_000);
  const task = getDocument({
    data: Uint8Array.from(input),
    stopAtErrors: true,
    isEvalSupported: false,
    enableXfa: false,
    useWasm: false,
    useWorkerFetch: false,
    disableAutoFetch: true,
    useSystemFonts: false,
    standardFontDataUrl: path.join(library, 'standard_fonts').replaceAll('\\', '/') + '/',
  });
  const pages = [];
  try {
    const document = await task.promise;
    assert(document.numPages <= 3);
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const operators = await page.getOperatorList();
      const blocks = content.items
        .filter((word) => 'str' in word && word.str.trim())
        .map((word) => ({
          text: word.str,
          direction: word.dir,
          x: word.transform[4],
          y: viewport.height - word.transform[5],
          width: word.width,
          height: word.height,
        }));
      const imageOps = operators.fnArray.filter((operator) => types.includes(operator)).length;
      assert(
        blocks.every(
          ({ x, y, width, height }) =>
            [x, y, width, height].every(Number.isFinite) &&
            x >= 0 &&
            y >= 0 &&
            x + width <= viewport.width &&
            y <= viewport.height,
        ),
      );
      pages.push({ number, width: viewport.width, height: viewport.height, imageOps, blocks });
      page.cleanup();
    }
    report.push({ fixture, pages });
  } finally {
    await task.destroy();
  }
}
const structure = report.map(({ pages }) =>
  pages.map(({ blocks, imageOps }) => [blocks.length > 0, imageOps > 0]),
);
const nativeBlocks = report[0].pages[0].blocks;
const has = (match) => nativeBlocks.some(({ text }) => text.includes(match));
const distinctColumns =
  nativeBlocks.some(({ text, x }) => text.startsWith('Left column') && x < 200) &&
  nativeBlocks.some(({ text, x }) => text.startsWith('Right column') && x > 300);
const expected = [
  [[true, false]],
  [[false, true]],
  [
    [true, false],
    [false, true],
    [true, true],
  ],
];
const passed =
  JSON.stringify(structure) === JSON.stringify(expected) &&
  distinctColumns &&
  has('Quartz') &&
  has('E = mc²') &&
  fetchAttempts === 0;
fs.writeFileSync(
  path.join(root, 'pdfjs-layout.json'),
  JSON.stringify({ passed, structure, distinctColumns, fetchAttempts, report }, null, 2),
  { flag: 'wx' },
);
process.stdout.write(JSON.stringify({ passed, structure, distinctColumns, fetchAttempts }) + '\n');
process.exitCode = passed ? 0 : 1;

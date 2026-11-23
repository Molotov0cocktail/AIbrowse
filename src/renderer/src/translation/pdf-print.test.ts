import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { expect, it } from 'vitest';
import { preparePassivePdfSource } from './pdf-print';

it('复制前仅保留已资格的原文页面显示字段', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.drawText('Source 17');
  page.node.set(PDFName.of('PieceInfo'), pdf.context.obj({ Private: PDFString.of('metadata') }));
  expect(preparePassivePdfSource(pdf)).toBe(true);
  expect(page.node.has(PDFName.of('PieceInfo'))).toBe(false);
  expect(page.node.has(PDFName.of('Contents'))).toBe(true);
});

it('复制前拒绝页级动作、关联文件及藏在资源流内的外部文件', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const action = pdf.context.register(
    pdf.context.obj({ S: 'JavaScript', JS: PDFString.of('fixture') }),
  );
  const attachment = pdf.context.register(
    pdf.context.obj({ Type: 'Filespec', F: PDFString.of('fixture.txt') }),
  );
  const file = pdf.context.stream('fixture', { F: PDFString.of('fixture.bin') });
  const remoteForm = pdf.context.stream('', {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, 1, 1],
    Ref: { F: PDFString.of('https://fixture.invalid/source.pdf'), Page: 0 },
  });
  const fixtures = [
    ['AA', pdf.context.obj({ O: action }), action],
    ['AF', pdf.context.obj([attachment]), attachment],
    ['Fixture', file, null],
    ['Resources', pdf.context.obj({ XObject: { Fixture: remoteForm } }), null],
  ] as const;
  for (const [key, value, ref] of fixtures) {
    const name = PDFName.of(key);
    const previous = page.node.get(name);
    page.node.set(name, value);
    expect(preparePassivePdfSource(pdf)).toBe(false);
    if (previous) page.node.set(name, previous);
    else page.node.delete(name);
    if (ref) pdf.context.delete(ref);
  }
  expect(preparePassivePdfSource(pdf)).toBe(true);
});

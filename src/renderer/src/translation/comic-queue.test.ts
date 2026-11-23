import { expect, it } from 'vitest';
import { enqueueComicPage, saveComicRendition } from './comic-queue';

const document = { tabId: 'tab-a', url: 'https://fixture.invalid', document: 'one' };
const rendition = { original: 'original', translated: 'translated' };

it('同一文档的已选页顺序稳定，重选不覆盖已保留的原图和译图', () => {
  const last = enqueueComicPage(null, document, 4);
  const pages = enqueueComicPage(last, document, 2);
  const complete = saveComicRendition(pages, 4, rendition)!;
  expect(complete.entries).toEqual([{ page: 2 }, { page: 4, rendition }]);
  expect(enqueueComicPage(complete, document, 4)).toBe(complete);
  expect(saveComicRendition(complete, 1, rendition)).toBeNull();
});

it('同址重载或换标签后旧图不得出现在新队列，超出预算保留已完成页', () => {
  const before = saveComicRendition(enqueueComicPage(null, document, 1), 1, rendition)!;
  const current = enqueueComicPage(before, document, 2);
  expect(
    saveComicRendition(current, 2, { original: 'x'.repeat(32 * 1024 ** 2), translated: 'y' }),
  ).toBeNull();
  expect(current.entries[0].rendition).toEqual(rendition);
  for (const identity of [
    { ...document, document: 'two' },
    { ...document, tabId: 'tab-b' },
  ])
    expect(enqueueComicPage(current, identity, 1).entries).toEqual([{ page: 1 }]);
});

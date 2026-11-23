import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { comicSourceScript } from './comic-site-source';
import {
  isQualifiedComicPage,
  pepperCarrotEpisode,
  qualifiedComicChapters,
} from '../../shared/translation-comic-site';

const source = (page: number) =>
  `https://www.peppercarrot.com/0_sources/ep01_Potion-of-Flight/low-res/en_Pepper-and-Carrot_by-David-Revoy_E01P0${page}.jpg`;
const page = (number: number, top: number) => ({
  title: `Page ${number}`,
  src: source(number),
  currentSrc: source(number),
  complete: true,
  loading: 'eager',
  naturalWidth: 850,
  naturalHeight: 1100,
  getBoundingClientRect: () => ({ left: 20, right: 400, top, bottom: top + 450 }),
});

function execute(pages: unknown[], url = pepperCarrotEpisode) {
  const drawImage = vi.fn();
  const run = () =>
    runInNewContext(comicSourceScript, {
      location: { href: url },
      innerWidth: 640,
      innerHeight: 500,
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
      document: {
        querySelectorAll: () => pages,
        createElement: () => ({
          getContext: () => ({ drawImage }),
          toDataURL: () => 'data:image/png;base64,fixture',
        }),
      },
    }) as unknown;
  return { result: run(), drawImage };
}

it('定位视口中占比最大的合格漫画页，使用已解码原尺寸', () => {
  const first = page(1, -340),
    second = page(2, 110),
    third = page(3, 560);
  const { result, drawImage } = execute([first, second, third]);
  expect(result).toEqual({ status: 'ready', page: 2, png: 'data:image/png;base64,fixture' });
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(second, 0, 0);
});

it('未加载和损坏分别反馈，禁止异站素材及非指定页面', () => {
  const image = page(1, 20);
  const lazy = { ...image, loading: 'lazy', currentSrc: '', complete: false, naturalWidth: 0 };
  expect(execute([lazy]).result).toEqual({ status: 'loading' });
  const broken = { ...image, naturalWidth: 0 };
  expect(execute([broken]).result).toEqual({ status: 'broken' });
  expect(
    execute([{ ...image, currentSrc: 'https://different.invalid/foreign.png' }]).result,
  ).toEqual({ status: 'unavailable' });
  expect(execute([image, image]).drawImage).not.toHaveBeenCalled();
  expect(execute([image], `${pepperCarrotEpisode}?other`).drawImage).not.toHaveBeenCalled();
  expect(isQualifiedComicPage(`${pepperCarrotEpisode}#page1`)).toBe(true);
  expect(isQualifiedComicPage(`${pepperCarrotEpisode}?other`)).toBe(false);
});

it('第二集只承接本集标准原图，惰性图片解码后才可选取，隐藏祖先跳过', () => {
  const chapter = qualifiedComicChapters[1];
  const source =
    'https://www.peppercarrot.com/0_sources/ep02_Rainbow-potions/low-res/en_Pepper-and-Carrot_by-David-Revoy_E02P06.jpg';
  const last = { ...page(6, 20), src: source, currentSrc: source, loading: 'lazy' };
  expect(isQualifiedComicPage(chapter.entry)).toBe(true);
  expect(execute([{ ...last, complete: false }], chapter.entry).result).toEqual({
    status: 'loading',
  });
  expect(execute([last], chapter.entry).result).toMatchObject({ status: 'ready', page: 6 });
  expect(execute([{ ...last, checkVisibility: () => false }], chapter.entry).result).toEqual({
    status: 'unavailable',
  });
  expect(execute([last]).drawImage).not.toHaveBeenCalled();
  expect(execute([last], chapter.entry.replace('/en/', '/fr/')).drawImage).not.toHaveBeenCalled();
});

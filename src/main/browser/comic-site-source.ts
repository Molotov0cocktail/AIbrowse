/// <reference lib="dom" />
import { qualifiedComicChapters } from '../../shared/translation-comic-site';

export const comicSourceWorldId = 1004;

type ComicPageStatus = 'ready' | 'loading' | 'broken' | 'unavailable' | 'too-large';
export type ComicPageSource =
  { status: 'ready'; page: number; png: string } | { status: Exclude<ComicPageStatus, 'ready'> };

/** Serialized fixed site adapter. It reads only decoded, same-origin images and never fetches. */
function readComicPage(chapters: typeof qualifiedComicChapters): ComicPageSource {
  const chapter = chapters.find(({ entry }) => location.href.split('#', 1)[0] === entry);
  if (!chapter) return { status: 'unavailable' };
  const sourceRoot = `https://www.peppercarrot.com/0_sources/${chapter.slug}/low-res/`;
  const candidates = document.querySelectorAll<HTMLImageElement>('img[title^="Page "]');
  if (candidates.length > 16) return { status: 'unavailable' };
  let selected: { image: HTMLImageElement; page: number; area: number } | undefined;
  const pages = new Set<number>();
  for (const image of Array.from(candidates)) {
    const normalized = image.title.match(/^Page ([1-9][0-9]?)$/u);
    if (!normalized) continue;
    const page = Number(normalized[1]);
    if (page > chapter.pages) return { status: 'unavailable' };
    const expected = `${sourceRoot}en_Pepper-and-Carrot_by-David-Revoy_E${chapter.number}P${String(page).padStart(2, '0')}.jpg`;
    if ((image.currentSrc || image.src) !== expected || pages.has(page))
      return { status: 'unavailable' };
    pages.add(page);
    const rect = image.getBoundingClientRect();
    const style = getComputedStyle(image);
    if (style.visibility !== 'visible' || style.display === 'none' || style.opacity === '0')
      continue;
    if (
      typeof image.checkVisibility === 'function' &&
      !image.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      })
    )
      continue;
    const visibleWidth = Math.min(rect.right, innerWidth) - Math.max(rect.left, 0);
    const visibleHeight = Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0);
    if (visibleHeight <= 0 || visibleWidth <= 0) continue;
    const area = visibleWidth * visibleHeight;
    if (!selected || area > selected.area) selected = { image, page, area };
  }
  if (!selected) return { status: 'unavailable' };
  const { image, page } = selected;
  if (!image.complete || (!image.currentSrc && image.loading === 'lazy'))
    return { status: 'loading' };
  const { naturalWidth, naturalHeight } = image;
  if (!naturalWidth || !naturalHeight) return { status: 'broken' };
  if (naturalWidth > 4096 || naturalHeight > 4096 || naturalWidth * naturalHeight > 12_000_000)
    return { status: 'too-large' };
  try {
    const canvas = document.createElement('canvas');
    canvas.width = naturalWidth;
    canvas.height = naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) return { status: 'broken' };
    context.drawImage(image, 0, 0);
    const png = canvas.toDataURL('image/png');
    if (png.length > 16_777_238) return { status: 'too-large' };
    return { status: 'ready', page, png };
  } catch {
    return { status: 'broken' };
  }
}

export const comicSourceScript = `(${readComicPage.toString()})(${JSON.stringify(qualifiedComicChapters)})`;

const pepperCarrotOrigin = 'https://www.peppercarrot.com';
export const qualifiedComicChapters = Object.freeze(
  [
    { slug: 'ep01_Potion-of-Flight', number: '01', pages: 4 },
    { slug: 'ep02_Rainbow-potions', number: '02', pages: 6 },
  ].map((chapter) => ({
    ...chapter,
    entry: `${pepperCarrotOrigin}/en/webcomic/${chapter.slug}.html`,
  })),
);
export const pepperCarrotEpisode = qualifiedComicChapters[0].entry;

export function qualifiedComicChapter(
  url: string,
): (typeof qualifiedComicChapters)[number] | undefined {
  try {
    const candidate = new URL(url);
    candidate.hash = '';
    return qualifiedComicChapters.find(({ entry }) => candidate.href === entry);
  } catch {
    return undefined;
  }
}

export const isQualifiedComicPage = (url: string): boolean => !!qualifiedComicChapter(url);

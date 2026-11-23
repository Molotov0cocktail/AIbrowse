export interface ComicRendition {
  readonly original: string;
  readonly translated: string;
}

export interface ComicQueueEntry {
  readonly page: number;
  readonly rendition?: ComicRendition;
}

export interface ComicQueue {
  readonly tabId: string;
  readonly url: string;
  readonly document: string;
  readonly entries: readonly ComicQueueEntry[];
}

export function enqueueComicPage(
  queue: ComicQueue | null,
  identity: Omit<ComicQueue, 'entries'>,
  page: number,
): ComicQueue {
  const entries =
    queue?.document === identity.document &&
    queue.tabId === identity.tabId &&
    queue.url === identity.url
      ? queue.entries
      : [];
  return entries.some((entry) => entry.page === page) && queue
    ? queue
    : { ...identity, entries: [...entries, { page }].sort((a, b) => a.page - b.page) };
}

export function saveComicRendition(
  queue: ComicQueue,
  page: number,
  rendition: ComicRendition,
): ComicQueue | null {
  const current = queue.entries.find((entry) => entry.page === page);
  if (!current) return null;
  const entries = queue.entries.map((entry) => (entry === current ? { page, rendition } : entry));
  const encoded = entries.reduce(
    (total, item) =>
      total +
      (item.rendition ? item.rendition.original.length + item.rendition.translated.length : 0),
    0,
  );
  return encoded <= 32 * 1024 ** 2 ? { ...queue, entries } : null;
}

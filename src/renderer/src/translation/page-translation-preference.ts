import type { PageTranslationMode } from '../../../shared/types/page-translation';

const storageKey = 'aibrowse-page-translation-mode';

export function readPageTranslationMode(): PageTranslationMode {
  try {
    return window.localStorage.getItem(storageKey) === 'translated' ? 'translated' : 'bilingual';
  } catch {
    return 'bilingual';
  }
}

export function writePageTranslationMode(mode: PageTranslationMode): void {
  window.localStorage.setItem(storageKey, mode);
}

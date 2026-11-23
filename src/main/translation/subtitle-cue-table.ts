import { TRANSLATION_SUBTITLE_LIMITS } from '../../shared/types/translation-subtitle';
export {
  parseTranslationSubtitleCues as parseSubtitleSourceCues,
  matchesTranslationSubtitleItems as matchesSubtitleSourceItems,
} from '../../shared/types/translation-subtitle';
export type { TranslationSubtitleCue as SubtitleSourceCue } from '../../shared/types/translation-subtitle';
export const SUBTITLE_CUE_LIMITS = Object.freeze({
  cues: TRANSLATION_SUBTITLE_LIMITS.cues,
  cueCharacters: TRANSLATION_SUBTITLE_LIMITS.cueCharacters,
  trackCharacters: TRANSLATION_SUBTITLE_LIMITS.trackCharacters,
});

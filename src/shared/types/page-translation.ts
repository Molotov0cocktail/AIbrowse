export type PageTranslationMode = 'bilingual' | 'translated';

export type PageTranslationAction =
  'toggle' | 'page' | 'selection' | PageTranslationMode | 'restore' | 'cancel';

export interface PageTranslationRequest {
  tabId: string;
  action: PageTranslationAction;
  mode?: PageTranslationMode;
}

export type PageTranslationReply = {
  status: 'ok' | 'empty' | 'unavailable' | 'busy' | 'cancelled' | 'service' | 'limit';
  count?: number;
  remaining?: boolean;
  restored?: boolean;
};

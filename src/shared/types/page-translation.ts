export type PageTranslationAction =
  'page' | 'selection' | 'bilingual' | 'translated' | 'restore' | 'cancel';

export interface PageTranslationRequest {
  tabId: string;
  action: PageTranslationAction;
}

export type PageTranslationReply = {
  status: 'ok' | 'empty' | 'unavailable' | 'busy' | 'cancelled' | 'service' | 'limit';
  count?: number;
  remaining?: boolean;
};

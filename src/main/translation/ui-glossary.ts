import {
  glossaryHash,
  type TranslationGlossary,
  type TranslationGlossaryStore,
} from './glossary-store';
import { isTermsRoute, UI_GLOSSARY_METHODS } from './ui-glossary-policy';
export type UiGlossaryStore = Pick<TranslationGlossaryStore, 'list' | 'get' | 'save' | 'delete'>;
const fail = (): never => {
  throw new Error('术语界面操作未授权或发生冲突');
};
const empty = (value: unknown) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Reflect.ownKeys(value).length === 0;
/** Private per-window CAS observations; stale responses never refresh deletion authority. */
export class UiGlossarySession {
  private readonly hashes = new Map<string, string>();
  private timestamp = '0';
  private pendingNotification = false;
  constructor(private readonly store: UiGlossaryStore) {}
  observedHash(id: string): string | null {
    return this.hashes.get(id) ?? null;
  }
  acceptFileSave(term: TranslationGlossary, hash: string): void {
    this.remember(term.id, hash);
    this.timestamp = term.lastUserOpTime!;
    // The fixed file facade publishes this committed change without another renderer write.
    this.pendingNotification = false;
  }
  private remember(id: string, hash: string): void {
    if (!this.hashes.has(id) && this.hashes.size >= 128) {
      const oldest = this.hashes.keys().next().value;
      if (oldest !== undefined) this.hashes.delete(oldest);
    }
    this.hashes.set(id, hash);
  }
  handle(url: string, gesture: boolean, name: unknown, data: unknown): unknown {
    if (typeof name !== 'string' || !UI_GLOSSARY_METHODS.some((value) => value === name))
      return fail();
    const terms = isTermsRoute(url);
    if (!terms && !/^aibrowse-translation-ui:\/\/client\/popup\.html(?:#[^?]*)?$/.test(url))
      return fail();
    if (
      ['saveTermsIfCurrent', 'deleteTerms', 'notifyTermsChanged'].includes(name) &&
      (!terms || !gesture)
    )
      return fail();
    if (name === 'queryAllTermsMeta') {
      if (!empty(data)) return fail();
      return this.store.list();
    }
    if (name === 'readTermsTimestamp') {
      if (!empty(data)) return fail();
      return this.timestamp;
    }
    if (name === 'notifyTermsChanged') {
      if (
        typeof data !== 'string' ||
        !/^\d{1,16}$/.test(data) ||
        !Number.isSafeInteger(Number(data)) ||
        !this.pendingNotification
      )
        return fail();
      this.pendingNotification = false;
      return this.timestamp;
    }
    if (name === 'saveTermsIfCurrent') {
      const result = this.store.save(data);
      if (result.status === 'saved') {
        this.remember(result.term.id, result.hash);
        this.timestamp = result.term.lastUserOpTime!;
        this.pendingNotification = true;
      }
      return result;
    }
    if (typeof data !== 'string' || !/^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(data))
      return fail();
    if (name === 'queryTerms') {
      const term = this.store.get(data);
      if (term) this.remember(data, glossaryHash(term));
      else this.hashes.delete(data);
      return term;
    }
    if (name === 'getGlossaryRollbackState') return null;
    // The original delete button belongs to this exact glossary details route.
    if (url !== `aibrowse-translation-ui://client/options.html#terms/${data}`) return fail();
    const hash = this.hashes.get(data);
    if (!hash) return fail();
    const result = this.store.delete(data, hash);
    if (result.status !== 'deleted') return fail();
    this.hashes.delete(data);
    this.pendingNotification = true;
    this.timestamp = String(Math.max(Date.now(), Number(this.timestamp) + 1));
    return true;
  }
}

import {
  parseTranslationTermReferences,
  type TranslationTermReference,
} from '../../shared/translation-glossary';
import { GLOSSARY_LIMITS, parseGlossary, type TranslationGlossary } from './glossary-store';

export interface GlossarySnapshot {
  readonly revision: number;
  readonly terms: readonly TranslationGlossary[];
}
export interface ResolvedTranslationTerm {
  readonly source: string;
  readonly target: string;
  readonly domain?: string;
}
interface Batch {
  sourceLanguage: string;
  targetLanguage: string;
  paragraphs: readonly { id: string; text: string }[];
  termRefs?: readonly TranslationTermReference[];
}
const invalid = (): never => {
  throw new Error('翻译术语引用无效或超出预算');
};
const approvedSnapshots = new WeakSet<object>();
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
export function freezeGlossarySnapshot(value: unknown): GlossarySnapshot {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return invalid();
  const keys = Reflect.ownKeys(value);
  const revision = Object.getOwnPropertyDescriptor(value, 'revision');
  const terms = Object.getOwnPropertyDescriptor(value, 'terms');
  if (
    keys.length !== 2 ||
    !revision ||
    !terms ||
    !('value' in revision) ||
    !('value' in terms) ||
    !revision.enumerable ||
    !terms.enumerable ||
    !Number.isSafeInteger(revision.value) ||
    revision.value < 0
  )
    return invalid();
  const entries: unknown = terms.value;
  if (
    !Array.isArray(entries) ||
    Object.getPrototypeOf(entries) !== Array.prototype ||
    entries.length > GLOSSARY_LIMITS.libraries ||
    Reflect.ownKeys(entries).length !== entries.length + 1
  )
    return invalid();
  const parsed: TranslationGlossary[] = [];
  const ids = new Set<string>();
  let count = 0;
  for (let index = 0; index < entries.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(entries, String(index));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return invalid();
    const term = parseGlossary(descriptor.value);
    if (ids.has(term.id)) return invalid();
    ids.add(term.id);
    count += term.glossaries?.length ?? 0;
    if (count > GLOSSARY_LIMITS.entriesTotal) return invalid();
    parsed.push(term);
  }
  const result = { revision: revision.value as number, terms: parsed };
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > GLOSSARY_LIMITS.bytes) return invalid();
  approvedSnapshots.add(result);
  return freeze(result);
}

// Literal segments move monotonically through the candidate; no user regular expressions.
function glob(text: string, pattern: string): boolean {
  const segments = pattern.split('*');
  if (segments.length === 1) return text === pattern;
  const first = segments[0];
  const last = segments[segments.length - 1];
  if (!text.startsWith(first) || !text.endsWith(last)) return false;
  let cursor = first.length;
  const end = text.length - last.length;
  for (let index = 1; index < segments.length - 1; index++) {
    const segment = segments[index];
    const found = text.indexOf(segment, cursor);
    if (found < 0 || found + segment.length > end) return false;
    cursor = found + segment.length;
  }
  return cursor <= end;
}
export function matchesGlossaryUrl(documentUrl: string, patterns: readonly string[]): boolean {
  if (typeof documentUrl !== 'string' || documentUrl.length > 8192 || patterns.length > 128)
    return false;
  try {
    const url = new URL(documentUrl);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    return patterns.some((pattern) => {
      try {
        if (typeof pattern !== 'string' || !pattern || pattern.length > 2048) return false;
        if (['*', '*://*', '*://*/*'].includes(pattern) || pattern === url.hostname) return true;
        if (!pattern.includes('*') && pattern.includes('://')) {
          const target = new URL(pattern);
          if (target.pathname === '/' && !pattern.endsWith('/'))
            return target.hostname === url.hostname && (!target.port || target.port === url.port);
          return (
            target.hostname === url.hostname &&
            target.pathname === url.pathname &&
            target.port === url.port &&
            target.protocol === url.protocol
          );
        }
        const marker = 'aibrowse-wildcard-placeholder';
        if (pattern.includes(marker)) return false;
        const separator = pattern.indexOf('://');
        const protocol = separator < 0 ? '*' : pattern.slice(0, separator);
        if (protocol !== '*' && protocol + ':' !== url.protocol) return false;
        const rest = separator < 0 ? pattern : pattern.slice(separator + 3);
        const target = new URL(
          (protocol === '*' ? 'https' : protocol) + '://' + rest.replaceAll('*', marker),
        );
        if (target.username || target.password) return false;
        const host = target.host.replaceAll(marker, '*');
        if (!glob(url.host, host)) return false;
        let pathname = target.pathname.replaceAll(marker, '*');
        if (pathname === '/' && !rest.includes('/')) pathname = '/*';
        // Original wildcard URLs match the complete suffix, including query/hash.
        const suffix = url.pathname + url.search + url.hash;
        return (
          glob(suffix, pathname) ||
          (pathname.includes('*') && suffix.endsWith('/') && glob(suffix.slice(0, -1), pathname))
        );
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** Only main-approved libraries enter the client; its legacy regexp matcher sees a constant. */
export function selectDocumentGlossary(
  snapshot: GlossarySnapshot,
  documentUrl: string,
): GlossarySnapshot {
  const approved = approvedSnapshots.has(snapshot) ? snapshot : freezeGlossarySnapshot(snapshot);
  return freezeGlossarySnapshot({
    revision: approved.revision,
    terms: approved.terms
      .filter(
        (term) =>
          term.active &&
          matchesGlossaryUrl(documentUrl, term.matches?.length ? term.matches : ['*']),
      )
      .map((term) => ({ ...term, matches: ['*'] })),
  });
}

function plural(source: string): string | null {
  const match = source.match(/[A-Za-z]+$/);
  if (!match || match[0].length <= 1) return null;
  const word = match[0];
  const ending = /fe$/i.test(word)
    ? word.slice(0, -2) + 'ves'
    : /(calf|elf|half|leaf|loaf|self|shelf|thief|wolf)$/i.test(word)
      ? word.slice(0, -1) + 'ves'
      : /[^aeiou]y$/i.test(word)
        ? word.slice(0, -1) + 'ies'
        : /(s|x|z|ch|sh)$/i.test(word)
          ? word + 'es'
          : word + 's';
  return source.slice(0, match.index) + ending;
}
export function resolveGlossaryTerms(
  snapshot: GlossarySnapshot,
  documentUrl: string,
  batch: Batch,
  interfaceLanguage = 'zh-CN',
  termsDomainWithSelf = false,
): readonly ResolvedTranslationTerm[] {
  const approved = approvedSnapshots.has(snapshot) ? snapshot : freezeGlossarySnapshot(snapshot);
  const refs = parseTranslationTermReferences(batch.termRefs ?? []);
  if (!refs) return invalid();
  if (!refs.length) return Object.freeze([]);
  if (
    !Array.isArray(batch.paragraphs) ||
    batch.paragraphs.length > 32 ||
    batch.paragraphs.some((p) => typeof p.text !== 'string' || p.text.length > 8192) ||
    batch.paragraphs.reduce((sum, p) => sum + p.text.length, 0) > 65536
  )
    return invalid();
  const texts = batch.paragraphs.map((p) => p.text.toLowerCase());
  const result: ResolvedTranslationTerm[] = [];
  const seen = new Set<string>();
  const matchedLibraries = new Map<string, boolean>();
  let size = 0;
  for (const ref of refs) {
    const library = approved.terms.find((term) => term.id === ref.glossaryId);
    const entry = library?.glossaries?.[ref.entryIndex];
    if (library && !matchedLibraries.has(library.id))
      matchedLibraries.set(
        library.id,
        matchesGlossaryUrl(documentUrl, library.matches?.length ? library.matches : ['*']),
      );
    if (
      !library?.active ||
      !entry ||
      !matchedLibraries.get(library.id) ||
      (entry.tl && entry.tl !== 'auto' && entry.tl !== batch.targetLanguage)
    )
      return invalid();
    const alternatives = [entry.k];
    if (batch.sourceLanguage === 'en' || batch.sourceLanguage === 'auto') {
      const expanded = plural(entry.k);
      if (expanded) alternatives.push(expanded);
    }
    if (!texts.some((text) => alternatives.some((key) => text.includes(key.toLowerCase()))))
      return invalid();
    const useName =
      library.id !== 'default' && (library.useTermNameAsDomain ?? termsDomainWithSelf);
    const domain = useName
      ? library.i18ns?.en?.name || library.i18ns?.[interfaceLanguage]?.name || library.name
      : entry.domain;
    const item = { source: entry.k, target: entry.v || entry.k, ...(domain ? { domain } : {}) };
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    size += item.source.length + item.target.length + (item.domain?.length ?? 0);
    if (size > 32768) return invalid();
    result.push(Object.freeze(item));
  }
  return Object.freeze(result);
}

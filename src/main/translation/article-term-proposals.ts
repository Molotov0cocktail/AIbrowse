import type { ResolvedTranslationTerm } from './glossary-context';
import { exactTranslationRecord, parseTranslationBatch } from './text-protocol';

const maxProposals = 32;
const maxResponseCharacters = 32768;

export interface ArticleTermProposal {
  readonly source: string;
  readonly target: string;
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
}

const termIdentity = (value: string) => value.normalize('NFC').toLowerCase();
const isPlainTerm = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maximum &&
  value.trim() === value &&
  !/[<>\p{Cc}\p{Cf}\p{Cs}]/u.test(value);

/** Validates model proposals against the exact, already acquired text. It never saves terms. */
export function validateArticleTermProposals(
  input: unknown,
  response: unknown,
  manualTerms: readonly ResolvedTranslationTerm[],
  mergeIdenticalProposals = false,
): readonly ArticleTermProposal[] | null {
  if (
    typeof response !== 'string' ||
    response.length > maxResponseCharacters ||
    manualTerms.length > 128
  ) {
    return null;
  }
  try {
    const batch = parseTranslationBatch(input);
    if (!batch) return null;

    const rows: unknown = JSON.parse(response);
    if (!Array.isArray(rows) || rows.length > maxProposals) return null;
    const paragraphs = new Map(batch.paragraphs.map(({ id, text }) => [id, text]));
    const reserved = new Set(manualTerms.map((term) => termIdentity(term.source)));
    const seen = new Map<string, string>();
    const proposals: ArticleTermProposal[] = [];
    for (const row of rows) {
      if (
        !exactTranslationRecord(row, ['source', 'target', 'paragraphId', 'start', 'end']) ||
        !isPlainTerm(row.source, 128) ||
        !isPlainTerm(row.target, 256) ||
        typeof row.paragraphId !== 'string' ||
        typeof row.start !== 'number' ||
        !Number.isSafeInteger(row.start) ||
        row.start < 0 ||
        typeof row.end !== 'number' ||
        !Number.isSafeInteger(row.end) ||
        row.end - row.start !== row.source.length
      ) {
        return null;
      }
      const paragraph = paragraphs.get(row.paragraphId);
      if (
        paragraph === undefined ||
        row.end > paragraph.length ||
        paragraph.slice(row.start, row.end) !== row.source
      ) {
        return null;
      }

      const identity = termIdentity(row.source);
      const translation = seen.get(identity);
      if (translation !== undefined) {
        if (!mergeIdenticalProposals || translation !== row.target) return null;
        continue;
      }
      seen.set(identity, row.target);
      if (reserved.has(identity)) continue;
      proposals.push(
        Object.freeze({
          source: row.source,
          target: row.target,
          paragraphId: row.paragraphId,
          start: row.start,
          end: row.end,
        }),
      );
    }
    return Object.freeze(proposals);
  } catch {
    return null;
  }
}

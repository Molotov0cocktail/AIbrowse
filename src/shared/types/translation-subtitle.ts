export interface TranslationSubtitleCue {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}
export interface TranslationSubtitleOperation {
  readonly operationId: string;
  readonly generation: number;
}
export interface TranslationSubtitleBegin {
  readonly operationId: string;
  readonly mediaId: string;
  readonly trackId: string;
  readonly trackRevision: number;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly cues: readonly TranslationSubtitleCue[];
}
export interface TranslationSubtitleCancel {
  readonly operationId: string;
  readonly generation?: number;
}
export interface TranslationSubtitleGrant extends TranslationSubtitleOperation {
  readonly service: 'google' | 'bing' | 'aibrowse-model';
  readonly targetLanguage: string;
}
export interface TranslationSubtitleBatch {
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly paragraphs: readonly { readonly id: string; readonly text: string }[];
}

/** Closed data-only parsers; all runtime dependencies remain inside this serialized factory. */
export function createTranslationSubtitleProtocol() {
  const limits = Object.freeze({
    cues: 4096,
    cueCharacters: 8192,
    trackCharacters: 1048576,
    batch: 32,
    batchCharacters: 65536,
  });
  const record = (value: unknown, keys: readonly string[]): Record<string, unknown> | null => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== keys.length
    )
      return null;
    const copied: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !('value' in descriptor)) return null;
      copied[key] = descriptor.value;
    }
    return copied;
  };
  const dense = (value: unknown, minimum: number, maximum: number): unknown[] | null => {
    if (
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < minimum ||
      value.length > maximum ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      return null;
    const copied: unknown[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor?.enumerable || !('value' in descriptor)) return null;
      copied.push(descriptor.value);
    }
    return copied;
  };
  const identifier = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
  const revision = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  const language = (value: unknown): value is string =>
    typeof value === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);
  const target = (value: unknown): value is string => language(value) && value !== 'auto';

  function parseSourceCues(value: unknown): readonly TranslationSubtitleCue[] | null {
    try {
      const items = dense(value, 1, limits.cues);
      if (!items) return null;
      const result: TranslationSubtitleCue[] = [],
        ids = new Set<string>();
      let characters = 0,
        previousStart = -1;
      for (const item of items) {
        const cue = record(item, ['id', 'start', 'end', 'text']);
        if (
          !cue ||
          !identifier(cue.id) ||
          ids.has(cue.id) ||
          typeof cue.start !== 'number' ||
          !Number.isFinite(cue.start) ||
          cue.start < 0 ||
          cue.start < previousStart ||
          typeof cue.end !== 'number' ||
          !Number.isFinite(cue.end) ||
          cue.end < cue.start ||
          cue.end > Number.MAX_SAFE_INTEGER / 1000 ||
          typeof cue.text !== 'string' ||
          cue.text.length < 1 ||
          cue.text.length > limits.cueCharacters
        )
          return null;
        characters += cue.text.length;
        if (characters > limits.trackCharacters) return null;
        ids.add(cue.id);
        previousStart = cue.start;
        result.push(Object.freeze({ id: cue.id, start: cue.start, end: cue.end, text: cue.text }));
      }
      return Object.freeze(result);
    } catch {
      return null;
    }
  }
  function matchesSourceItems(source: readonly TranslationSubtitleCue[], value: unknown): boolean {
    try {
      const canonical = parseSourceCues(source),
        items = dense(value, 1, limits.cues);
      if (!canonical || !items || canonical.length !== items.length) return false;
      for (let index = 0; index < items.length; index++) {
        const item = record(items[index], ['start', 'end', 'text']),
          cue = canonical[index];
        if (!item || item.start !== cue.start || item.end !== cue.end || item.text !== cue.text)
          return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  function parseBegin(value: unknown): TranslationSubtitleBegin | null {
    try {
      const input = record(value, [
        'operationId',
        'mediaId',
        'trackId',
        'trackRevision',
        'sourceLanguage',
        'targetLanguage',
        'cues',
      ]);
      if (
        !input ||
        !identifier(input.operationId) ||
        !identifier(input.mediaId) ||
        !identifier(input.trackId) ||
        !revision(input.trackRevision) ||
        !language(input.sourceLanguage) ||
        !target(input.targetLanguage)
      )
        return null;
      const cues = parseSourceCues(input.cues);
      if (!cues) return null;
      return Object.freeze({
        operationId: input.operationId,
        mediaId: input.mediaId,
        trackId: input.trackId,
        trackRevision: input.trackRevision,
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
        cues,
      });
    } catch {
      return null;
    }
  }
  function parseOperation(value: unknown): TranslationSubtitleOperation | null {
    try {
      const input = record(value, ['operationId', 'generation']);
      return input && identifier(input.operationId) && revision(input.generation)
        ? Object.freeze({ operationId: input.operationId, generation: input.generation })
        : null;
    } catch {
      return null;
    }
  }
  function parseCancel(value: unknown): TranslationSubtitleCancel | null {
    try {
      const hasGeneration =
        !!value && typeof value === 'object' && Object.hasOwn(value, 'generation');
      const input = record(value, ['operationId', ...(hasGeneration ? ['generation'] : [])]);
      if (
        !input ||
        !identifier(input.operationId) ||
        (hasGeneration && !revision(input.generation))
      )
        return null;
      return Object.freeze({
        operationId: input.operationId,
        ...(hasGeneration ? { generation: input.generation as number } : {}),
      });
    } catch {
      return null;
    }
  }
  function parseGrant(value: unknown): TranslationSubtitleGrant | null {
    try {
      const input = record(value, ['operationId', 'generation', 'service', 'targetLanguage']);
      if (
        !input ||
        !identifier(input.operationId) ||
        !revision(input.generation) ||
        !target(input.targetLanguage) ||
        (input.service !== 'google' &&
          input.service !== 'bing' &&
          input.service !== 'aibrowse-model')
      )
        return null;
      return Object.freeze({
        operationId: input.operationId,
        generation: input.generation,
        service: input.service,
        targetLanguage: input.targetLanguage,
      });
    } catch {
      return null;
    }
  }
  function parseBatch(value: unknown): TranslationSubtitleBatch | null {
    try {
      const input = record(value, ['sourceLanguage', 'targetLanguage', 'paragraphs']);
      if (!input || !language(input.sourceLanguage) || !target(input.targetLanguage)) return null;
      const items = dense(input.paragraphs, 1, limits.batch);
      if (!items) return null;
      const paragraphs: { readonly id: string; readonly text: string }[] = [],
        ids = new Set<string>();
      let characters = 0;
      for (const item of items) {
        const paragraph = record(item, ['id', 'text']);
        if (
          !paragraph ||
          !identifier(paragraph.id) ||
          ids.has(paragraph.id) ||
          typeof paragraph.text !== 'string' ||
          paragraph.text.length < 1 ||
          paragraph.text.length > limits.cueCharacters
        )
          return null;
        characters += paragraph.text.length;
        if (characters > limits.batchCharacters) return null;
        ids.add(paragraph.id);
        paragraphs.push(Object.freeze({ id: paragraph.id, text: paragraph.text }));
      }
      return Object.freeze({
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
        paragraphs: Object.freeze(paragraphs),
      });
    } catch {
      return null;
    }
  }
  return Object.freeze({
    limits,
    parseSourceCues,
    matchesSourceItems,
    parseBegin,
    parseOperation,
    parseCancel,
    parseGrant,
    parseBatch,
  });
}

export const {
  limits: TRANSLATION_SUBTITLE_LIMITS,
  parseSourceCues: parseTranslationSubtitleCues,
  matchesSourceItems: matchesTranslationSubtitleItems,
  parseBegin: parseTranslationSubtitleBegin,
  parseOperation: parseTranslationSubtitleOperation,
  parseCancel: parseTranslationSubtitleCancel,
  parseGrant: parseTranslationSubtitleGrant,
  parseBatch: parseTranslationSubtitleBatch,
} = createTranslationSubtitleProtocol();

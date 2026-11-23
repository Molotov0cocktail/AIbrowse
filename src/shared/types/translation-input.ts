export interface TranslationInputBegin {
  readonly operationId: string;
  readonly requestedTargetLanguage: string;
}
export interface TranslationInputOperation {
  readonly operationId: string;
  readonly generation: number;
}
export interface TranslationInputCancel {
  readonly operationId: string;
  readonly generation?: number;
}
export interface TranslationInputGrant extends TranslationInputOperation {
  readonly service: 'google' | 'bing' | 'aibrowse-model';
  readonly targetLanguages: readonly string[];
}
export interface TranslationInputTargetCommit extends TranslationInputOperation {
  readonly targetLanguage: string;
}
export interface TranslationInputTargetResult extends TranslationInputTargetCommit {
  readonly baseRevision: number;
  readonly previousRevision: number;
  readonly revision: number;
  readonly preferences: Readonly<{
    inputTargetLanguage: string;
    selectionService: 'google' | 'bing' | 'aibrowse-model';
  }>;
}

/** Closed data-only protocol, also serialized into the isolated client closure. */
export function createTranslationInputProtocol() {
  const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== keys.length
    )
      return false;
    return keys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return !!descriptor && 'value' in descriptor && descriptor.enumerable;
    });
  };
  const id = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
  const target = (value: unknown): value is string =>
    typeof value === 'string' &&
    value !== 'auto' &&
    /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/.test(value);
  const generation = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  const service = (value: unknown): value is 'google' | 'bing' | 'aibrowse-model' =>
    value === 'google' || value === 'bing' || value === 'aibrowse-model';
  function preferences(value: unknown): TranslationInputTargetResult['preferences'] | null {
    if (
      !exact(value, ['inputTargetLanguage', 'selectionService']) ||
      !target(value.inputTargetLanguage) ||
      !service(value.selectionService)
    )
      return null;
    return Object.freeze({
      inputTargetLanguage: value.inputTargetLanguage,
      selectionService: value.selectionService,
    });
  }
  function parseBegin(value: unknown): TranslationInputBegin | null {
    if (
      !exact(value, ['operationId', 'requestedTargetLanguage']) ||
      !id(value.operationId) ||
      !target(value.requestedTargetLanguage)
    )
      return null;
    return Object.freeze({
      operationId: value.operationId,
      requestedTargetLanguage: value.requestedTargetLanguage,
    });
  }
  function parseOperation(value: unknown): TranslationInputOperation | null {
    if (
      !exact(value, ['operationId', 'generation']) ||
      !id(value.operationId) ||
      !generation(value.generation)
    )
      return null;
    return Object.freeze({ operationId: value.operationId, generation: value.generation });
  }
  function parseCancel(value: unknown): TranslationInputCancel | null {
    const hasGeneration =
      !!value && typeof value === 'object' && Object.hasOwn(value, 'generation');
    if (
      !exact(value, ['operationId', ...(hasGeneration ? ['generation'] : [])]) ||
      !id(value.operationId) ||
      (hasGeneration && !generation(value.generation))
    )
      return null;
    return Object.freeze({
      operationId: value.operationId,
      ...(hasGeneration ? { generation: value.generation as number } : {}),
    });
  }
  function parseGrant(value: unknown): TranslationInputGrant | null {
    if (
      !exact(value, ['operationId', 'generation', 'service', 'targetLanguages']) ||
      !id(value.operationId) ||
      !generation(value.generation) ||
      (value.service !== 'google' &&
        value.service !== 'bing' &&
        value.service !== 'aibrowse-model') ||
      !Array.isArray(value.targetLanguages) ||
      Object.getPrototypeOf(value.targetLanguages) !== Array.prototype ||
      value.targetLanguages.length < 1 ||
      value.targetLanguages.length > 2 ||
      Reflect.ownKeys(value.targetLanguages).length !== value.targetLanguages.length + 1
    )
      return null;
    const targets: string[] = [];
    for (let i = 0; i < value.targetLanguages.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(value.targetLanguages, String(i));
      if (
        !descriptor ||
        !('value' in descriptor) ||
        !descriptor.enumerable ||
        !target(descriptor.value) ||
        targets.includes(descriptor.value)
      )
        return null;
      targets.push(descriptor.value);
    }
    return Object.freeze({
      operationId: value.operationId,
      generation: value.generation,
      service: value.service,
      targetLanguages: Object.freeze(targets),
    });
  }
  function parseTargetCommit(value: unknown): TranslationInputTargetCommit | null {
    if (
      !exact(value, ['operationId', 'generation', 'targetLanguage']) ||
      !id(value.operationId) ||
      !generation(value.generation) ||
      !target(value.targetLanguage)
    )
      return null;
    return Object.freeze({
      operationId: value.operationId,
      generation: value.generation,
      targetLanguage: value.targetLanguage,
    });
  }
  function parseTargetResult(value: unknown): TranslationInputTargetResult | null {
    if (
      !exact(value, [
        'operationId',
        'generation',
        'targetLanguage',
        'baseRevision',
        'previousRevision',
        'revision',
        'preferences',
      ]) ||
      !id(value.operationId) ||
      !generation(value.generation) ||
      !target(value.targetLanguage) ||
      typeof value.baseRevision !== 'number' ||
      !Number.isSafeInteger(value.baseRevision) ||
      value.baseRevision < 0 ||
      typeof value.previousRevision !== 'number' ||
      !Number.isSafeInteger(value.previousRevision) ||
      value.previousRevision < 0 ||
      value.baseRevision > value.previousRevision ||
      typeof value.revision !== 'number' ||
      !Number.isSafeInteger(value.revision) ||
      (value.revision !== value.previousRevision && value.revision !== value.previousRevision + 1)
    )
      return null;
    const approved = preferences(value.preferences);
    if (!approved || approved.inputTargetLanguage !== value.targetLanguage) return null;
    return Object.freeze({
      operationId: value.operationId,
      generation: value.generation,
      targetLanguage: value.targetLanguage,
      baseRevision: value.baseRevision,
      previousRevision: value.previousRevision,
      revision: value.revision,
      preferences: approved,
    });
  }
  return Object.freeze({
    parseBegin,
    parseOperation,
    parseCancel,
    parseGrant,
    parseTargetCommit,
    parseTargetResult,
  });
}
export const {
  parseBegin: parseTranslationInputBegin,
  parseOperation: parseTranslationInputOperation,
  parseCancel: parseTranslationInputCancel,
  parseGrant: parseTranslationInputGrant,
  parseTargetCommit: parseTranslationInputTargetCommit,
  parseTargetResult: parseTranslationInputTargetResult,
} = createTranslationInputProtocol();

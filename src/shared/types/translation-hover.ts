export interface TranslationHoverBegin {
  readonly operationId: string;
  readonly requestedTargetLanguage: string;
}
export interface TranslationHoverOperation {
  readonly operationId: string;
  readonly generation: number;
}
export interface TranslationHoverCancel {
  readonly operationId: string;
  readonly generation?: number;
}
export interface TranslationHoverGrant extends TranslationHoverOperation {
  readonly service: 'google' | 'bing' | 'aibrowse-model';
  readonly targetLanguages: readonly string[];
}
/** Closed data-only protocol, also serialized into the isolated client closure. */
export function createTranslationHoverProtocol() {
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
  function parseBegin(value: unknown): TranslationHoverBegin | null {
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
  function parseOperation(value: unknown): TranslationHoverOperation | null {
    if (
      !exact(value, ['operationId', 'generation']) ||
      !id(value.operationId) ||
      !generation(value.generation)
    )
      return null;
    return Object.freeze({ operationId: value.operationId, generation: value.generation });
  }
  function parseCancel(value: unknown): TranslationHoverCancel | null {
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
  function parseGrant(value: unknown): TranslationHoverGrant | null {
    if (
      !exact(value, ['operationId', 'generation', 'service', 'targetLanguages']) ||
      !id(value.operationId) ||
      !generation(value.generation) ||
      (value.service !== 'google' &&
        value.service !== 'bing' &&
        value.service !== 'aibrowse-model') ||
      !Array.isArray(value.targetLanguages) ||
      Object.getPrototypeOf(value.targetLanguages) !== Array.prototype ||
      value.targetLanguages.length !== 1 ||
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
  return Object.freeze({ parseBegin, parseOperation, parseCancel, parseGrant });
}
export const {
  parseBegin: parseTranslationHoverBegin,
  parseOperation: parseTranslationHoverOperation,
  parseCancel: parseTranslationHoverCancel,
  parseGrant: parseTranslationHoverGrant,
} = createTranslationHoverProtocol();

import { parseTranslationTermReferences } from '../../shared/translation-glossary';
import type { TranslationBatch, TranslationParagraph } from './text-runtime';

export const TEXT_LIMITS = Object.freeze({
  batch: 32,
  paragraph: 8192,
  characters: 65536,
  requests: 512,
  document: 1048576,
  concurrent: 4,
  timeout: 30000,
});
export const translationIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
export const translationLanguage = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);
export function exactTranslationRecord(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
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
}
function denseArray(value: unknown, minimum: number, maximum: number): value is unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length < minimum ||
    value.length > maximum ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return false;
  }
  return true;
}
export function parseTranslationBatch(
  value: unknown,
  allowTermRefs = false,
): TranslationBatch | null {
  const hasRefs = !!value && typeof value === 'object' && Object.hasOwn(value, 'termRefs');
  if (
    !exactTranslationRecord(value, [
      'sourceLanguage',
      'targetLanguage',
      'paragraphs',
      ...(allowTermRefs && hasRefs ? ['termRefs'] : []),
    ]) ||
    !translationLanguage(value.sourceLanguage) ||
    !translationLanguage(value.targetLanguage) ||
    value.targetLanguage === 'auto' ||
    !denseArray(value.paragraphs, 1, TEXT_LIMITS.batch)
  )
    return null;
  const termRefs = hasRefs ? parseTranslationTermReferences(value.termRefs) : undefined;
  if (termRefs === null) return null;
  const paragraphs: TranslationParagraph[] = [];
  const ids = new Set<string>();
  let characters = 0;
  for (const item of value.paragraphs) {
    if (
      !exactTranslationRecord(item, ['id', 'text']) ||
      !translationIdentifier(item.id) ||
      ids.has(item.id) ||
      typeof item.text !== 'string' ||
      item.text.length === 0 ||
      item.text.length > TEXT_LIMITS.paragraph
    )
      return null;
    characters += item.text.length;
    if (characters > TEXT_LIMITS.characters) return null;
    ids.add(item.id);
    paragraphs.push(Object.freeze({ id: item.id, text: item.text }));
  }
  return Object.freeze({
    sourceLanguage: value.sourceLanguage,
    targetLanguage: value.targetLanguage,
    paragraphs: Object.freeze(paragraphs),
    ...(termRefs === undefined ? {} : { termRefs }),
  });
}
export function parseTranslationOutput(
  value: unknown,
  request: Pick<TranslationBatch, 'paragraphs'>,
): readonly TranslationParagraph[] | null {
  if (!denseArray(value, request.paragraphs.length, request.paragraphs.length)) return null;
  const result: TranslationParagraph[] = [];
  let characters = 0;
  for (let index = 0; index < value.length; index++) {
    const item: unknown = value[index];
    if (
      !exactTranslationRecord(item, ['id', 'text']) ||
      item.id !== request.paragraphs[index].id ||
      typeof item.text !== 'string' ||
      item.text.length === 0 ||
      item.text.length > TEXT_LIMITS.paragraph * 4
    )
      return null;
    characters += item.text.length;
    if (characters > TEXT_LIMITS.characters * 4) return null;
    result.push(Object.freeze({ id: request.paragraphs[index].id, text: item.text }));
  }
  return Object.freeze(result);
}

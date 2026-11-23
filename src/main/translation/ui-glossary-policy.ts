export const UI_GLOSSARY_METHODS = [
  'queryAllTermsMeta',
  'queryTerms',
  'saveTermsIfCurrent',
  'deleteTerms',
  'getGlossaryRollbackState',
  'readTermsTimestamp',
  'notifyTermsChanged',
] as const;
export type UiGlossaryMethod = (typeof UI_GLOSSARY_METHODS)[number];
export type UiGlossaryFileRequest = { kind: 'create' } | { kind: 'replace' | 'export'; id: string };
export function parseUiGlossaryFileRequest(input: unknown): UiGlossaryFileRequest | null {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    return null;
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (
    Reflect.ownKeys(input).some(
      (key) =>
        typeof key !== 'string' ||
        !['kind', 'id'].includes(key) ||
        !Object.hasOwn(descriptors[key]!, 'value'),
    )
  )
    return null;
  if (descriptors.kind?.value === 'create' && Reflect.ownKeys(input).length === 1)
    return { kind: 'create' };
  const kind: unknown = descriptors.kind?.value,
    id: unknown = descriptors.id?.value;
  return (kind === 'replace' || kind === 'export') &&
    Reflect.ownKeys(input).length === 2 &&
    typeof id === 'string' &&
    /^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(id)
    ? { kind, id }
    : null;
}
export function isTermsRoute(url: string): boolean {
  return /^aibrowse-translation-ui:\/\/client\/options\.html#terms(?:\/(?:default|custom-[a-zA-Z0-9_-]{1,64}))?$/.test(
    url,
  );
}
export function allowsTermsTextInput(
  url: string,
  tag: string,
  type: string,
  trusted: boolean,
): boolean {
  return (
    trusted &&
    isTermsRoute(url) &&
    (tag === 'TEXTAREA' || (tag === 'INPUT' && ['text', 'search'].includes(type)))
  );
}

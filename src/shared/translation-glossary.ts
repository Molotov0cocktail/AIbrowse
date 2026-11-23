export interface TranslationTermReference {
  readonly glossaryId: string;
  readonly entryIndex: number;
}

/** Inspect descriptors before reading untrusted values; never invoke accessors. */
export function parseTranslationTermReferences(
  value: unknown,
): readonly TranslationTermReference[] | null {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > 128 ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return null;
  const result: TranslationTermReference[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return null;
    const entry: unknown = descriptor.value;
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(entry))
    )
      return null;
    const keys = Reflect.ownKeys(entry);
    if (keys.length !== 2 || !keys.includes('glossaryId') || !keys.includes('entryIndex'))
      return null;
    const id = Object.getOwnPropertyDescriptor(entry, 'glossaryId');
    const offset = Object.getOwnPropertyDescriptor(entry, 'entryIndex');
    if (
      !id ||
      !offset ||
      !('value' in id) ||
      !('value' in offset) ||
      !id.enumerable ||
      !offset.enumerable ||
      typeof id.value !== 'string' ||
      !/^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(id.value) ||
      !Number.isInteger(offset.value) ||
      offset.value < 0 ||
      offset.value > 9999
    )
      return null;
    const key = `${id.value}:${offset.value}`;
    if (seen.has(key)) return null;
    seen.add(key);
    result.push(Object.freeze({ glossaryId: id.value, entryIndex: offset.value as number }));
  }
  return Object.freeze(result);
}

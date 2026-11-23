export type FloatingSideEntry = 'hidden' | 'hover' | 'pin';
export interface FloatingSideEntryResult {
  revision: number;
  entry: FloatingSideEntry;
}
export function isFloatingSideEntry(value: unknown): value is FloatingSideEntry {
  return value === 'hidden' || value === 'hover' || value === 'pin';
}
export function parseFloatingSideEntryResult(value: unknown): FloatingSideEntryResult | null {
  try {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== 2
    )
      return null;
    const revision = Object.getOwnPropertyDescriptor(value, 'revision');
    const entry = Object.getOwnPropertyDescriptor(value, 'entry');
    if (
      !revision?.enumerable ||
      !('value' in revision) ||
      !entry?.enumerable ||
      !('value' in entry) ||
      !Number.isSafeInteger(revision.value) ||
      revision.value < 1 ||
      !isFloatingSideEntry(entry.value)
    )
      return null;
    return { revision: revision.value as number, entry: entry.value };
  } catch {
    return null;
  }
}

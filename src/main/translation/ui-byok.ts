export const BYOK_ROUTE = 'aibrowse-translation-ui://client/options.html#services/custom1';
export const BYOK_BUTTON = 'aibrowse-byok-configure';
export function isByokRoute(href: string): boolean {
  return href === BYOK_ROUTE;
}
export function parseByokState(value: unknown): { hasKey: boolean } | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Reflect.ownKeys(value).length !== 1 ||
    !Object.hasOwn(value, 'hasKey')
  )
    return null;
  const field = Object.getOwnPropertyDescriptor(value, 'hasKey');
  return field && 'value' in field && typeof field.value === 'boolean'
    ? { hasKey: field.value }
    : null;
}
export interface UiByokHost {
  hasKey(): Promise<boolean>;
  open(): void;
}

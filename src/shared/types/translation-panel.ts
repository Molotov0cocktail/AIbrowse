export interface TranslationPanelState {
  sequence: number;
  token: string | null;
}
export interface PanelBoundsPayload {
  token: string;
  bounds: { x: number; y: number; width: number; height: number };
}
function fields(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return false;
  return (
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => {
      const d = Object.getOwnPropertyDescriptor(value, key);
      return d && d.enumerable === true && 'value' in d;
    })
  );
}
export function isPanelToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
  );
}
export function isPanelClosePayload(value: unknown): value is { token: string } {
  try {
    return fields(value, ['token']) && isPanelToken(value.token);
  } catch {
    return false;
  }
}
export function isPanelBoundsPayload(value: unknown): value is PanelBoundsPayload {
  try {
    if (
      !fields(value, ['token', 'bounds']) ||
      !isPanelToken(value.token) ||
      !fields(value.bounds, ['x', 'y', 'width', 'height'])
    )
      return false;
    const bounds = value.bounds;
    return ['x', 'y', 'width', 'height'].every((key) => {
      const v = bounds[key];
      return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 32768;
    });
  } catch {
    return false;
  }
}
export function isTranslationPanelState(value: unknown): value is TranslationPanelState {
  try {
    return (
      fields(value, ['sequence', 'token']) &&
      Number.isSafeInteger(value.sequence) &&
      Number(value.sequence) >= 0 &&
      (value.token === null || isPanelToken(value.token))
    );
  } catch {
    return false;
  }
}

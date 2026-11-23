/** Snapshot passive UI settings before any await or JSON serialization. */
export function copyUiSettingsPatch(input: unknown): Record<string, unknown> {
  let nodes = 0;
  const fail = (): never => {
    throw new Error('翻译设置不是有界的纯数据');
  };
  const copy = (value: unknown, depth: number): unknown => {
    if (++nodes > 4096 || depth > 16) return fail();
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'string') return value.length <= 16384 ? value : fail();
    if (typeof value === 'number') return Number.isFinite(value) ? value : fail();
    if (!value || typeof value !== 'object') return fail();
    const array = Array.isArray(value);
    if (
      array
        ? Object.getPrototypeOf(value) !== Array.prototype || value.length > 128
        : ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    )
      return fail();
    const entries: [string, unknown][] = [];
    for (const key of Reflect.ownKeys(value)) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key === 'toJSON') return fail();
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property?.enumerable || !('value' in property)) return fail();
      entries.push([key, copy(property.value, depth + 1)]);
    }
    if (array) {
      if (entries.length !== value.length || entries.some(([key], index) => key !== String(index)))
        return fail();
      return entries.map(([, item]) => item);
    }
    const result = Object.create(null) as Record<string, unknown>;
    for (const [key, item] of entries) result[key] = item;
    return result;
  };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail();
  const result = copy(input, 0) as Record<string, unknown>;
  if (JSON.stringify(result).length > 16384) return fail();
  return result;
}

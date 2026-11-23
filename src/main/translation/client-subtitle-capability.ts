/** Main-owned eligibility, never a persisted preference or a page-supplied claim. */
export interface NativeSubtitleCapability {
  readonly kind: 'native-loaded-hidden-plain-v1';
}
const issued = new WeakSet<object>();
export function createNativeSubtitleCapability(): NativeSubtitleCapability {
  const capability = Object.freeze({ kind: 'native-loaded-hidden-plain-v1' as const });
  issued.add(capability);
  return capability;
}
export function ownsNativeSubtitleCapability(value: unknown): value is NativeSubtitleCapability {
  return !!value && typeof value === 'object' && issued.has(value);
}

/** Serialized only in the private world, after main has validated the issued capability. */
export function createNativeSubtitleContext(enabled: boolean) {
  const data = (value: unknown, key: string): unknown => {
    if (!value || typeof value !== 'object') return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  };
  const denied = Object.freeze({ rule: Object.freeze({ enableSubtitle: false }) });
  const emptyCondition = (owner: unknown): boolean => {
    if (!owner || typeof owner !== 'object') return true;
    try {
      const descriptor = Object.getOwnPropertyDescriptor(owner, 'condition');
      if (!descriptor) return !('condition' in owner);
      if (!descriptor.enumerable || !('value' in descriptor)) return false;
      const value: unknown = descriptor.value;
      return (
        !!value &&
        typeof value === 'object' &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
        Reflect.ownKeys(value).length === 0
      );
    } catch {
      return false;
    }
  };
  return (value: unknown): unknown => {
    if (!enabled || !value || typeof value !== 'object') return denied;
    const rule = data(value, 'rule'),
      config = data(value, 'config');
    if (!rule || typeof rule !== 'object' || !config || typeof config !== 'object') return denied;
    // Late synthesis is qualified only for the pinned, condition-free native configuration.
    // A future conditional/site extractor must qualify its own pre-merge path.
    const general = data(config, 'generalRule');
    const rules = data(config, 'rules');
    if (
      !emptyCondition(rule) ||
      !emptyCondition(general) ||
      (rules !== undefined && (!Array.isArray(rules) || rules.length !== 0))
    )
      return denied;
    return { ...value, rule: { ...rule, enableSubtitle: true } };
  };
}

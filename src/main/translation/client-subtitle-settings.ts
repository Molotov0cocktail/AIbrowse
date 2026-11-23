export interface ClientSubtitleRuleDelta {
  readonly autoEnableSubtitle?: boolean;
  readonly disabled?: boolean;
}

/** The 1.34.4 default is supplied by subtitleRule.add.[1.29.7], not by the base rule. */
export function createClientSubtitleSettingsPolicy() {
  const fail = (): never => {
    throw Error('字幕偏好无效：invalid');
  };
  const data = (value: unknown, key: string): unknown => {
    if (!value || typeof value !== 'object') return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  };
  const optionalBoolean = (value: unknown, key: string): boolean | null | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) return undefined;
    return 'value' in descriptor && typeof descriptor.value === 'boolean' ? descriptor.value : null;
  };
  function parseDelta(value: unknown): ClientSubtitleRuleDelta {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    )
      return fail();
    const result: { autoEnableSubtitle?: boolean; disabled?: boolean } = {};
    for (const key of Reflect.ownKeys(value)) {
      if (key !== 'autoEnableSubtitle' && key !== 'disabled') return fail();
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        !descriptor?.enumerable ||
        !('value' in descriptor) ||
        typeof descriptor.value !== 'boolean'
      )
        return fail();
      result[key] = descriptor.value;
    }
    return Object.freeze(result);
  }
  const simpleDisabled = (config: unknown): boolean => {
    const raw = data(config, 'rawUserConfig');
    if ((data(raw, 'popupMode') ?? data(config, 'popupMode')) !== 'simple') return false;
    const features =
      data(raw, 'simpleModeDisabledFeatures') ?? data(config, 'simpleModeDisabledFeatures');
    // Original ad/rn uses SE without subtitle when the preference is absent.
    if (features === undefined || features === null) return false;
    if (!Array.isArray(features) || features.length > 5) return true;
    for (let index = 0; index < features.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(features, String(index));
      if (
        !descriptor ||
        !('value' in descriptor) ||
        typeof descriptor.value !== 'string' ||
        descriptor.value === 'subtitle'
      )
        return true;
    }
    return false;
  };
  function stored(value: unknown) {
    const rule = data(value, 'generalRule'),
      raw = data(rule, 'subtitleRule.add');
    const delta = raw === undefined ? {} : parseDelta(raw);
    return Object.freeze({
      automatic: delta.autoEnableSubtitle ?? true,
      disabled: delta.disabled ?? false,
      modeDisabled: simpleDisabled(value),
    });
  }
  function allowsStored(value: unknown): boolean {
    try {
      const current = stored(value);
      return current.automatic && !current.disabled && !current.modeDisabled;
    } catch {
      return false;
    }
  }
  function allowsContext(value: unknown): boolean {
    try {
      const rule = data(value, 'rule'),
        config = data(value, 'config'),
        subtitle = data(rule, 'subtitleRule');
      const disabled = optionalBoolean(subtitle, 'disabled'),
        enabled = optionalBoolean(config, 'enabled');
      if (
        data(rule, 'enableSubtitle') !== true ||
        enabled === false ||
        enabled === null ||
        simpleDisabled(config) ||
        disabled === true ||
        disabled === null
      )
        return false;
      // Site/temporary switch support is a separate qualification; unknown patterns fail closed here.
      const pattern = data(subtitle, 'translationOnlyPattern');
      if (
        pattern !== undefined &&
        pattern !== null &&
        pattern !== '' &&
        (!Array.isArray(pattern) || pattern.length !== 0)
      )
        return false;
      const resolved = optionalBoolean(subtitle, 'resolvedAutoEnableSubtitle');
      if (resolved === null) return false;
      const automatic =
        typeof resolved === 'boolean' ? resolved : optionalBoolean(subtitle, 'autoEnableSubtitle');
      return automatic === true;
    } catch {
      return false;
    }
  }
  function signature(value: unknown): string | null {
    try {
      const rule = data(value, 'rule'),
        config = data(value, 'config'),
        subtitle = data(rule, 'subtitleRule');
      return JSON.stringify([
        data(value, 'targetLanguage'),
        data(value, 'subtitleTranslateService'),
        data(rule, 'enableSubtitle'),
        data(config, 'enabled'),
        data(config, 'popupMode'),
        data(data(config, 'rawUserConfig'), 'popupMode'),
        simpleDisabled(config),
        data(subtitle, 'autoEnableSubtitle'),
        data(subtitle, 'resolvedAutoEnableSubtitle'),
        data(subtitle, 'disabled'),
        data(subtitle, 'translationOnlyPattern'),
        data(data(value, 'state'), 'translationMode'),
      ]);
    } catch {
      return null;
    }
  }
  return Object.freeze({ parseDelta, stored, allowsStored, allowsContext, signature });
}

export const clientSubtitleSettingsPolicy = createClientSubtitleSettingsPolicy();

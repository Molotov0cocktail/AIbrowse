/** Serialized fixed-host facts; no account, identity, storage or network capability. */
export function createClientBackgroundPolicy() {
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const language = (value: unknown): value is string =>
    typeof value === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);
  const service = (value: unknown) => value === 'google' || value === 'bing' || value === 'custom1';
  const data = (value: unknown): Record<string, unknown> => {
    if (!record(value)) throw Error('本地配置参数无效');
    const result: Record<string, unknown> = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || key === '__proto__') throw Error('本地配置字段无效');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) throw Error('本地配置不得包含访问器');
      if (descriptor.enumerable)
        Object.defineProperty(result, key, {
          value: descriptor.value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }
    return result;
  };
  return Object.freeze({
    conditions(config: unknown) {
      const input = data(config);
      if (!language(input.targetLanguage) || !language(input.interfaceLanguage))
        throw Error('本地条件参数无效');
      return Object.freeze({
        isPro: false,
        isMax: false,
        isLogin: false,
        isTeam: false,
        version: '1.34.4',
        versionNumber: 13404,
        platform: 'other',
        isMobile: false,
        isMacOS: false,
        isMacSafari: false,
        targetLanguage: input.targetLanguage,
        interfaceLanguage: input.interfaceLanguage,
      });
    },
    region() {
      return Object.freeze({ networkRegion: null, reason: 'official_service_not_used' });
    },
    finalize(config: unknown, approved: unknown) {
      const currentConfig = data(config),
        preferences = data(approved);
      const result: Record<string, unknown> = { ...currentConfig, disableRuleUpdate: true };
      for (const key of [
        'translationService',
        'inputTranslationService',
        'mouseHoverTranslationService',
        'subtitleTranslateService',
      ])
        if (service(preferences[key])) result[key] = preferences[key];
      const preferenceRule = record(preferences.generalRule) ? data(preferences.generalRule) : {};
      if (record(preferenceRule['selectionTranslation.add'])) {
        const selected = data(preferenceRule['selectionTranslation.add']);
        const general = record(currentConfig.generalRule) ? data(currentConfig.generalRule) : {};
        const current = record(general.selectionTranslation)
          ? data(general.selectionTranslation)
          : {};
        result.generalRule = {
          ...general,
          selectionTranslation: {
            ...current,
            ...(typeof selected.enable === 'boolean' ? { enable: selected.enable } : {}),
            ...(service(selected.service) ? { service: selected.service } : {}),
          },
        };
      }
      return result;
    },
  });
}

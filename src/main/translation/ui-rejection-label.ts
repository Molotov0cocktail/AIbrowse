// Fixed diagnostic categories from the pinned 1.34.4 callers; never echo input data.
export function uiRejectionLabel(path: 'content' | 'send', method: unknown): string {
  const names = [
    'popupEventReport',
    'reportOptionsPageView',
    'setBadge',
    'getEnableEditTranslationState',
    'invalidateConfigCache',
    'updateGlobalContext',
    'updateImageMenu',
    'updateUninstallUrl',
    'notifyMessageCenterSidePanelBadge',
    'markAdBannerFirstShown',
    'fetch',
    'openAboutPage',
    'autoEnableSubtitleChanged',
    'setCurrentPageLanguageByClient',
    'updateFloatBallEnable',
  ];
  return path + ':' + (typeof method === 'string' && names.includes(method) ? method : 'unknown');
}

export function uiStorageRejectionLabel(
  operation: 'set' | 'remove' | 'clear',
  input: unknown,
): string {
  let category = 'unknown';
  const names: Readonly<Record<string, string>> = {
    immersiveTranslateCacheKey_popup_trial_pro_show_count: 'popup-trial-count',
    immersiveTranslateCacheKey_popup_service_recommendation_guide_shown:
      'service-recommendation-guide',
    immersiveTranslateStoreKey_popup_selection_translate_drawer_active_tab: 'selection-drawer-tab',
    immersiveTranslateStoreKey_messageCenterLocalState: 'official-message-center',
    immersiveTranslateStoreKey_language_service_available: 'language-service-state',
    feature_usage_stats: 'usage-statistics',
    userConfigHistory: 'config-history',
  };
  try {
    const keys =
      operation === 'set' && input && typeof input === 'object' && !Array.isArray(input)
        ? Reflect.ownKeys(input)
        : operation === 'remove' && typeof input === 'string'
          ? [input]
          : [];
    if (keys.length === 1 && typeof keys[0] === 'string' && Object.hasOwn(names, keys[0]))
      category = names[keys[0]];
  } catch {
    // Hostile inspection cannot introduce new diagnostic output or storage authority.
  }
  return 'storage.' + operation + ':' + category;
}

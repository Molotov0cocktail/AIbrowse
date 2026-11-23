export const requiredIntegratedChecks = Object.freeze([
  'hostReady',
  'structureText',
  'structureHeadingTable',
  'structureLink',
  'structureTargetInvalidated',
  'structureDetachedSourceInvalidated',
  'structureRestoreLive',
  'structureUnmappedL1',
  'structureTrustedDisplay',
  'structureSiteSameStyle',
  'structureWrongDisplay',
  'structureFakeDisplayTarget',
  'structureMixedSource',
  'structureMixedRedWitness',
  'attributeVisibleWrite',
  'attributeSourceProjection',
  'attributeSiteSameValueRevoked',
  'attributeRestore',
  'detachedTextSameValueRevoked',
  'detachedAttributesSameValueRevoked',
  'projectedLinkNativeClick',
  'projectedDetachedClickDenied',
  'forgedAttributeCannotReuseId',
  'popupInitialBounded',
  'popupRetiredRemoved',
  'popupRestartBounded',
  'classicStructure',
  'classicLink',
  'generatedSplitExcluded',
  'inertRejected',
  'originalBoot',
  'mergedRichFlags',
  'dualVisible',
  'dualProjection',
  'richSource',
  'onlyVisible',
  'onlySourceEntry',
  'onlyProjection',
  'restoredOriginal',
  'taskExcluded',
  'maliciousHtmlBlocked',
  'adapterUsed',
  'errorUiExcluded',
  'renewedHostReady',
  'sameDocumentRestart',
  'staleCommandDenied',
  'staleDisposeDenied',
  'staleActivationDenied',
  'navigationRevoked',
  'navigationClickRevoked',
  'shortcutSyntheticDenied',
  'shortcutMainWorldPoisonDenied',
  'shortcutNativeTranslate',
  'shortcutNativeRestore',
  'shortcutNativeTrustedObserved',
  'shortcutRetiredInputDenied',
  'floatMounted',
  'floatSyntheticDenied',
  'floatNativeTranslate',
  'floatNativeRestore',
  'floatLocalizedSettings',
  'floatSettingsSyntheticDenied',
  'floatSettingsNativeOpen',
  'floatRetiredRemoved',
  'floatSettingsOldLeaseDenied',
]);
export function evaluateIntegrated(result, exitCode, forced) {
  return (
    exitCode === 0 &&
    forced === false &&
    result?.completed === true &&
    result.willQuit === true &&
    result.error === null &&
    Number.isInteger(result.requests) &&
    result.requests > 0 &&
    result.requests <= 100 &&
    result.sentinelAttempts === 0 &&
    Number.isInteger(result.adapterCalls) &&
    result.adapterCalls > 0 &&
    result.adapterCalls <= 30 &&
    requiredIntegratedChecks.every((name) => result.checks?.[name] === true)
  );
}

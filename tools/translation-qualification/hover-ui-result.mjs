export const HOVER_UI_CHECKS = Object.freeze([
  'ordinaryEntry',
  'providerConfigured',
  'originalInstalled',
  'prepareWithoutTranslation',
  'originalMouseMode',
  'hoverSyntheticDenied',
  'hoverResult',
  'hoverSourceProjection',
  'hoverRestore',
  'hoverNoLateWrite',
  'hoverLoadingCleaned',
  'hoverTrustedTrigger',
  'noNativeExtension',
]);
export function evaluateHoverUi(report, execution, stable, accounting) {
  const texts = ['A green bicycle waits near the library.', 'Hold old synthetic sentence.'];
  const paragraphsMatch = (batch, index) =>
    batch?.targetLanguage === 'zh-CN' &&
    batch.paragraphs?.length === 1 &&
    batch.paragraphs[0].text === texts[index];
  return (
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    HOVER_UI_CHECKS.every((name) => report.checks?.[name] === true) &&
    Object.values(report.checks).every(Boolean) &&
    report.network?.denied === 0 &&
    report.typedCalls?.length === 2 &&
    report.typedCalls.every(
      (call, index) =>
        !call.inputOperation &&
        Number.isSafeInteger(call.hoverOperation?.generation) &&
        typeof call.hoverOperation?.operationId === 'string' &&
        paragraphsMatch(call, index),
    ) &&
    new Set(report.typedCalls.map((call) => call.hoverOperation.operationId)).size === 2 &&
    report.hoverEvents?.filter(
      (event) =>
        event.type === 'keydown' &&
        event.key === 'Alt' &&
        event.trusted === true &&
        event.altModifier === true,
    ).length === 3 &&
    report.hoverEvents?.filter(
      (event) =>
        event.type === 'keyup' &&
        event.key === 'Alt' &&
        event.trusted === true &&
        event.altModifier === false,
    ).length === 3 &&
    accounting?.requests > 0 &&
    accounting.requests <= 100 &&
    accounting.providerCalls === 2 &&
    accounting.rejected === 0 &&
    accounting.batches?.length === 2 &&
    accounting.batches.every(paragraphsMatch) &&
    accounting.aborted?.length === 1 &&
    accounting.released?.length === 2 &&
    accounting.aborted[0] === 1 &&
    new Set(accounting.released).size === 2 &&
    accounting.aborted.every((index) => accounting.released.includes(index))
  );
}

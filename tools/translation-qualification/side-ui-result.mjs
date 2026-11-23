export const SIDE_UI_MINIMUM_CHECKS = Object.freeze([
  'ordinaryEntry',
  'providerConfigured',
  'originalSide',
  'nativeOwnedView',
  'boundsAndNoOverlap',
  'singleInstance',
  'trustedInput',
  'originalResult',
  'typedModelCall',
  'noNativeExtension',
  'closedDestroyed',
]);
/** This deliberately evaluates only the first diagnostic slice, never the full side-panel gate. */
export function evaluateSideUi(report, execution, stable, accounting) {
  return (
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    SIDE_UI_MINIMUM_CHECKS.every((name) => report.checks?.[name] === true) &&
    Object.values(report.checks ?? {}).every((value) => value === true) &&
    report.inputs?.some((value) => value.trusted === true && value.length === 39) &&
    report.clicks?.length >= 6 &&
    report.clicks.every(
      (value) => value.actual?.trusted === true && value.actual.expected === true,
    ) &&
    report.typedCalls?.length > 0 &&
    report.typedCalls.every(
      (call) =>
        call.service === 'aibrowse-model' &&
        Number.isSafeInteger(call.generation) &&
        Array.isArray(call.paragraphs) &&
        call.paragraphs.length > 0,
    ) &&
    report.network?.denied === 0 &&
    Number.isSafeInteger(accounting?.requests) &&
    accounting.requests > 0 &&
    accounting.requests <= 100 &&
    Number.isSafeInteger(accounting.providerCalls) &&
    accounting.providerCalls > 0 &&
    accounting.providerCalls <= 20 &&
    accounting.rejected === 0
  );
}

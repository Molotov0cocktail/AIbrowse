export const GLOSSARY_CSV_UI_CHECKS = Object.freeze([
  'ordinaryEntry',
  'originalTerms',
  'defaultInitialized',
  'createOnce',
  'createRoute',
  'exportSafeBytes',
  'replaceOnce',
  'metadataPreserved',
  'reloadPersisted',
  'cancelUnchanged',
  'syntheticDenied',
  'unauthorizedDenied',
  'navigationRetired',
  'dialogContract',
  'noNativeExtension',
  'noProvider',
]);
export function evaluateGlossaryCsvUi(report, execution, stable, accounting) {
  return (
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    GLOSSARY_CSV_UI_CHECKS.every((name) => report.checks?.[name] === true) &&
    Object.values(report.checks ?? {}).every((value) => value === true) &&
    Array.isArray(report.clicks) &&
    report.clicks.length >= 7 &&
    report.clicks.every(
      (value) => value.actual?.trusted === true && value.actual?.expected === true,
    ) &&
    Array.isArray(report.fileDialogs) &&
    report.fileDialogs.length === 5 &&
    report.fileDialogs.every((value) => value.expectedOwner === true) &&
    report.network?.provider === 0 &&
    report.network.denied === 0 &&
    Number.isSafeInteger(accounting?.requests) &&
    accounting.requests > 0 &&
    accounting.requests <= 100 &&
    accounting.rejected === 0
  );
}

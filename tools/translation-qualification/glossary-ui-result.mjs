export const GLOSSARY_UI_CHECKS = [
  'ordinaryEntry',
  'originalTerms',
  'created',
  'renamed',
  'entrySaved',
  'reloadPersisted',
  'entryEdited',
  'entryDeleted',
  'glossaryDeleted',
  'credentialInputBlocked',
  'noNativeExtension',
  'noProvider',
];
export function evaluateGlossaryUi(report, execution, stable, accounting) {
  return (
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    GLOSSARY_UI_CHECKS.every((name) => report.checks?.[name] === true) &&
    Object.values(report.checks ?? {}).every((value) => value === true) &&
    Array.isArray(report.clicks) &&
    report.clicks.length >= 8 &&
    report.clicks.every(
      (value) => value.actual?.trusted === true && value.actual?.expected === true,
    ) &&
    Array.isArray(report.inputs) &&
    report.inputs.length >= 4 &&
    report.inputs.every((value) => value.trusted === true && value.match === true) &&
    report.network?.provider === 0 &&
    report.providerState?.listReceived === true &&
    Array.isArray(report.providerState.hasKey) &&
    report.providerState.hasKey.every((value) => value === false) &&
    Number.isSafeInteger(accounting?.requests) &&
    accounting.requests > 0 &&
    accounting.requests <= 100 &&
    accounting.rejected === 0
  );
}

export const INPUT_UI_TEXTS = Object.freeze([
  'A green bicycle waits near the library.',
  'A green bicycle waits near the library.',
  'Hold old synthetic sentence.',
  'Hold replacement synthetic sentence.',
  'Hold close synthetic sentence.',
]);
// Whole-input Cme preserves terminal punctuation outside its translation request.
export const INPUT_UI_SEGMENTS = Object.freeze(INPUT_UI_TEXTS.map((text) => text.slice(0, -1)));
export const INPUT_UI_CHECKS = Object.freeze([
  'ordinaryEntry',
  'providerConfigured',
  'originalInstalled',
  'prepareWithoutTranslation',
  'originalMouseMode',
  'inputResult',
  'textareaResult',
  'inputUndo',
  'textareaUndo',
  'inputBarExpanded',
  'textareaBarExpanded',
  'snapshotCurrentValue',
  'sourceCurrentUi',
  'passwordDenied',
  'syntheticDenied',
  'editNoLateWrite',
  'focusNoLateWrite',
  'navigationNoLateWrite',
  'trustedInput',
  'noNativeExtension',
]);
export function evaluateInputUi(report, execution, stable, accounting) {
  return (
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    INPUT_UI_CHECKS.every((k) => report.checks?.[k] === true) &&
    Object.values(report.checks).every(Boolean) &&
    report.network?.denied === 0 &&
    report.typedCalls?.length === 5 &&
    report.typedCalls.every(
      (c, i) =>
        Number.isSafeInteger(c.inputOperation?.generation) &&
        typeof c.inputOperation?.operationId === 'string' &&
        c.targetLanguage === 'zh-CN' &&
        c.paragraphs?.length === 1 &&
        c.paragraphs[0].text === INPUT_UI_SEGMENTS[i],
    ) &&
    new Set(report.typedCalls.map((c) => c.inputOperation.operationId)).size === 5 &&
    report.inputs?.some((e) => e.event === 'input' && e.trusted === true) &&
    report.inputs.some(
      (e) =>
        e.event === 'keydown' &&
        e.trusted === true &&
        e.alt === true &&
        e.key?.toLowerCase() === 'i',
    ) &&
    report.clicks?.length > 0 &&
    report.clicks.every((c) => c.actual?.trusted === true && c.actual.expected === true) &&
    accounting?.requests > 0 &&
    accounting.requests <= 100 &&
    accounting.providerCalls === 5 &&
    accounting.batches?.length === 5 &&
    accounting.batches.every(
      (b, i) =>
        b.targetLanguage === 'zh-CN' &&
        b.paragraphs?.length === 1 &&
        b.paragraphs[0].text === INPUT_UI_SEGMENTS[i],
    ) &&
    accounting.rejected === 0 &&
    accounting.aborted?.length === 3 &&
    accounting.aborted.every((i) => accounting.released.includes(i))
  );
}

export const SIDE_TEXT_CHECKS = Object.freeze({
  matrix: ['matrixFour', 'freeSyntheticOnly'],
  lifecycle: ['clearNoLateResult', 'newGenerationNoLateResult', 'closeSocketAborted'],
  input: [
    'shiftEnterNoSubmit',
    'enterSubmit',
    'enterResult',
    'imeViewFocused',
    'imeEnterNoEarlySubmit',
    'nativeImeEvents',
    'nativeImeValue',
    'imeCommittedEnter',
    'imeResult',
  ],
  paste: ['nativePaste', 'pasteValue', 'pasteResult', 'clipboardRestored'],
});
const synthetic = 'A green bicycle waits near the library.';
export const SIDE_TEXT_INPUT_PARTIAL_CHECKS = Object.freeze([
  'shiftEnterNoSubmit',
  'enterSubmit',
  'enterResult',
  'imeViewFocused',
  'imeCompositionStarted',
  'imeEnterNoEarlySubmit',
  'imeCdpCommitObserved',
  'imeNoDeliveredEnd',
  'imeCommitNoSubmit',
]);
function hasOriginalTextResult(report, kind, text = synthetic) {
  return (
    report.textCompletions?.some(
      (item) =>
        item.kind === kind &&
        item.input === text &&
        item.rendered === '合成译文 zh-CN ' + text &&
        item.call?.service === 'aibrowse-model' &&
        item.call.targetLanguage === 'zh-CN' &&
        Number.isSafeInteger(item.call.generation) &&
        item.call.paragraphs?.length === 1 &&
        item.call.paragraphs[0].id === 'p0' &&
        item.call.paragraphs[0].text === text,
    ) === true
  );
}
function validRun(report, execution, stable, accounting, scenario, required) {
  return (
    !!required &&
    report?.scenario === scenario &&
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    [
      'ordinaryEntry',
      'providerConfigured',
      'originalSide',
      'nativeOwnedView',
      'boundsAndNoOverlap',
      'singleInstance',
      'closedDestroyed',
      'noNativeExtension',
      ...required,
    ].every((name) => report.checks?.[name] === true) &&
    Object.values(report.checks ?? {}).every((value) => value === true) &&
    report.events?.some((e) => e.type === 'input' && e.trusted === true) &&
    report.clicks?.length > 0 &&
    report.clicks.every((c) => c.actual?.trusted === true && c.actual?.expected === true) &&
    report.network?.denied === 0 &&
    Number.isSafeInteger(accounting?.requests) &&
    accounting.requests > 0 &&
    accounting.requests <= 100 &&
    Number.isSafeInteger(accounting.providerCalls) &&
    accounting.providerCalls + report.freeCalls.length > 0 &&
    accounting.providerCalls + report.freeCalls.length <= 20 &&
    accounting.rejected === 0
  );
}

export function evaluateSideTextUi(report, execution, stable, accounting, scenario) {
  // This runner uses CDP for composition. It cannot qualify a complete physical OS IME cycle.
  return (
    scenario !== 'input' &&
    validRun(report, execution, stable, accounting, scenario, SIDE_TEXT_CHECKS[scenario]) &&
    (scenario !== 'paste' || hasOriginalTextResult(report, 'paste'))
  );
}

export function evaluateSideTextInputPartial(report, execution, stable, accounting) {
  if (!validRun(report, execution, stable, accounting, 'input', SIDE_TEXT_INPUT_PARTIAL_CHECKS))
    return false;
  const evidence = report.imeEvidence;
  if (
    !evidence ||
    evidence.kind !== 'CDP_COMPOSITION_PARTIAL' ||
    evidence.physicalOsIme !== false ||
    evidence.fullInput !== 'NOT_PROVEN' ||
    evidence.endDelivery !== 'NOT_OBSERVED' ||
    evidence.boundedObservationMs !== 500 ||
    !Number.isSafeInteger(evidence.eventStart) ||
    evidence.eventStart < 0 ||
    evidence.eventEnd !== report.events.length ||
    evidence.eventStart >= evidence.eventEnd ||
    !Number.isSafeInteger(evidence.callsBefore) ||
    evidence.callsBefore < 1 ||
    evidence.callsAfterConfirm !== evidence.callsBefore ||
    evidence.callsAfterCommit !== evidence.callsBefore ||
    report.imeFocus?.after !== true ||
    report.imeValue !== '合成输入' ||
    !hasOriginalTextResult(report, 'enter')
  )
    return false;
  const events = report.events.slice(evidence.eventStart, evidence.eventEnd);
  const start = events.findIndex(
    (event) => event.type === 'compositionstart' && event.trusted === true,
  );
  const enter = events.findIndex(
    (event, index) =>
      index > start &&
      event.type === 'keydown' &&
      event.key === 'Enter' &&
      event.trusted === true &&
      event.composing === true,
  );
  const commit = events.findIndex(
    (event, index) =>
      index > enter &&
      event.type === 'input' &&
      event.trusted === true &&
      event.composing === true &&
      event.length === 4,
  );
  return (
    start >= 0 &&
    enter > start &&
    commit > enter &&
    events.every((event) => event.type !== 'compositionend') &&
    Number.isSafeInteger(events[start].node) &&
    events[start].node > 0 &&
    [events[start], events[enter], events[commit]].every(
      (event) =>
        event.node === events[start].node && event.current === true && event.connected === true,
    )
  );
}

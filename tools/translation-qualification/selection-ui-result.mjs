import C from './selection-ui-contract.cjs';
export const SELECTION_UI_CHECKS = Object.freeze([
  'ordinaryEntry',
  'providerConfigured',
  'originalInstalled',
  'prepareWithoutTranslation',
  'originalMouseMode',
  'selectionSyntheticDenied',
  'selectionNativeClear',
  'selection-dragTrusted',
  'selectionSyntheticIconDenied',
  'selectionOriginalResult',
  'selectionSourceProjection',
  'selectionClose',
  'noNativeExtension',
]);
export const SELECTION_UI_FULL_CHECKS = Object.freeze([
  'selection-held-dragTrusted',
  'selectionHeldCancelled',
  'selectionNoLateModal',
]);

/** Positive is an explicitly limited native entrance qualification; full adds close/cancel/late reply. */
export function evaluateSelectionUi(report, execution, stable, accounting, stage = 'positive') {
  try {
    if (!['positive', 'full'].includes(stage) || report?.selectionStage !== stage) return false;
    const count = stage === 'full' ? 2 : 1,
      texts = [C.source, C.held].slice(0, count);
    const matches = (batch, index) =>
      batch?.targetLanguage === C.target &&
      batch.paragraphs?.length === 1 &&
      batch.paragraphs[0].text === texts[index];
    const checks =
      stage === 'full'
        ? [...SELECTION_UI_CHECKS, ...SELECTION_UI_FULL_CHECKS]
        : SELECTION_UI_CHECKS;
    if (!(
      execution?.exitCode === 0 &&
      execution.forced === false &&
      stable === true &&
      report.completed === true &&
      report.willQuit === true &&
      report.error === null &&
      report.selectionInputTransport === 'cdp' &&
      report.selectionDiagnosticCleanupFailed !== true &&
      checks.every((name) => report.checks?.[name] === true) &&
      Object.values(report.checks).every((value) => value === true) &&
      report.network?.denied === 0
    ))
      return false;
    if (!(
      report.typedCalls?.length === count &&
      report.typedCalls.every(
        (call, index) =>
          !call.inputOperation &&
          !call.hoverOperation &&
          typeof call.requestId === 'string' &&
          call.requestId.length > 0 &&
          Number.isSafeInteger(call.selectionOperation?.generation) &&
          call.selectionOperation.generation > 0 &&
          typeof call.selectionOperation.operationId === 'string' &&
          /^[a-zA-Z0-9_-]{1,80}$/.test(call.selectionOperation.operationId) &&
          matches(call, index),
      ) &&
      new Set(report.typedCalls.map((c) => c.selectionOperation.operationId)).size === count
    ))
      return false;
    if (!(
      accounting?.requests > 0 &&
      accounting.requests <= 100 &&
      accounting.providerCalls === count &&
      accounting.rejected === 0 &&
      accounting.batches?.length === count &&
      accounting.batches.every(matches) &&
      accounting.released?.length === count &&
      new Set(accounting.released).size === count &&
      accounting.released.every((i) => Number.isSafeInteger(i) && i >= 0 && i < count)
    ))
      return false;
    const negative = report.selectionSynthetic,
      iconNegative = report.selectionSyntheticIcon;
    if (!(
      negative?.typed === 0 &&
      negative.provider === 0 &&
      negative.ui?.modal === false &&
      negative.ui.icon === false &&
      iconNegative?.typed === 0 &&
      iconNegative.provider === 0 &&
      iconNegative.ui?.modal === false
    ))
      return false;
    if (!(
      report.selectionResult?.modal === true &&
      report.selectionResult.close === true &&
      report.selectionResult.result === '合成译文 ' + C.target + ' ' + C.source &&
      report.selectionResult.source === C.source &&
      report.selectionClosed?.modal === false &&
      report.selectionClosed.result === '' &&
      report.selectionClosed.source === C.source &&
      report.selectionSnapshot?.visibleText?.includes(C.source) &&
      !JSON.stringify(report.selectionSnapshot).includes('合成译文')
    ))
      return false;
    const events = report.selectionEvents;
    if (
      !Array.isArray(events) ||
      events.length > 160 ||
      !events.some(
        (e) => e.phase === 'synthetic-selection' && e.type === 'mouseup' && e.trusted === false,
      ) ||
      !events.some(
        (e) =>
          e.phase === 'synthetic-icon' &&
          e.type === 'click' &&
          e.role === 'icon' &&
          e.trusted === false,
      )
    )
      return false;
    const delivery = report.selectionDelivery;
    if (
      !delivery ||
      delivery.pauses !== 0 ||
      delivery.resumes !== 0 ||
      delivery.paused !== false ||
      !['baseline', 'debugger-enabled-neutral'].includes(delivery.mode) ||
      delivery.resumeFailed ||
      !delivery.runtimeContexts?.some((ctx) => ctx.auxData?.isDefault === true) ||
      !Array.isArray(delivery.barriers) ||
      delivery.barriers.length === 0 ||
      !delivery.barriers.every(
        (value) => value.matchingWorld === true && value.focused === true && value.paused === false,
      )
    )
      return false;
    for (const stage of ['early', 'late']) {
      const state = delivery.final?.[stage],
        cleanup = delivery.cleanup?.[stage];
      if (
        !state ||
        state.stage !== stage ||
        typeof state.marker !== 'string' ||
        !state.marker ||
        state.overflow !== false ||
        !Array.isArray(state.rows) ||
        state.rows.length > 512 ||
        state.count !== state.rows.length ||
        state.sequence !== state.count ||
        !state.rows.every(
          (row, index) =>
            row.sequence === index + 1 &&
            row.stage === stage &&
            ['window', 'document'].includes(row.observer),
        ) ||
        cleanup?.removed !== 14 ||
        cleanup.overflow !== false ||
        cleanup.count !== state.count
      )
        return false;
    }
    if (
      JSON.stringify(events) !==
      JSON.stringify(delivery.final.late.rows.filter((row) => row.observer === 'window'))
    )
      return false;
    const sends = report.selectionSends,
      neutral = delivery.mode === 'debugger-enabled-neutral';
    if (
      !Array.isArray(sends) ||
      sends.length !== count * 24 + (neutral ? 1 : 0) ||
      (neutral &&
        (delivery.debuggerEnabled !== true || typeof delivery.baselineMoveFailure !== 'string')) ||
      (!neutral && delivery.debuggerEnabled === true)
    )
      return false;
    let previousEarly = 0,
      previousLate = 0;
    for (let index = 0; index < sends.length; index++) {
      const sent = sends[index];
      if (!sent.returned || !Number.isInteger(sent.x) || !Number.isInteger(sent.y)) return false;
      if (neutral && index === 0) {
        if (
          sent.type !== 'mouseMoved' ||
          sent.echo ||
          sent.observed?.early !== false ||
          sent.observed?.late !== false
        )
          return false;
        continue;
      }
      for (const stage of ['early', 'late']) {
        const sequence = sent.echo?.[stage + 'Sequence'],
          before = sent.before?.[stage + 'Sequence'],
          row = delivery.final[stage].rows.find((event) => event.sequence === sequence),
          type = { mouseMoved: 'mousemove', mousePressed: 'mousedown', mouseReleased: 'mouseup' }[
            sent.type
          ];
        if (
          !row ||
          !type ||
          row.observer !== 'window' ||
          row.type !== type ||
          !row.trusted ||
          row.phase !== sent.phase ||
          row.x !== sent.x ||
          row.y !== sent.y ||
          (type !== 'mousemove' && row.button !== 0) ||
          sequence <= before ||
          sequence <= (stage === 'early' ? previousEarly : previousLate) ||
          !sent.after?.[stage] ||
          sent.after[stage].sequence < sequence
        )
          return false;
        if (stage === 'early') previousEarly = sequence;
        else previousLate = sequence;
      }
    }
    if (report.selectionClears?.length !== count) return false;
    let lastClearClick = -1;
    for (let index = 0; index < count; index++) {
      const cleared = report.selectionClears[index],
        prefix = index ? 'selection-held' : 'selection',
        clearPhase = prefix + '-clear' + (!index && neutral ? '-debugger-neutral' : '');
      if (
        cleared.phase !== clearPhase ||
        cleared.collapsed !== true ||
        cleared.selection !== '' ||
        cleared.trustedDownUpClick !== true ||
        (!index && cleared.noTyped !== true)
      )
        return false;
      for (const type of ['mousedown', 'mouseup', 'click']) {
        const matched = events.findIndex(
          (row, eventIndex) =>
            eventIndex > lastClearClick &&
            row.phase === clearPhase &&
            row.type === type &&
            row.trusted === true &&
            row.role === 'blank' &&
            row.x === cleared.x &&
            row.y === cleared.y &&
            (type !== 'click' || (row.collapsed === true && row.selection === '')),
        );
        if (matched < 0) return false;
        lastClearClick = matched;
      }
    }
    if (report.selectionDrags?.length !== count || report.selectionControls?.length !== count * 2)
      return false;
    let previous = -1;
    for (let index = 0; index < count; index++) {
      const prefix = index === 0 ? 'selection' : 'selection-held',
        drag = report.selectionDrags[index];
      if (!(
        drag.phase === prefix + '-drag' &&
        drag.id === (index === 0 ? C.sourceId : C.heldId) &&
        drag.expected === texts[index] &&
        drag.actual === texts[index] &&
        drag.trustedMouseup === true &&
        drag.startedCollapsed === true &&
        drag.geometryOnly === true &&
        Number.isFinite(drag.start?.x) &&
        Number.isFinite(drag.start?.y) &&
        Number.isFinite(drag.end?.x) &&
        drag.end.x > drag.start.x &&
        drag.start.y === drag.end.y
      ))
        return false;
      const up = events.findIndex(
        (e, i) =>
          i > previous &&
          e.phase === prefix + '-drag' &&
          e.type === 'mouseup' &&
          e.trusted === true &&
          e.selection === texts[index] &&
          e.role === (index === 0 ? 'source' : 'held') &&
          e.x === drag.end.x &&
          e.y === drag.end.y,
      );
      if (up < 0) return false;
      previous = up;
      for (const [offset, role, host, selector] of [
        [0, 'icon', C.iconHost, C.iconSelector],
        [1, 'close', C.modalHost, C.closeSelector],
      ]) {
        const control = report.selectionControls[index * 2 + offset];
        if (!(
          control.phase === prefix + '-' + role &&
          control.host === host &&
          control.selector === selector &&
          control.hit === true &&
          control.visible === true &&
          Number.isFinite(control.x) &&
          Number.isFinite(control.y)
        ))
          return false;
        const clicked = events.findIndex(
          (e, i) =>
            i > previous &&
            e.phase === control.phase &&
            e.type === 'click' &&
            e.trusted === true &&
            e.role === role &&
            e.button === 0 &&
            e.x === control.x &&
            e.y === control.y,
        );
        if (clicked < 0) return false;
        previous = clicked;
      }
    }
    if (stage === 'positive')
      return (
        Array.isArray(accounting.aborted) &&
        accounting.aborted.length === 0 &&
        report.selectionHeld === undefined
      );
    const held = report.selectionHeld;
    return (
      accounting.aborted?.length === 1 &&
      accounting.aborted[0] === 1 &&
      held?.index === 1 &&
      [
        'aborted',
        'released',
        'closedBeforeRelease',
        'modalAbsent',
        'lateResultAbsent',
        'sourceUnchanged',
      ].every((key) => held[key] === true)
    );
  } catch {
    return false;
  }
}

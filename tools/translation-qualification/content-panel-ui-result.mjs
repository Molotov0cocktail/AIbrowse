export const CONTENT_PANEL_UI_CHECKS = Object.freeze([
  'defaultEntryHidden',
  'syntheticEntryDenied',
  'entrySavedOnce',
  'ownerShown',
  'ordinaryEntry',
  'providerConfigured',
  'contentActivated',
  'translatedFixture',
  'syntheticBallDenied',
  'ballOpenClose',
  'syntheticMenuDenied',
  'menuOpenClose',
  'mainCloseState',
  'freshHostState',
  'noMockAndNoOwnedView',
  'sameDocumentSender',
  'singleOwnedInstance',
  'noNativeExtension',
]);

export function classifyContentHoverPhase(phase) {
  if (phase?.observationError) return 'observation-error';
  if (phase?.cleanup !== true) return 'cleanup-unproven';
  const before = phase.snapshots?.find((sample) => sample.name === 'before-inside');
  const after = phase.snapshots?.find((sample) => sample.name === 'inside-700ms');
  if (!before || !after) return 'observation-incomplete';
  if (
    phase.installsBefore !== phase.installsAfter ||
    phase.snapshots.some(
      (sample) =>
        sample.installs !== phase.installsBefore ||
        sample.dom?.sameRegistered !== true ||
        sample.dom?.registeredConnected !== true ||
        sample.dom?.ball?.id !== before.dom?.ball?.id,
    )
  )
    return 'node-or-instance-changed';
  if (!before.dom?.ball?.connected || !before.dom.point) return 'target-unavailable';
  if (!before.dom.hitBall) return 'hit-unproven';
  const inside = phase.moves?.find((move) => move.kind === 'inside');
  if (!inside) return 'input-not-sent';
  const arrived =
    phase.events?.filter(
      (event) => event.trusted === true && event.x === inside.point.x && event.y === inside.point.y,
    ) ?? [];
  if (!arrived.length) return 'input-delivery-unproven';
  if (!arrived.some((event) => event.currentBallInPath === true)) return 'current-target-unproven';
  if (after.dom.ball.hovered !== true) return 'hover-state-unproven';
  return 'hover-observed';
}

/** A valid bounded diagnosis is still DIAGNOSTIC_ONLY, even when no event arrives. */
export function evaluateContentPanelHoverDiagnostic(report, execution, stable, accounting) {
  const trace = report?.hoverDiagnostic;
  const phases = trace?.phases;
  const labels = ['initial', 'after-settings', 'after-open'];
  const zlt = report?.zltTrace;
  const first = report?.nativeScripts?.find(
    (record) =>
      record.pageId === trace?.pageId &&
      record.world === 2417 &&
      record.phase === 'install' &&
      record.returned &&
      record.result === true,
  );
  return (
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report?.mode === 'hover-diagnostic' &&
    report.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    trace?.status === 'DIAGNOSTIC_ONLY' &&
    trace.scope === 'current-document-hover' &&
    trace.maxPhases === 3 &&
    trace.complete === true &&
    typeof trace.stopReason === 'string' &&
    Array.isArray(phases) &&
    phases.length >= 1 &&
    phases.length <= 3 &&
    phases.every(
      (phase, index) =>
        phase.label === labels[index] &&
        phase.cleanup === true &&
        phase.captureAttempt === true &&
        phase.classification === classifyContentHoverPhase(phase) &&
        !['observation-error', 'cleanup-unproven', 'observation-incomplete'].includes(
          phase.classification,
        ) &&
        Number.isSafeInteger(phase.installsBefore) &&
        Number.isSafeInteger(phase.installsAfter) &&
        Array.isArray(phase.events) &&
        phase.events.length <= 20 &&
        phase.events.every(
          (event) =>
            ['mouseover', 'mouseout', 'mousemove'].includes(event.type) &&
            typeof event.trusted === 'boolean' &&
            typeof event.currentBallInPath === 'boolean' &&
            typeof event.registeredBallInPath === 'boolean' &&
            Number.isFinite(event.x) &&
            Number.isFinite(event.y),
        ) &&
        Array.isArray(phase.moves) &&
        phase.moves.length >= 1 &&
        phase.moves.length <= 2 &&
        phase.moves[0].kind === 'outside' &&
        (phase.moves.length === 1 || phase.moves[1].kind === 'inside') &&
        phase.moves.every(
          (move) => Number.isFinite(move.point?.x) && Number.isFinite(move.point?.y),
        ) &&
        phase.snapshots?.length === 4 &&
        ['registered', 'before-inside', 'inside-60ms', 'inside-700ms'].every((name) =>
          phase.snapshots.some(
            (sample) =>
              sample.name === name &&
              sample.view?.width > 0 &&
              sample.dom?.viewport?.width > 0 &&
              typeof sample.dom.hitBall === 'boolean',
          ),
        ) &&
        report.captureAttempts?.some(
          (attempt) =>
            attempt.name === 'hover-' + phase.label &&
            ['saved', 'png-too-small-or-write-failed', 'capture-rejected'].includes(attempt.status),
        ) &&
        (index === phases.length - 1 || phase.classification === 'hover-observed'),
    ) &&
    (trace.stopReason === phases.at(-1).classification ||
      (phases.length === 2 &&
        trace.stopReason === 'side-not-interactive-after-settings' &&
        trace.sideReadyAfterSettings === false &&
        phases[1].classification === 'hover-observed')) &&
    [
      'ownerShown',
      'ordinaryEntry',
      'providerConfigured',
      'contentActivated',
      'translatedFixture',
    ].every((key) => report.checks?.[key] === true) &&
    (phases.length !== 3 ||
      (first &&
        trace.codeOwnerSha256 === first.sourceSha256 &&
        zlt?.sourceSha256 === first.sourceSha256 &&
        zlt.codeOwnerSelection === 'explicit-document-code-owner' &&
        zlt.limit === 20 &&
        zlt.pauses.length <= 20 &&
        zlt.resumed >= zlt.pauses.length &&
        zlt.points.length === 4 &&
        zlt.errors.length === 0)) &&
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

/** Completion of a bounded input trace, never evidence that a panel entrypoint works. */
export function evaluateContentPanelMouseDiagnostic(report, execution, stable, accounting) {
  const trace = report?.mouseDiagnostic;
  const zlt = report?.zltTrace;
  const methods = [
    'sendInputEvent',
    'sendInputEvent',
    'sendInputEvent',
    'sendInputEvent',
    'cdp',
    'cdp',
  ];
  return (
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    trace?.scope === 'input-delivery-only' &&
    trace.complete === true &&
    zlt?.scope === 'read-only-closure' &&
    zlt.limit === 20 &&
    zlt.pauses?.length > 0 &&
    zlt.pauses.length <= 20 &&
    zlt.resumed >= zlt.pauses.length &&
    zlt.errors?.length === 0 &&
    zlt.points?.length === 4 &&
    ['render', 'register', 'fire', 'cleanup'].every((k) => zlt.points.some((p) => p.kind === k)) &&
    report.nativeScripts?.some(
      (s) => s.phase === 'install' && s.world === 2417 && s.sourceSha256 === zlt.sourceSha256,
    ) &&
    zlt.pauses.every(
      (p) =>
        p.exception === false &&
        p.values &&
        Object.values(p.values).every(
          (v) => v === null || ['boolean', 'number', 'string'].includes(typeof v),
        ),
    ) &&
    [
      'ownerShown',
      'ordinaryEntry',
      'providerConfigured',
      'contentActivated',
      'translatedFixture',
    ].every((k) => report.checks?.[k] === true) &&
    trace.moves?.length === 6 &&
    trace.moves.every(
      (m, i) =>
        m.method === methods[i] && Number.isFinite(m.point?.x) && Number.isFinite(m.point?.y),
    ) &&
    trace.snapshots?.length === 12 &&
    trace.snapshots.every(
      (s) =>
        s.dom?.ball &&
        s.dom.container &&
        Array.isArray(s.dom.hits) &&
        typeof s.dom.containsHit === 'boolean' &&
        s.view?.width > 0 &&
        s.content?.width > 0,
    ) &&
    Array.isArray(trace.events) &&
    trace.events.length > 0 &&
    trace.events.length <= 240 &&
    trace.events.some((e) => e.trusted === true) &&
    trace.events.every(
      (e) =>
        typeof e.trusted === 'boolean' &&
        ['mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'mousemove'].includes(e.type) &&
        Array.isArray(e.path) &&
        e.path.length <= 10,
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
/** Only the two content entrypoints; not full P2 or side text qualification. */
export function evaluateContentPanelUi(report, execution, stable, accounting) {
  if ((report?.mode && report.mode !== 'full') || report?.hoverDiagnostic) return false;
  const sets =
    report?.panelCalls?.filter((x) => x.channel === 'translation-content:set-panel') ?? [];
  const labels = [
    '真实启用显示侧边栏',
    '浮球侧栏打开',
    '浮球侧栏关闭',
    '菜单侧栏打开',
    '菜单侧栏关闭',
    '浮球打开供主UI关闭',
    '主UI关闭后重新打开',
    '最终关闭',
  ];
  // Main UI closes the third panel, so there are seven content writes.
  const intents = [true, false, true, false, true, true, false];
  return (
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    CONTENT_PANEL_UI_CHECKS.every((k) => report.checks?.[k] === true) &&
    Array.isArray(report.clickSetups) &&
    report.clickSetups.length >= 3 &&
    report.clickSetups.every(
      (s) =>
        s.sent === true &&
        s.after?.ownerFocused === true &&
        s.after?.webContentsFocused === true &&
        s.beforeTarget?.hitMatches === true &&
        s.beforeTarget?.disabled === false &&
        Number.isFinite(s.point?.x) &&
        Number.isFinite(s.point?.y),
    ) &&
    Object.values(report.checks ?? {}).every((v) => v === true) &&
    labels.every((label) =>
      report.clicks?.some(
        (c) => c.label === label && c.actual?.trusted === true && c.actual.expected === true,
      ),
    ) &&
    report.clicks.every((c) => c.actual?.trusted === true && c.actual.expected === true) &&
    ['原更多功能开启入口', '原更多功能关闭入口'].every((label) =>
      report.clicks.some(
        (c) =>
          c.label === label &&
          c.before?.ownerFocused === true &&
          c.before?.pageFocused === true &&
          c.before?.hit === true &&
          Number.isFinite(c.point?.x) &&
          Number.isFinite(c.point?.y),
      ),
    ) &&
    ['开启侧边栏', '关闭侧边栏'].every((label) =>
      report.menuReadiness?.some(
        (m) =>
          m.label === label &&
          m.visible === true &&
          m.hit === true &&
          Number.isFinite(m.point?.x) &&
          Number.isFinite(m.point?.y),
      ),
    ) &&
    sets.length === intents.length &&
    sets.every(
      (s, i) =>
        s.open === intents[i] && s.result === true && s.sender === report.panelCycles?.[0]?.pageId,
    ) &&
    report.panelCycles?.length === 4 &&
    new Set(report.panelCycles.map((c) => c.panelId)).size === 4 &&
    report.panelCycles.every(
      (c, i) =>
        c.pageId === sets[0].sender &&
        typeof c.token === 'string' &&
        c.bounds?.width > 100 &&
        (i === 0 || c.sequence > report.panelCycles[i - 1].sequence),
    ) &&
    report.entrySave?.after?.revision === report.entrySave?.before?.revision + 1 &&
    report.entrySave.after.values.pcFloatBall.sidePanelEntry === 'hover' &&
    Number.isSafeInteger(report.entryRefresh?.before) &&
    Number.isSafeInteger(report.entryRefresh?.after) &&
    report.entryRefresh.after > report.entryRefresh.before &&
    report.entryRefresh.oldSettingsAbsent === true &&
    report.panelCalls.filter(
      (c) => c.channel === 'translation-content:set-panel-entry' && c.result?.entry === 'hover',
    ).length === 1 &&
    report.negativeProbes?.length === 2 &&
    report.negativeProbes.every((p) => p.dispatched === 8 && p.before === p.after) &&
    report.network?.denied === 0 &&
    report.nativeScripts?.some((r) => r.phase === 'install' && r.returned === true) &&
    Number.isSafeInteger(accounting?.requests) &&
    accounting.requests > 0 &&
    accounting.requests <= 100 &&
    Number.isSafeInteger(accounting.providerCalls) &&
    accounting.providerCalls > 0 &&
    accounting.providerCalls <= 20 &&
    accounting.rejected === 0
  );
}

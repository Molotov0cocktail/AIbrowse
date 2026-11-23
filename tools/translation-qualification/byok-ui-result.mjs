import C from './byok-ui-contract.cjs';
export const qualificationScope = C.qualificationScope;
export const requiredChecks = Object.freeze([
  'ordinaryEntry',
  'providerConfigured',
  'originalInstalled',
  'prepareWithoutTranslation',
  'initial',
  'byokFirstPartySaved',
  'saved',
  'reopened',
  'deleted',
  'byokDeleted',
  'byokClosedReturn',
  'noNativeExtension',
]);
export const BYOK_UI_CHECKS = requiredChecks;
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const finite = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
function linkedEvidence(report) {
  const b = report.byok,
    old = b.reopened.oldId,
    current = b.reopened.newId,
    main = b.mainId;
  if (
    !integer(main) ||
    main === old ||
    main === current ||
    !finite(b.startedAtMs) ||
    b.optionOpenings.length !== 2 ||
    b.optionOpenings[0].optionsId !== old ||
    b.optionOpenings[1].optionsId !== current
  )
    return false;
  const plan = [
    ['openOptions', b.optionOpenings[0].popupId, '.footer-link-btn'],
    ['services', old, 'a[href="#services"]'],
    ['custom1', old, '.translation-service-item'],
    ['configureHidden', old],
    ['focusKey', main, 'label.ai-settings-field:has(.ai-settings-key)'],
    ['save', main, '.ai-settings-save'],
    ['return', main, '.workspace-page-back'],
    ['openOptions', b.optionOpenings[1].popupId, '.footer-link-btn'],
    ['services', current, 'a[href="#services"]'],
    ['custom1', current, '.translation-service-item'],
    ['deleteEntryHidden', current],
    ['deleteKey', main, '.ai-settings-remove-key'],
    ['return', main, '.workspace-page-back'],
    ['closeEntryHidden', current],
    ['return', main, '.workspace-page-back'],
  ];
  if (b.steps.length !== plan.length) return false;
  let lastIndex = -1,
    lastEnd = b.startedAtMs;
  for (let i = 0; i < plan.length; i++) {
    const [phase, owner, selector] = plan[i],
      step = b.steps[i];
    if (
      step.phase !== phase ||
      step.id !== owner ||
      !finite(step.atMs) ||
      step.atMs > b.elapsedMs ||
      (i && step.atMs < b.steps[i - 1].atMs)
    )
      return false;
    if (!selector) {
      if (step.hidden !== true || Object.hasOwn(step, 'clickIndex')) return false;
      lastEnd = b.startedAtMs + step.atMs;
      continue;
    }
    if (
      !integer(step.clickIndex) ||
      step.clickIndex <= lastIndex ||
      step.clickIndex < b.clicksStart ||
      step.clickIndex >= b.clicksEnd ||
      step.selector !== selector ||
      !finite(step.startedAtMs) ||
      !finite(step.finishedAtMs) ||
      step.startedAtMs < lastEnd ||
      step.finishedAtMs < step.startedAtMs ||
      step.finishedAtMs > b.startedAtMs + b.elapsedMs
    )
      return false;
    const click = report.clicks[step.clickIndex];
    if (
      click?.ownerId !== owner ||
      click.selector !== selector ||
      click.actual?.trusted !== true ||
      click.actual.expected !== true ||
      !finite(click.actual.receivedAtMs) ||
      click.actual.receivedAtMs < step.startedAtMs ||
      click.actual.receivedAtMs > step.finishedAtMs
    )
      return false;
    if (
      !Array.isArray(click.sends) ||
      !same(
        click.sends.map((s) => s.type),
        ['mouseMove', 'mouseDown', 'mouseUp'],
      )
    )
      return false;
    let end = step.startedAtMs;
    for (const send of click.sends) {
      if (
        ![send.atMs, send.returnedAtMs, send.deliveredAtMs].every(finite) ||
        send.atMs < end ||
        send.returnedAtMs < send.atMs ||
        send.deliveredAtMs < send.returnedAtMs ||
        send.deliveredAtMs > step.finishedAtMs ||
        send.before?.ready !== true ||
        send.after?.ready !== true
      )
        return false;
      end = send.deliveredAtMs;
    }
    lastIndex = step.clickIndex;
    lastEnd = step.finishedAtMs;
  }
  const samplePlan = [
    ['initial', old, 2, 0],
    ['firstPartyBefore', main, 3, 4],
    ['firstPartySaved', main, 5, 6],
    ['saved', old, 6, 7],
    ['reopened', current, 9, 1],
    ['firstPartyDeleted', main, 11, 12],
    ['deleted', current, 12, 2],
  ];
  if (b.samples.length !== samplePlan.length) return false;
  for (let i = 0; i < samplePlan.length; i++) {
    const [phase, owner, after, before] = samplePlan[i],
      row = b.samples[i],
      time = b.startedAtMs + row.atMs;
    const upper = ['initial', 'reopened', 'deleted'].includes(phase)
      ? b.nativeOpens[before].startedAtMs
      : b.steps[before].startedAtMs;
    if (
      row.phase !== phase ||
      row.id !== owner ||
      !finite(row.atMs) ||
      row.atMs > b.elapsedMs ||
      time < b.startedAtMs + b.steps[after].atMs ||
      time > upper ||
      (i && row.atMs < b.samples[i - 1].atMs)
    )
      return false;
  }
  if (!b.scans.every((row) => finite(row.atMs) && row.atMs <= b.elapsedMs)) return false;
  let previousRequestEnd = 0;
  for (let i = 0; i < 3; i++) {
    const o = b.nativeOpens[i],
      hidden = b.steps[[3, 10, 13][i]],
      preceding = b.steps[[2, 9, 12][i]],
      request = o.requests[0];
    if (
      o.id !== (i ? current : old) ||
      hidden.id !== o.id ||
      !integer(o.requestsStart) ||
      !integer(o.requestsEnd) ||
      o.requestsStart < previousRequestEnd ||
      o.requestsEnd <= o.requestsStart ||
      o.requestsEnd > report.byokRequests.length ||
      !finite(o.startedAtMs) ||
      !finite(o.finishedAtMs) ||
      o.startedAtMs < preceding.finishedAtMs ||
      o.finishedAtMs > b.startedAtMs + hidden.atMs ||
      o.finishedAtMs < o.startedAtMs
    )
      return false;
    previousRequestEnd = o.requestsEnd;
    let end = o.startedAtMs;
    for (let j = 0; j < 3; j++) {
      const send = o.sends[j];
      if (
        ![send.atMs, send.returnedAtMs, send.deliveredAtMs].every(finite) ||
        send.atMs < end ||
        send.returnedAtMs < send.atMs ||
        send.deliveredAtMs < send.returnedAtMs ||
        send.deliveredAtMs > o.finishedAtMs ||
        !integer(send.eventCountBefore)
      )
        return false;
      const next = o.sends[j + 1]?.eventCountBefore ?? o.events.length;
      if (!integer(next) || next <= send.eventCountBefore || next > o.events.length) return false;
      const events = o.events
        .slice(send.eventCountBefore, next)
        .filter(
          (e) =>
            e.type === send.type.toLowerCase() &&
            e.trusted === true &&
            e.expected === true &&
            e.clientX === o.point.x &&
            e.clientY === o.point.y &&
            finite(e.receivedAtMs) &&
            e.receivedAtMs >= send.atMs &&
            e.receivedAtMs <= send.deliveredAtMs,
        );
      if (events.length !== 1) return false;
      end = send.deliveredAtMs;
    }
    if (
      ![request.receivedAtMs, request.returnedAtMs].every(finite) ||
      request.receivedAtMs < o.sends[2].atMs ||
      request.returnedAtMs < request.receivedAtMs ||
      request.returnedAtMs > o.finishedAtMs
    )
      return false;
  }
  return true;
}
export function byokUiIssues(report, execution, stable, accounting) {
  const issues = [],
    expect = (value, name) => {
      if (!value) issues.push(name);
    };
  try {
    const b = report.byok;
    expect(linkedEvidence(report), 'linkedStepsAndReceipts');
    expect(
      report.completed === true &&
        report.willQuit === true &&
        report.error === null &&
        execution.exitCode === 0 &&
        execution.forced === false &&
        stable === true,
      'completion',
    );
    expect(
      requiredChecks.every((key) => report.checks?.[key] === true),
      'checks',
    );
    expect(
      b.qualificationScope === qualificationScope && b.elapsedMs > 0 && b.elapsedMs <= 180000,
      'scopeBudget',
    );
    expect(
      b.input.focused === true && b.input.inserted === true && b.input.trusted === true,
      'trustedSecretInput',
    );
    const phases = ['initial', 'saved', 'reopened', 'deleted'];
    const samples = phases.map((phase) => b.samples.filter((s) => s.phase === phase));
    expect(
      samples.every(
        (rows, i) =>
          rows.length === 1 &&
          rows[0].value.url === C.route &&
          rows[0].value.button === true &&
          rows[0].value.secretEditors === 0 &&
          rows[0].value.hasKey === (i !== 3) &&
          rows[0].atMs >= 0,
      ),
      'presenceSequence',
    );
    expect(
      samples.every((rows, i) => !i || rows[0].atMs > samples[i - 1][0].atMs),
      'chronology',
    );
    expect(
      b.reopened.oldId === samples[0][0].id &&
        b.reopened.newId === samples[2][0].id &&
        b.reopened.oldId !== b.reopened.newId &&
        b.reopened.oldDestroyed === true,
      'reopenIdentity',
    );
    const states = ['firstPartyBefore', 'firstPartySaved', 'firstPartyDeleted'].map(
      (p) => b.samples.find((s) => s.phase === p)?.value,
    );
    expect(
      states.every((s) => s.visible === true && s.empty === true && s.busy === false) &&
        states[1].notice === '已保存' &&
        states[1].hasKey === true &&
        states[2].hasKey === false &&
        states[2].notice === 'API Key 已删除' &&
        states.every((s) => s.url === states[0].url && s.model === states[0].model),
      'firstPartyStates',
    );
    const creds = [b.credentialBefore, b.credentialSaved, b.credentialDeleted];
    expect(
      creds.every(
        (c) => hash(c.sha256) && c.bytes > 0 && c.bytes <= 1048576 && c.plaintext === false,
      ) &&
        creds[0].sha256 !== creds[1].sha256 &&
        creds[1].sha256 !== creds[2].sha256 &&
        creds[0].providerPresent === true &&
        creds[1].providerPresent === true &&
        creds[2].providerPresent === false &&
        creds.every((c) => c.encryptionAvailable === true && c.schemaValid === true) &&
        creds[0].decryption === 'matched' &&
        creds[1].decryption === 'matched' &&
        creds[2].decryption === 'not-applicable',
      'dpapiFile',
    );
    expect(
      b.scans.length === 4 &&
        b.scans.every(
          (s, i) =>
            s.phase === phases[i] &&
            s.optionsId === samples[i][0].id &&
            s.bytes > 0 &&
            s.bytes <= 8388608 &&
            hash(s.sha256) &&
            s.fileLeak === false &&
            s.files.length > 0 &&
            s.files.every((f) => f.leak === false && hash(f.sha256)) &&
            s.fileBytes > 0 &&
            s.fileBytes <= 33554432 &&
            s.originalLeak === false &&
            s.pageLeak === false &&
            s.reportLeak === false &&
            s.logLeak === false &&
            s.sentinel === 'https://aibrowse-translation.invalid/text' &&
            s.preferences &&
            same(s.preferences, b.scans[0].preferences),
        ),
      'secretBoundaryAndPreferences',
    );
    expect(
      b.nativeOpens.length === 3 &&
        b.nativeOpens.every(
          (o, i) =>
            o.phase === ['configure', 'deleteEntry', 'closeEntry'][i] &&
            o.gatedFirstParty === true &&
            o.evidenceMode === 'native-delivery-plus-private-gate-effect' &&
            o.originalWorldClick.startsWith('NOT OBSERVED') &&
            o.firstPartyBefore.visible === false &&
            o.firstPartyAfter.visible === true &&
            o.originalVisibleBefore === true &&
            o.originalHiddenAfter === true &&
            o.routeBefore === C.route &&
            o.requests.length === 1 &&
            o.requests[0].senderId === o.id &&
            o.requests[0].frameUrl === C.route &&
            o.requests[0].mainFrame === true &&
            o.requests[0].returned === true &&
            same(
              o.requests,
              report.byokRequests
                .slice(o.requestsStart, o.requestsEnd)
                .filter((row) => row.method === 'byokOpen'),
            ) &&
            o.requests[0].ok === true &&
            o.requests[0].result === true &&
            o.requests[0].receivedAtMs >= o.sends[2].atMs &&
            o.requests[0].returnedAtMs >= o.requests[0].receivedAtMs &&
            o.before.hitCurrent === true &&
            o.before.same === true &&
            ['mousemove', 'mousedown', 'mouseup'].every((type) =>
              o.events.some((e) => e.type === type && e.trusted === true && e.expected === true),
            ) &&
            same(
              o.sends.map((s) => s.type),
              ['mouseMove', 'mouseDown', 'mouseUp'],
            ) &&
            o.sends.every(
              (s) =>
                s.deliveredAtMs >= s.returnedAtMs &&
                s.before.ready === true &&
                s.after.ready === true,
            ),
        ),
      'nativeOpening',
    );
    expect(
      b.steps.filter((s) => s.phase.endsWith('Hidden')).length === 3 &&
        b.steps.filter((s) => s.phase.endsWith('Hidden')).every((s) => s.hidden === true),
      'hideOriginal',
    );
    expect(
      b.steps
        .filter((s) => Number.isInteger(s.clickIndex))
        .every((s) => {
          const c = report.clicks[s.clickIndex];
          return c?.actual?.trusted === true && c.actual.expected === true;
        }) &&
        ['save', 'deleteKey', 'return', 'custom1'].every((p) => b.steps.some((s) => s.phase === p)),
      'ordinaryClicks',
    );
    expect(
      b.closedReturn.id === b.reopened.newId &&
        b.closedReturn.destroyed === true &&
        b.closedReturn.resurrected === false,
      'closedReturn',
    );
    expect(
      b.confirmation === 'harness-auto-response;非物理人工操作' &&
        b.dialogsAfter > b.dialogsBefore &&
        report.dialogs.slice(b.dialogsBefore, b.dialogsAfter).some((d) => d.selectedResponse === 1),
      'targetConfirmation',
    );
    expect(
      accounting.requests > 0 &&
        accounting.requests <= 100 &&
        accounting.providerCalls === 0 &&
        accounting.realProviderCalls === 0 &&
        accounting.rejected === 0 &&
        report.typedCalls.length === 0 &&
        report.network.provider === 0 &&
        report.network.denied === 0,
      'zeroProvider',
    );
    expect(
      report.networkAdmission?.version === 1 &&
        report.networkAdmission.sessions > 0 &&
        report.networkAdmission.unsupportedRegistrations === 0 &&
        report.networkAdmission.callbackFailures === 0 &&
        report.networkAdmission.productionDenials === 0,
      'networkAdmission',
    );
    expect(
      report.uiErrors.length === 0 &&
        report.pageErrors.length === 0 &&
        report.pausedErrors.length === 0 &&
        report.uiErrorsOverflow === false &&
        report.pageErrorsOverflow === false,
      'runtimeErrors',
    );
  } catch {
    issues.push('malformedEvidence');
  }
  return issues;
}
export const evaluateByokUi = (report, execution, stable, accounting) =>
  byokUiIssues(report, execution, stable, accounting).length === 0;

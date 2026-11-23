/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const ts = require('typescript');
const { performance } = require('node:perf_hooks');
const { attachReadOnlyTrace, waitForCondition } = require('./input-ui-diagnostic.cjs');
function locateHover(source, heldOnly = false) {
  const ast = ts.createSourceFile('loaded-hover.js', source, 99, true, 1);
  assert.equal(ast.parseDiagnostics.length, 0);
  const all = (root, predicate) => {
    const matches = [];
    function walk(n) {
      if (predicate(n)) matches.push(n);
      ts.forEachChild(n, walk);
    }
    walk(root);
    return matches;
  };
  const one = (root, predicate, label) => {
    const found = all(root, predicate);
    assert.equal(found.length, 1, '悬停接点不唯一:' + label);
    return found[0];
  };
  const fn = (name, root = ast) =>
    one(
      root,
      (n) => (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) && n.name?.text === name,
      name,
    );
  const q = fn('Qw'),
    y = fn('Y2'),
    f = fn('fE'),
    guard = fn('createClientHoverGuard');
  const afterGate = one(
    f,
    (n) =>
      ts.isIfStatement(n) &&
      all(
        n.expression,
        (part) => ts.isCallExpression(part) && part.expression.getText(ast) === 'gS',
      ).length === 1,
    'fE gS gate',
  );
  const afterGateTest = one(
    afterGate.expression,
    (n) =>
      ts.isBinaryExpression(n) &&
      n.left.getText(ast) === 'e.rule.pageType' &&
      ts.isStringLiteral(n.right) &&
      n.right.text === 'subtitleBuilder',
    'fE after gS',
  );
  const gateCall = one(
    afterGate.expression,
    (n) => ts.isCallExpression(n) && n.expression.getText(ast) === 'gS',
    'fE gS call',
  );
  assert(gateCall.end < afterGateTest.getStart(ast), '悬停初始化gS先后关系失效');
  const variable = (name) =>
    one(q, (n) => ts.isVariableDeclaration(n) && n.name.getText(ast) === name, name).initializer;
  const g = variable('g'),
    c = variable('c');
  const scopeCall = one(
    q,
    (n) => ts.isCallExpression(n) && n.expression.getText(ast) === 'Mi.setScope',
    'hover key scope',
  );
  const registered = one(
    q,
    (n) =>
      ts.isCallExpression(n) &&
      n.expression.getText(ast) === 'Gc.push' &&
      all(
        n,
        (part) => ts.isCallExpression(part) && part.expression.getText(ast) === 'Mi.deleteScope',
      ).length === 1,
    'registered hover cleanup',
  );
  assert(scopeCall.end < registered.getStart(ast), '悬停监听器scope登记顺序失效');
  const spans = {
    'fE-entry': f.body.statements[0],
    'fE-after-gS': afterGateTest,
    'fE-before-Y2': one(
      f,
      (n) => ts.isCallExpression(n) && n.expression.getText(ast) === 'Y2',
      'fE Y2 call',
    ),
    'Y2-entry': y.body.statements[0],
    initialize: y.body.statements[y.body.statements.length - 1],
    register: one(
      q,
      (n) => ts.isIfStatement(n) && n.expression.getText(ast).endsWith(',o'),
      'off gate',
    ),
    registered,
    key: g.body.statements[0],
    keyup: one(
      g,
      (n) => ts.isIfStatement(n) && n.expression.getText(ast).includes('p.type==="keyup"'),
      'keyup',
    ).thenStatement.statements[0],
    timer: c.body.statements[0],
    capture: one(
      guard,
      (n) => ts.isMethodDeclaration(n) && n.name.getText(ast) === 'capture',
      'capture',
    ).body.statements[2],
    observe: fn('observe', guard).body.statements[0],
    observed: one(
      guard,
      (n) => ts.isCallExpression(n) && n.expression.getText(ast) === 'events.set',
      'event capture storage',
    ),
  };
  if (heldOnly) {
    const track = one(
      guard,
      (n) => ts.isMethodDeclaration(n) && n.name.getText(ast) === 'trackLoading',
      'trackLoading',
    );
    const revoke = fn('revoke', guard);
    spans['loading-track'] = one(
      track,
      (n) => ts.isCallExpression(n) && n.expression.getText(ast) === 'ticket.loading.add',
      'loading registration',
    );
    spans['loading-remove'] = one(
      revoke,
      (n) =>
        ts.isCallExpression(n) &&
        n.expression.getText(ast) === 'apply' &&
        n.arguments[0]?.getText(ast) === 'removeChild',
      'exact loading removal',
    );
    spans['loading-after-remove'] = one(
      revoke,
      (n) => ts.isCallExpression(n) && n.expression.getText(ast) === 'ticket.loading.clear',
      'loading removal completed',
    );
    assert(
      spans['loading-remove'].end < spans['loading-after-remove'].getStart(ast),
      '悬停清理先后关系失效',
    );
  }
  return Object.fromEntries(
    Object.entries(spans).map(([kind, node]) => [
      kind,
      {
        start: node.getStart(ast),
        end: node.end,
        startLocation: ast.getLineAndCharacterOfPosition(node.getStart(ast)),
        endLocation: ast.getLineAndCharacterOfPosition(node.end),
      },
    ]),
  );
}
function expressions(kind) {
  if (kind.startsWith('loading-')) return loadingExpressions(kind);
  const context = `contextConfirmMouse:e.localConfig?.confirmSupportMouse===true,contextConfirmMouseSet:e.localConfig?.confirmSupportMouse!=null,simple:e.config.popupMode==='simple',rawSimple:e.config.rawUserConfig?.popupMode==='simple',pdf:e.rule.pageType==='pdfReader',subtitleBuilder:e.rule.pageType==='subtitleBuilder',ebookBuilder:e.rule.pageType==='ebookBuilder',sourceAuto:e.sourceLanguage==='auto',alt:e.rule.mouseHoverHoldKey==='Alt',wildcard:e.rule.mouseHoverHoldKey==='*'`;
  const values = {
    // fE's context local does not exist at entry; do not touch its temporal dead zone.
    'fE-entry': `({runtimeMouse:typeof RE==='undefined'?null:!!RE,touchPoints:navigator.maxTouchPoints})`,
    'fE-after-gS': `({${context}})`,
    'fE-before-Y2': `({${context}})`,
    'Y2-entry': `({${context}})`,
    initialize: `({generationCurrent:t===Ype,confirmMouse:n.confirmSupportMouse===true,confirmMouseSet:n.confirmSupportMouse!=null,runtimeMouse:typeof RE==='undefined'?null:!!RE,touchPoints:navigator.maxTouchPoints,sameStorageApi:tt===globalThis.immersiveTranslateBrowserAPI,${context}})`,
    register: `({off:o,automatic:s,alt:r.mouseHoverHoldKey==='Alt',wildcard:r.mouseHoverHoldKey==='*',timeout:a,simple:i.popupMode==='simple'})`,
    registered: `({off:o,automatic:s,alt:r.mouseHoverHoldKey==='Alt',wildcard:r.mouseHoverHoldKey==='*',timeout:a,simple:i.popupMode==='simple'})`,
    key: `({eventTime:p.timeStamp,trusted:p.isTrusted,keydown:p.type==='keydown',keyup:p.type==='keyup',alt:p.key==='Alt',altModifier:p.altKey===true,altCode:p.code==='AltLeft'||p.code==='AltRight',keyCode:p.keyCode,which:p.which,pressedCount:Ww.length,firstCode:Ww[0]??null})`,
    keyup: `({eventTime:p.timeStamp,trusted:p.isTrusted,pressedCount:Ww.length,firstCode:Ww[0]??null,keyCode:p.keyCode,which:p.which,alt:p.key==='Alt',timerPending:!!xl})`,
    timer: `({eventTime:p.timeStamp,trusted:p.isTrusted,keyup:p.type==='keyup',targetConnected:p.target?.isConnected===true,timerPending:!!xl})`,
    capture: `({eventTime:event.timeStamp,hasCapture:!!capture,epochCurrent:capture?.epoch===epoch,sequenceFresh:capture?.sequence>committedSequence,disposed,targetConnected:capture?.target?.isConnected===true,hasPointer:!!pointerTarget})`,
    observe: `({eventTime:event.timeStamp,trusted:event.isTrusted,mousemove:event.type==='mousemove',keydown:event.type==='keydown',keyup:event.type==='keyup',blur:event.type==='blur',pagehide:event.type==='pagehide',hasPointer:!!pointerTarget,pointerConnected:pointerTarget?.isConnected===true,disposed,epoch})`,
  };
  values.observed = `({eventTime:event.timeStamp,trusted:event.isTrusted,keydown:event.type==='keydown',keyup:event.type==='keyup',captureEpochCurrent:lastCapture?.epoch===epoch,captureTargetPointer:lastCapture?.target===pointerTarget,hasPointer:!!pointerTarget,disposed})`;
  assert(Object.hasOwn(values, kind));
  return { base: values[kind] };
}
function loadingExpressions(kind) {
  // Set reads use only a fresh iterator/native membership query under throwOnSideEffect.
  // No product function, DOM mutator, retained reference or page text is evaluated.
  // This fixture starts with exactly one original Text child. The next child is
  // inspected by object identity; a class name never establishes ownership.
  const inserted = 'ticket.element.childNodes[1]';
  const node = kind === 'loading-after-remove' ? 'ticket.loading.values().next().value' : 'node';
  const values = {
    'loading-track': `({stale:ticket.stale,currentTicket:ticket===current,loadingCount:ticket.loading.size,connected:node.isConnected,ownerSame:node.ownerDocument===doc,heldRoot:ticket.element.id==='hover-held',hover:context.usageScene==='mouse_hover',rootChildren:ticket.element.childNodes.length,tracked:ticket.loading.has(node),insertedSame:node===${inserted}})`,
    'loading-remove': `({stale:ticket.stale,currentTicket:ticket===current,loadingCount:ticket.loading.size,connected:node.isConnected,ownerSame:node.ownerDocument===doc,heldRoot:ticket.element.id==='hover-held',rootChildren:ticket.element.childNodes.length,tracked:ticket.loading.has(node),insertedPresent:!!${inserted},insertedSame:node===${inserted},containerSame:container===node.parentNode,parentIsRoot:container===ticket.element,firstElementSame:node===ticket.element.firstElementChild,lastChildSame:node===ticket.element.lastChild})`,
    'loading-after-remove': `({stale:ticket.stale,currentTicket:ticket===current,loadingCount:ticket.loading.size,connected:${node}?.isConnected===true,ownerSame:${node}?.ownerDocument===doc,heldRoot:ticket.element.id==='hover-held',rootChildren:ticket.element.childNodes.length,insertedPresent:!!${inserted},insertedSame:${node}===${inserted},insertedConnected:${inserted}?.isConnected===true,parentPresent:!!${node}?.parentNode})`,
  };
  assert(Object.hasOwn(values, kind));
  return { base: values[kind] };
}
// Do not spend the finite pause allowance on a module instance that has retired.
const currentLife = `typeof __aibrowseLife!=='undefined'&&typeof __aibrowseSharedState!=='undefined'&&__aibrowseSharedState!==null&&__aibrowseLife===__aibrowseSharedState.life`;
const allowance = {
  'fE-entry': 4,
  'fE-after-gS': 4,
  'fE-before-Y2': 4,
  'Y2-entry': 6,
  initialize: 6,
  register: 1,
  registered: 2,
  key: 2,
  keyup: 1,
  timer: 1,
  capture: 2,
  observe: 3,
  observed: 2,
};
const loadingAllowance = { 'loading-track': 2, 'loading-remove': 2, 'loading-after-remove': 2 };
const attachHoverTraceRaw = (page, report, persist) => {
  const heldOnly = report.mode === 'HOVER_HELD_ONLY';
  const selectedAllowance = heldOnly ? { ...allowance, ...loadingAllowance } : allowance;
  return attachReadOnlyTrace(page, report, persist, {
    key: 'hoverTrace',
    scope: heldOnly
      ? 'read-only-hover-held-loading-identity; diagnostic only'
      : 'read-only-hover-initialization-registration-keys-capture',
    // 38 base pauses plus six held observations; allow two in-flight cleanup arrivals.
    limit: heldOnly ? 46 : 40,
    locate: (source) => locateHover(source, heldOnly),
    expressions,
    allowance: selectedAllowance,
    frames: [
      'fE',
      'R9e',
      'nor',
      'Y2',
      'ki',
      'Ii',
      'Qw',
      'g',
      'c',
      'observe',
      'capture',
      'T1',
      'trackLoading',
      'revoke',
      'retire',
      'o2',
      'zp',
    ],
    conditions: {
      ...Object.fromEntries(Object.keys(selectedAllowance).map((kind) => [kind, currentLife])),
      // Empty initialization retirements must not consume the two causal observations.
      ...(heldOnly
        ? Object.fromEntries(
            ['loading-remove', 'loading-after-remove'].map((kind) => [
              kind,
              `(${currentLife})&&ticket.loading.size>0`,
            ]),
          )
        : {}),
      observe: `(${currentLife})&&(event.type==='keydown'||event.type==='keyup'||event.type==='blur')`,
      observed: `(${currentLife})&&(event.type==='keydown'||event.type==='keyup')`,
    },
  });
};
async function attachHoverTrace(page, report, persist) {
  const state = (report.hoverDebugger = {
    active: false,
    pauses: 0,
    resumes: 0,
    lastPauseAtMs: null,
    lastResumeAtMs: null,
    history: [],
    truncated: false,
  });
  const listen = (_event, method) => {
    if (method !== 'Debugger.paused' && method !== 'Debugger.resumed') return;
    const atMs = performance.now();
    state.active = method === 'Debugger.paused';
    if (state.active) {
      state.pauses++;
      state.lastPauseAtMs = atMs;
    } else {
      state.resumes++;
      state.lastResumeAtMs = atMs;
    }
    if (state.history.length < (report.mode === 'HOVER_HELD_ONLY' ? 94 : 82))
      state.history.push({
        paused: state.active,
        atMs,
        pauses: state.pauses,
        resumes: state.resumes,
      });
    else state.truncated = true;
    persist();
  };
  page.debugger.on('message', listen);
  try {
    const dispose = await attachHoverTraceRaw(page, report, persist);
    return async () => {
      try {
        await dispose();
      } finally {
        page.debugger.removeListener('message', listen);
      }
    };
  } catch (error) {
    page.debugger.removeListener('message', listen);
    throw error;
  }
}
function hoverReadiness(report) {
  const trace = report.hoverTrace,
    state = report.hoverDebugger;
  const rows = trace?.pauses ?? [];
  const registeredIndex = rows.findLastIndex(
    (row) =>
      row.kind === 'registered' &&
      row.lifecycle?.values?.lifeCurrent === true &&
      row.base?.values?.off === false &&
      row.base?.values?.alt === true,
  );
  const latestInit = rows.findLastIndex((row) =>
    ['fE-entry', 'Y2-entry', 'initialize'].includes(row.kind),
  );
  const initialized = rows.slice(0, registeredIndex).findLast((row) => row.kind === 'initialize');
  const ready =
    registeredIndex > latestInit &&
    initialized?.base?.values?.confirmMouse === true &&
    initialized?.lifecycle?.values?.lifeCurrent === true &&
    state?.active === false &&
    state.pauses === state.resumes &&
    state.pauses === trace.totalOwnedPauses &&
    !state.truncated &&
    trace.totalOwnedPauses === trace.resumed &&
    !trace.cleanupUnproven &&
    !trace.unownedPauses;
  return {
    ready: !!ready,
    atMs: performance.now(),
    registeredAtMs: rows[registeredIndex]?.observedAtMs ?? null,
    registeredIndex,
    paused: state?.active ?? null,
    owned: trace?.totalOwnedPauses ?? null,
    resumed: trace?.resumed ?? null,
    debuggerPauses: state?.pauses ?? null,
    debuggerResumes: state?.resumes ?? null,
    lastResumeAtMs: state?.lastResumeAtMs ?? null,
  };
}
async function waitForHoverBarrier(page, report, label, timeoutMs = 4000) {
  return waitForCondition(
    label,
    async () => {
      const before = hoverReadiness(report);
      if (!before.ready) return false;
      // This read runs after Qw's synchronous registration stack returns. Never call a product method.
      await page.executeJavaScript('document.readyState');
      const after = hoverReadiness(report);
      return after.ready &&
        before.owned === after.owned &&
        before.debuggerPauses === after.debuggerPauses &&
        before.registeredIndex === after.registeredIndex
        ? after
        : false;
    },
    timeoutMs,
    20,
  );
}
async function sendHoverEvent(page, event) {
  if (event.type === 'mouseMove') {
    assert(Number.isFinite(event.x) && Number.isFinite(event.y), '悬停鼠标坐标无效');
    await page.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: event.x,
      y: event.y,
      button: 'none',
    });
    return;
  }
  assert(
    (event.type === 'keyDown' || event.type === 'keyUp') && event.keyCode === 'Alt',
    '悬停输入不在固定白名单',
  );
  const down = event.type === 'keyDown';
  // The local platform comparison established trusted Alt events with the correct modifier bit.
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {
    type: down ? 'rawKeyDown' : 'keyUp',
    key: 'Alt',
    code: 'AltLeft',
    windowsVirtualKeyCode: 18,
    nativeVirtualKeyCode: 18,
    modifiers: down ? 1 : 0,
  });
}
function evaluateDiagnostic(report, execution, stable, accounting) {
  const trace = report?.hoverTrace ?? report?.inputTrace;
  return (
    report?.mode === 'DIAGNOSTIC_ONLY' &&
    report.diagnosticComplete === true &&
    !report.error &&
    Array.isArray(report.clicks) &&
    report.clicks.length > 0 &&
    report.clicks.every(
      (item) => item.cleanup?.cleanup?.removed === 11 || item.cleanup?.destroyed === true,
    ) &&
    (!report.hoverTrace ||
      (report.hoverDiagnosticCleanup?.removed === 11 &&
        report.hoverDebugger?.active === false &&
        report.hoverDebugger.pauses === report.hoverDebugger.resumes &&
        report.hoverDebugger.pauses === trace.totalOwnedPauses &&
        !report.hoverDebugger.truncated)) &&
    report.willQuit === true &&
    execution?.exitCode === 0 &&
    !execution.forced &&
    stable === true &&
    accounting.requests <= 100 &&
    accounting.providerCalls <= 20 &&
    accounting.rejected === 0 &&
    trace?.sourceSha256 != null &&
    /^[a-f0-9]{64}$/.test(trace.sourceSha256) &&
    trace.totalOwnedPauses === trace.resumed &&
    !trace.cleanupUnproven &&
    trace.pauses.length <= trace.limit
  );
}
function evaluateHeldDiagnostic(report, execution, stable, accounting) {
  const trace = report?.hoverTrace,
    state = report?.hoverDebugger;
  const phases = ['before-cancel', 'after-cancel', 'after-late-release'];
  const heldBatch = (batch) =>
    batch?.targetLanguage === 'zh-CN' &&
    batch.paragraphs?.length === 1 &&
    batch.paragraphs[0].text === 'Hold old synthetic sentence.';
  return (
    report?.mode === 'HOVER_HELD_ONLY' &&
    report.completed === false &&
    report.diagnosticComplete === true &&
    !report.error &&
    report.willQuit === true &&
    execution?.exitCode === 0 &&
    execution.forced === false &&
    stable === true &&
    [
      'ordinaryEntry',
      'providerConfigured',
      'originalInstalled',
      'prepareWithoutTranslation',
      'originalMouseMode',
      'hoverTrustedTrigger',
      'noNativeExtension',
    ].every((key) => report.checks?.[key] === true) &&
    ['hoverNoLateWrite', 'hoverLoadingCleaned'].every(
      (key) => typeof report.checks?.[key] === 'boolean',
    ) &&
    report.network?.denied === 0 &&
    Array.isArray(report.clicks) &&
    report.clicks.length > 0 &&
    report.clicks.every(
      (item) => item.cleanup?.cleanup?.removed === 11 || item.cleanup?.destroyed === true,
    ) &&
    report.hoverHeldCleanup?.removed === 3 &&
    report.hoverHeldDom?.length === 3 &&
    phases.every(
      (phase, index) =>
        report.hoverHeldDom[index]?.phase === phase && report.hoverHeldDom[index].value != null,
    ) &&
    report.hoverHeldDiagnostic?.heldIndex === 0 &&
    report.hoverHeldDiagnostic.finalReadiness?.ready === true &&
    report.hoverSends?.length === 5 &&
    report.hoverSends.every(
      (send) =>
        send.before?.ready === true && send.after?.ready === true && send.transport === 'cdp',
    ) &&
    report.typedCalls?.length === 1 &&
    heldBatch(report.typedCalls[0]) &&
    !report.typedCalls[0].inputOperation &&
    typeof report.typedCalls[0].hoverOperation?.operationId === 'string' &&
    Number.isSafeInteger(report.typedCalls[0].hoverOperation.generation) &&
    report.typedCalls[0].hoverOperation.generation > 0 &&
    accounting?.requests > 0 &&
    accounting.requests <= 100 &&
    accounting.providerCalls === 1 &&
    accounting.rejected === 0 &&
    accounting.batches?.length === 1 &&
    heldBatch(accounting.batches[0]) &&
    accounting.aborted?.length === 1 &&
    accounting.aborted[0] === 0 &&
    accounting.released?.length === 1 &&
    accounting.released[0] === 0 &&
    /^[a-f0-9]{64}$/.test(trace?.sourceSha256 ?? '') &&
    trace.limit === 46 &&
    trace.points?.length === 16 &&
    Object.keys(loadingAllowance).every(
      (kind) => trace.points.filter((point) => point.kind === kind).length === 1,
    ) &&
    trace.errors?.length === 0 &&
    !trace.cleanupUnproven &&
    !trace.unownedPauses &&
    trace.totalOwnedPauses === trace.resumed &&
    trace.pauses.length === trace.totalOwnedPauses &&
    trace.totalOwnedPauses <= 46 &&
    state?.active === false &&
    state.pauses === state.resumes &&
    state.pauses === trace.totalOwnedPauses &&
    !state.truncated
  );
}
module.exports = {
  locateHover,
  expressions,
  attachHoverTrace,
  hoverReadiness,
  waitForHoverBarrier,
  sendHoverEvent,
  evaluateDiagnostic,
  evaluateHeldDiagnostic,
};

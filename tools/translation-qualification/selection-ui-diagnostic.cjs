/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout, clearTimeout } = require('node:timers');
const ts = require('typescript');
const { ORIGINAL_SHA, firstCodeOwner } = require('./input-ui-diagnostic.cjs');

const LIMIT = 12;
const currentLife = `typeof __aibrowseLife!=='undefined'&&typeof __aibrowseSharedState!=='undefined'&&__aibrowseSharedState!==null&&__aibrowseLife===__aibrowseSharedState.life`;
const sha = (value) => createHash('sha256').update(value).digest('hex');
class SelectionPreparationError extends Error {
  constructor(pointKind) {
    super('划词只读诊断定位失败');
    this.prepareStage = 'locate';
    this.pointKind = pointKind;
    this.errorKind = 'non-unique';
  }
}
const locatorKinds = Object.freeze({
  createClientSelectionGuard: 'guard',
  control: 'control-entry',
  retireIcon: 'retireIcon-entry',
  claim: 'claim-entry',
  open: 'open-after-claim',
  w1: 'original-w1',
  uF: 'original-uF',
  tT: 'original-tT',
  retire: 'retire',
  'control snapshot': 'control-entry',
  'control arm': 'control-arm',
  'icon activation': 'retireIcon-entry',
  'retireIcon mutation gate': 'retireIcon-postclose',
  'original parent capture': 'retireIcon-preclose',
  'successful handoff': 'retireIcon-success',
  'open selected snapshot': 'open-after-claim',
  'valid state refusal': 'valid-refused-state',
  'valid identity refusal': 'valid-refused-node',
  'valid source refusal': 'valid-refused-source',
  'guard validator call': 'guard-validator',
});
function preparationErrorKind(value) {
  if (value instanceof SelectionPreparationError) return value.errorKind;
  if (value?.code === 'ERR_ASSERTION') return 'assertion';
  if (value instanceof TypeError) return 'type-error';
  if (value instanceof SyntaxError) return 'syntax-error';
  return 'tool-error';
}
function locateSelection(source) {
  const ast = ts.createSourceFile('actual-private-selection.js', source, 99, true, 1);
  assert.equal(ast.parseDiagnostics.length, 0, '实际划词脚本不可解析');
  const all = (root, accept) => {
    const result = [];
    const walk = (node) => {
      if (accept(node)) result.push(node);
      ts.forEachChild(node, walk);
    };
    walk(root);
    return result;
  };
  const one = (root, accept, label) => {
    const found = all(root, accept);
    if (found.length !== 1)
      throw new SelectionPreparationError(
        Object.hasOwn(locatorKinds, label) ? locatorKinds[label] : 'guard-validator',
      );
    return found[0];
  };
  const fn = (name, root = ast) =>
    one(
      root,
      (node) =>
        (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
        node.name?.text === name,
      name,
    );
  const guard = fn('createClientSelectionGuard');
  const method = (name) =>
    one(guard, (node) => ts.isMethodDeclaration(node) && node.name.getText(ast) === name, name);
  const control = method('control'),
    retireIcon = method('retireIcon');
  const validCall = one(
    method('claim'),
    (node) =>
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.arguments[0]?.getText(ast) === 'selections.get(selection)',
    'guard validator call',
  );
  const validName = validCall.expression.text,
    valid = fn(validName, guard);
  const controlSnapshot = one(
    control,
    (node) =>
      ts.isVariableDeclaration(node) &&
      node.initializer?.getText(ast) === 'selections.get(selection)',
    'control snapshot',
  ).name.getText(ast);
  const controlArm = one(
    control,
    (node) =>
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      node.left.getText(ast) === 'controlActivation' &&
      ts.isIdentifier(node.right),
    'control arm',
  );
  const iconActivation = one(
    retireIcon,
    (node) =>
      ts.isVariableDeclaration(node) && node.initializer?.getText(ast) === 'controlActivation',
    'icon activation',
  ).name.getText(ast);
  const validSnapshot = valid.parameters[0].name.getText(ast);
  const refused = one(
    retireIcon,
    (node) =>
      ts.isIfStatement(node) && node.expression.getText(ast).includes('records.length !== 1'),
    'retireIcon mutation gate',
  );
  const points = {
    'control-entry': control.body.statements[0],
    'control-arm': controlArm,
    'retireIcon-entry': retireIcon.body.statements[0],
    'retireIcon-preclose': one(
      retireIcon,
      (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'originalParent',
      'original parent capture',
    ),
    'original-w1': fn('w1').body.statements[0],
    'retireIcon-postclose': refused.expression,
    'retireIcon-refused': refused.thenStatement.statements[0],
    'retireIcon-success': one(
      retireIcon,
      (node) =>
        ts.isReturnStatement(node) &&
        node.expression?.getText(ast) === validName + '(root.snapshot)',
      'successful handoff',
    ),
    'original-uF': fn('uF').body.statements[0],
    'original-tT': fn('tT').body.statements[0],
    'claim-entry': method('claim').body.statements[0],
    'open-after-claim': one(
      method('open'),
      (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'selected',
      'open selected snapshot',
    ),
    'valid-refused-state': one(
      valid,
      (node) =>
        ts.isIfStatement(node) &&
        node.expression.getText(ast).includes(validSnapshot + '.epoch !== epoch'),
      'valid state refusal',
    ).thenStatement,
    'valid-refused-node': one(
      valid,
      (node) =>
        ts.isIfStatement(node) &&
        node.expression.getText(ast).includes('topologyParent(node) !== state.parent'),
      'valid identity refusal',
    ).thenStatement,
    'valid-refused-source': one(
      valid,
      (node) =>
        ts.isIfStatement(node) && node.expression.getText(ast).includes('original.excluded'),
      'valid source refusal',
    ).thenStatement,
    retire: fn('retire', guard).body.statements[0],
  };
  return Object.fromEntries(
    Object.entries(points).map(([kind, node]) => [
      kind,
      {
        start: node.getStart(ast),
        end: node.end,
        validFunctionName: validName,
        bindings: kind.startsWith('control-')
          ? {
              event: control.parameters[0].name.getText(ast),
              snapshot: controlSnapshot,
              activation: controlArm.right.getText(ast),
            }
          : kind.startsWith('retireIcon-')
            ? { activation: iconActivation }
            : kind.startsWith('valid-')
              ? { snapshot: validSnapshot }
              : {},
        startLocation: ast.getLineAndCharacterOfPosition(node.getStart(ast)),
        endLocation: ast.getLineAndCharacterOfPosition(node.end),
      },
    ]),
  );
}

function selectionExpressions(kind, bindings = {}) {
  const records = `({mutationCount:records.length,mutationOverBudget:records.length>20000,resultUndefined:result===undefined,rootStale:root.stale,hostConnected:root.host.isConnected,nodeConnected:root.node.isConnected,expectedParent:removed?.target===originalParent,expectedHost:removed?.removedNodes?.[0]===root.host,firstChildList:removed?.type==='childList',firstCharacterData:removed?.type==='characterData',firstNoAdded:removed?.addedNodes?.length===0,firstRemovedOne:removed?.removedNodes?.length===1,secondChildList:records[1]?.type==='childList',secondCharacterData:records[1]?.type==='characterData',thirdChildList:records[2]?.type==='childList',thirdCharacterData:records[2]?.type==='characterData',fourthChildList:records[3]?.type==='childList',fourthCharacterData:records[3]?.type==='characterData',snapshotStale:root.snapshot.stale,epochSame:root.snapshot.epoch===epoch})`;
  const values = {
    'control-entry': `({trusted:event.isTrusted,click:event.type==='click',mouseover:event.type==='mouseover',hasSnapshot:selections.has(selection),hasRoot:controlRoots.has(selection),rootStale:controlRoots.get(selection)?.stale===true,snapshotStale:selections.get(selection)?.stale===true,epochSame:selections.get(selection)?.epoch===epoch,disposed})`,
    'control-arm': `({hasRoot:!!root,rootStale:root.stale,selectionSame:activation.selection===selection,rootSame:activation.root===root,permit:permits.has(snapshot),hostConnected:root.host.isConnected,nodeConnected:root.node.isConnected,topologyCount:root.topology.size})`,
    'retireIcon-entry': `({hasActivation:!!controlActivation,activationSelection:controlActivation?.selection===selection,hasRoot:controlRoots.has(selection),snapshotStale:selections.get(selection)?.stale===true,epochSame:selections.get(selection)?.epoch===epoch,disposed})`,
    'retireIcon-preclose': `({hasActivation:!!activation,rootSame:activation?.root===root,selectionSame:activation?.selection===selection,permit:permits.has(root.snapshot),rootStale:root.stale,hostConnected:root.host.isConnected,nodeConnected:root.node.isConnected,topologyCount:root.topology.size,snapshotStale:root.snapshot.stale,epochSame:root.snapshot.epoch===epoch})`,
    'original-w1': '({originalCloseReached:true})',
    'retireIcon-postclose': records,
    'retireIcon-refused': records,
    'retireIcon-success': `({rootRegistered:ownedRoots.has(root.node),controlRegistered:controls.has(root.node),selectionRegistered:controlRoots.has(selection),snapshotStale:root.snapshot.stale,epochSame:root.snapshot.epoch===epoch})`,
    'original-uF': '({originalOpenReached:true})',
    'original-tT': `({hasRange:!!e.range,hasSelectionText:typeof e.text==='string',targetConfigured:typeof t.targetLanguage==='string'&&t.targetLanguage!=='auto'})`,
    'claim-entry': `({hasSnapshot:selections.has(selection),hasPending:!!pending,pendingStale:pending?.stale===true,snapshotStale:selections.get(selection)?.stale===true,epochSame:selections.get(selection)?.epoch===epoch,disposed})`,
    'open-after-claim': `({claimPassed:true,snapshotPresent:selections.has(selection),snapshotStale:selections.get(selection)?.stale===true,epochSame:selections.get(selection)?.epoch===epoch})`,
    'valid-refused-state': `({disposed,snapshotStale:snapshot.stale,epochSame:snapshot.epoch===epoch})`,
    'valid-refused-node': `({ownerSame:node.ownerDocument===doc,connected:node.isConnected,parentSame:(node.parentNode??node.host??null)===state.parent,textSame:node.nodeValue===state.text,snapshotStale:snapshot.stale,epochSame:snapshot.epoch===epoch})`,
    'valid-refused-source': `({excluded:original.excluded,replacement:original.replacement,textSame:state.text===null||original.text===state.text})`,
    retire: `({hasPending:!!pending,pendingStale:pending?.stale===true,hasCurrent:!!current,currentStale:current?.stale===true,hasControlActivation:!!controlActivation,disposed})`,
  };
  assert(Object.hasOwn(values, kind), '未知划词诊断接点');
  for (const name of Object.values(bindings))
    assert(/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name), '划词观测局部绑定无效');
  return values[kind].replace(
    /(?<![.$\w])(?:event|snapshot|activation)\b(?!\s*:)/g,
    (name) => bindings[name] ?? name,
  );
}
function safeSelectionValues(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,48}$/.test(key)) continue;
    if (
      item === null ||
      typeof item === 'boolean' ||
      (Number.isSafeInteger(item) && item >= 0 && item <= 20000)
    )
      result[key] = item;
  }
  return result;
}

async function attachSelectionTrace(page, report, persist, onState = () => {}) {
  assert.equal(report.inputTraceOriginalSha256, ORIGINAL_SHA, '划词原资产摘要缺失');
  const expected = firstCodeOwner(report, page.id);
  const trace = (report.selectionTrace = {
    scope: 'selection-first-failure-readonly',
    diagnosticOnly: true,
    limit: LIMIT,
    originalSha256: ORIGINAL_SHA,
    expectedSourceSha256: expected,
    expectedWorld: 2417,
    points: [],
    pauses: [],
    history: [],
    errors: [],
    totalPauses: 0,
    ownedPauses: 0,
    unownedPauses: 0,
    resumeCommands: 0,
    actualResumes: 0,
    paused: false,
    cleanupComplete: false,
    sourceSha256: null,
    preparation: { prepareStage: 'script-match', pointKind: null },
    clock: 'main performance.now; bounded debugger overhead included',
  });
  onState(trace);
  const points = new Map(),
    pending = new Set(),
    occupied = new Set();
  let selected = false,
    disabled = false,
    disposed = false,
    resolveReady,
    rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const timeout = setTimeout(() => {
    error('prepareTimeout', { ...trace.preparation, errorKind: 'timeout' });
    rejectReady(Error('划词当前私有脚本诊断准备超时'));
  }, 10000);
  const error = (stage, details = {}) => {
    if (trace.errors.length < 16) trace.errors.push({ stage, failed: true, ...details });
  };
  async function removeOne(id) {
    try {
      await page.debugger.sendCommand('Debugger.removeBreakpoint', { breakpointId: id });
      points.delete(id);
    } catch {
      error('removeBreakpoint');
    }
  }
  async function removeAll() {
    disabled = true;
    for (const id of [...points.keys()]) await removeOne(id);
    if (points.size) {
      try {
        await page.debugger.sendCommand('Debugger.disable');
        points.clear();
      } catch {
        error('disable');
      }
    }
  }
  async function observePause(params) {
    trace.totalPauses++;
    trace.paused = true;
    const atMs = performance.now();
    if (trace.history.length < 26) trace.history.push({ paused: true, atMs });
    else trace.historyTruncated = true;
    const hits = (params.hitBreakpoints ?? []).filter((id) => points.has(id)),
      frame = params.callFrames?.[0];
    const owned = hits.length > 0 && frame?.location.scriptId === trace.scriptId;
    try {
      if (!owned) {
        trace.unownedPauses++;
        error('unownedPause');
        return;
      }
      trace.ownedPauses++;
      if (trace.totalPauses > LIMIT || disabled) {
        trace.budgetExceeded = true;
        return;
      }
      const { kind, bindings } = points.get(hits[0]);
      const row = {
        kind,
        atMs,
        location: frame.location,
        values: null,
        expressionRejected: false,
        stack: (params.callFrames ?? [])
          .slice(0, 6)
          .map((entry) =>
            entry.location.scriptId === trace.scriptId &&
            entry.functionName === trace.validFunctionName
              ? 'valid'
              : entry.location.scriptId === trace.scriptId &&
                  [
                    'control',
                    'retireIcon',
                    'claim',
                    'open',
                    'valid',
                    'retire',
                    'w1',
                    'uF',
                    'tT',
                    'f',
                    'event',
                    'mutations',
                    'checked',
                  ].includes(entry.functionName)
                ? entry.functionName
                : '<other>',
          ),
      };
      trace.pauses.push(row);
      try {
        const value = await page.debugger.sendCommand('Debugger.evaluateOnCallFrame', {
          callFrameId: frame.callFrameId,
          expression: selectionExpressions(kind, bindings),
          returnByValue: true,
          silent: true,
          throwOnSideEffect: true,
        });
        row.expressionRejected = !!value.exceptionDetails;
        row.values = value.exceptionDetails ? null : safeSelectionValues(value.result?.value);
      } catch {
        row.expressionRejected = true;
      }
      for (const id of hits) await removeOne(id);
    } catch {
      error('pauseObservation');
    } finally {
      if (trace.totalPauses >= LIMIT || !owned) {
        trace.budgetReached = trace.totalPauses >= LIMIT;
        await removeAll();
      }
      try {
        await page.debugger.sendCommand('Debugger.resume');
        trace.resumeCommands++;
      } catch {
        error('resumeCommand');
      }
      if (disabled) {
        try {
          await page.debugger.sendCommand('Debugger.disable');
          trace.domainDisabled = true;
        } catch {
          error('budgetDisable');
        }
      }
      persist();
    }
  }
  async function parsed(params) {
    if (selected || disabled || params.executionContextAuxData?.isDefault !== false) return;
    trace.preparation = { prepareStage: 'read-script', pointKind: null };
    const reply = await page.debugger.sendCommand('Debugger.getScriptSource', {
      scriptId: params.scriptId,
    });
    if (selected || disabled || sha(reply.scriptSource) !== expected) return;
    selected = true;
    trace.sourceSha256 = sha(reply.scriptSource);
    trace.scriptId = params.scriptId;
    trace.executionContextId = params.executionContextId ?? null;
    trace.nonDefaultContext = true;
    trace.preparation = { prepareStage: 'locate', pointKind: null };
    const spans = locateSelection(reply.scriptSource);
    trace.validFunctionName = spans['control-entry'].validFunctionName;
    for (const [kind, span] of Object.entries(spans)) {
      const start = {
          scriptId: params.scriptId,
          lineNumber: span.startLocation.line,
          columnNumber: span.startLocation.character,
        },
        end = {
          scriptId: params.scriptId,
          lineNumber: span.endLocation.line,
          columnNumber: span.endLocation.character,
        };
      trace.preparation = { prepareStage: 'possible-breakpoints', pointKind: kind };
      const options = await page.debugger.sendCommand('Debugger.getPossibleBreakpoints', {
        start,
        end,
      });
      const location = options.locations?.[0];
      assert(location && location.scriptId === params.scriptId, '划词接点没有实际暂停位置');
      const position = location.lineNumber * 1e8 + location.columnNumber;
      assert(
        position >= start.lineNumber * 1e8 + start.columnNumber &&
          position < end.lineNumber * 1e8 + end.columnNumber &&
          !occupied.has(position),
        '划词暂停位置越界或重合',
      );
      occupied.add(position);
      trace.preparation = { prepareStage: 'install-breakpoint', pointKind: kind };
      const installed = await page.debugger.sendCommand('Debugger.setBreakpoint', {
        location,
        condition: currentLife,
      });
      points.set(installed.breakpointId, { kind, bindings: span.bindings });
      trace.preparation = { prepareStage: 'verify-breakpoint', pointKind: kind };
      assert(
        installed.actualLocation?.scriptId === location.scriptId &&
          installed.actualLocation.lineNumber === location.lineNumber &&
          installed.actualLocation.columnNumber === location.columnNumber,
        '划词断点实际位置漂移',
      );
      trace.points.push({ kind, start, end, actual: installed.actualLocation });
    }
    clearTimeout(timeout);
    trace.preparation = { prepareStage: 'ready', pointKind: null };
    persist();
    resolveReady();
  }
  const listen = (_event, method, params) => {
    if (method === 'Debugger.resumed') {
      trace.actualResumes++;
      trace.paused = false;
      if (trace.history.length < 26) trace.history.push({ paused: false, atMs: performance.now() });
      else trace.historyTruncated = true;
      persist();
      return;
    }
    const task =
      method === 'Debugger.paused'
        ? observePause(params)
        : method === 'Debugger.scriptParsed'
          ? parsed(params)
          : null;
    if (!task) return;
    pending.add(task);
    void task
      .catch((failure) => {
        error('listener', {
          prepareStage:
            failure instanceof SelectionPreparationError
              ? failure.prepareStage
              : trace.preparation.prepareStage,
          pointKind:
            failure instanceof SelectionPreparationError
              ? failure.pointKind
              : trace.preparation.pointKind,
          errorKind: preparationErrorKind(failure),
        });
        rejectReady(Error('划词只读诊断接点准备失败'));
        persist();
      })
      .finally(() => pending.delete(task));
  };
  page.debugger.on('message', listen);
  try {
    await page.debugger.sendCommand('Debugger.enable');
    await ready;
  } catch (failure) {
    clearTimeout(timeout);
    await removeAll();
    await Promise.allSettled([...pending]);
    page.debugger.removeListener('message', listen);
    persist();
    throw failure;
  }
  return async () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timeout);
    await removeAll();
    await Promise.allSettled([...pending]);
    try {
      if (!trace.domainDisabled) await page.debugger.sendCommand('Debugger.disable');
    } catch {
      error('finalDisable');
    }
    trace.cleanupComplete = points.size === 0 && !trace.paused && !trace.historyTruncated;
    page.debugger.removeListener('message', listen);
    persist();
  };
}

function firstObservedGate(trace) {
  const kinds = new Set(trace?.pauses?.map((row) => row.kind));
  if (trace?.unownedPauses) return 'unknown-pause';
  if (trace?.budgetExceeded || trace?.budgetReached) return 'pause-budget-censored';
  for (const kind of [
    'valid-refused-state',
    'valid-refused-node',
    'valid-refused-source',
    'retireIcon-refused',
  ])
    if (kinds.has(kind)) return kind;
  if (!kinds.has('control-entry')) return 'original-handler-not-observed';
  if (!kinds.has('control-arm')) return 'control-not-armed';
  if (!kinds.has('retireIcon-preclose')) return 'retireIcon-precondition-not-passed';
  if (!kinds.has('retireIcon-success')) return 'retireIcon-success-not-observed';
  if (!kinds.has('original-tT')) return 'original-open-not-observed';
  if (!kinds.has('open-after-claim')) return 'open-claim-not-passed';
  return 'open-claim-passed';
}

function evaluateSelectionDiagnostic(report, execution, stable, accounting) {
  const trace = report?.selectionTrace,
    delivery = report?.selectionDelivery;
  if (
    report?.mode !== 'DIAGNOSTIC_ONLY' ||
    report.selectionStage !== 'positive' ||
    report.selectionDiagnosticCompleted !== true ||
    report.completed !== true ||
    report.willQuit !== true ||
    report.error !== null ||
    execution?.exitCode !== 0 ||
    execution.forced !== false ||
    !stable ||
    !trace ||
    trace.scope !== 'selection-first-failure-readonly' ||
    trace.limit !== LIMIT ||
    trace.originalSha256 !== ORIGINAL_SHA ||
    trace.expectedWorld !== 2417 ||
    trace.nonDefaultContext !== true ||
    !/^[a-f0-9]{64}$/.test(trace.sourceSha256 ?? '') ||
    trace.sourceSha256 !== trace.expectedSourceSha256 ||
    trace.cleanupComplete !== true ||
    report.selectionTraceCleanupFailed ||
    trace.historyTruncated ||
    trace.errors.length ||
    trace.unownedPauses !== 0 ||
    trace.budgetExceeded ||
    trace.paused ||
    trace.totalPauses > LIMIT ||
    trace.totalPauses !== trace.ownedPauses ||
    trace.actualResumes !== trace.totalPauses ||
    trace.resumeCommands !== trace.totalPauses ||
    trace.pauses.length !== trace.ownedPauses ||
    trace.points.length !== 16 ||
    new Set(trace.points.map((point) => point.kind)).size !== 16 ||
    !trace.pauses.every(
      (row) =>
        row.values === null ||
        JSON.stringify(row.values) === JSON.stringify(safeSelectionValues(row.values)),
    ) ||
    trace.history.length !== trace.totalPauses * 2 ||
    !trace.history.every(
      (row, index) =>
        row.paused === (index % 2 === 0) &&
        Number.isFinite(row.atMs) &&
        (index === 0 || row.atMs >= trace.history[index - 1].atMs),
    ) ||
    delivery?.mode !== 'read-only-diagnostic' ||
    delivery.paused ||
    delivery.pauses !== trace.totalPauses ||
    delivery.resumes !== trace.actualResumes ||
    report.network?.denied !== 0 ||
    !Number.isSafeInteger(accounting?.requests) ||
    accounting.requests <= 0 ||
    accounting.requests > 100 ||
    accounting.rejected !== 0 ||
    !Number.isSafeInteger(accounting.providerCalls) ||
    accounting.providerCalls < 0 ||
    accounting.providerCalls > 1
  )
    return false;
  const checks = [
    'ordinaryEntry',
    'providerConfigured',
    'originalInstalled',
    'prepareWithoutTranslation',
    'originalMouseMode',
    'selectionSyntheticDenied',
    'selectionNativeClear',
    'selection-dragTrusted',
    'selectionSyntheticIconDenied',
  ];
  if (!checks.every((name) => report.checks?.[name] === true)) return false;
  const icon = report.selectionControls?.[0];
  return (
    !!icon &&
    icon.phase === 'selection-icon' &&
    report.selectionEvents?.some(
      (row) =>
        row.phase === 'selection-icon' &&
        row.type === 'click' &&
        row.role === 'icon' &&
        row.trusted === true &&
        row.x === icon.x &&
        row.y === icon.y,
    ) &&
    report.selectionDiagnostic?.firstObservedGate === firstObservedGate(trace)
  );
}

module.exports = {
  LIMIT,
  locateSelection,
  selectionExpressions,
  safeSelectionValues,
  attachSelectionTrace,
  firstObservedGate,
  evaluateSelectionDiagnostic,
};

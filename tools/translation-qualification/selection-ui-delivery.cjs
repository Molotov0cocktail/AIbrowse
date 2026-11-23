/* global require, module, document, Element, window, performance, console */
/* eslint-disable @typescript-eslint/no-require-imports */
const { randomUUID } = require('node:crypto');

const EARLY_KEY = '__qualificationSelectionEarly';

// Serialized into the synthetic fixture before content starts, and again after original content.
// Queues are authoritative observations; console delivery is only an additional transport.
function installSelectionObservation(options) {
  if (globalThis[options.key]) throw Error('划词工具观察器重复安装');
  const names = [
    'pointermove',
    'mousemove',
    'pointerdown',
    'mousedown',
    'pointerup',
    'mouseup',
    'click',
  ];
  const queue = [],
    ids = new WeakMap();
  let sequence = 0,
    eventId = 0,
    phase = 'setup',
    token = '',
    overflow = false,
    disposed = false;
  const marker = options.marker;
  const selection = () => {
    const value = document.getSelection();
    return { selection: value?.toString() ?? '', collapsed: !value || value.isCollapsed };
  };
  const role = (event) => {
    const elements = event.composedPath().filter((node) => node instanceof Element);
    if (elements.some((node) => node.matches(options.iconSelector))) return 'icon';
    if (
      elements.some(
        (node) =>
          node.matches(options.closeSelector) && node.getRootNode()?.host?.id === options.modalHost,
      )
    )
      return 'close';
    for (const [id, value] of [
      [options.sourceId, 'source'],
      [options.heldId, 'held'],
      [options.blankId, 'blank'],
    ])
      if (elements.some((node) => node.id === id)) return value;
    return 'other';
  };
  const handlers = [];
  for (const [target, observer] of [
    [window, 'window'],
    [document, 'document'],
  ]) {
    const handler = (event) => {
      if (disposed) return;
      if (queue.length >= 512) {
        overflow = true;
        return;
      }
      if (!ids.has(event)) ids.set(event, ++eventId);
      const row = {
        sequence: ++sequence,
        eventId: ids.get(event),
        stage: options.stage,
        observer,
        phase,
        type: event.type,
        trusted: event.isTrusted,
        role: role(event),
        eventPhase: event.eventPhase,
        defaultPrevented: event.defaultPrevented,
        cancelBubble: event.cancelBubble,
        x: event.clientX,
        y: event.clientY,
        button: event.button,
        buttons: event.buttons,
        at: performance.now(),
        ...selection(),
      };
      queue.push(row);
      if (token) console.log(token + JSON.stringify(row));
    };
    for (const name of names) target.addEventListener(name, handler, true);
    handlers.push([target, handler]);
  }
  globalThis[options.key] = {
    setPhase(value) {
      phase = value;
    },
    setToken(value) {
      token = value;
    },
    snapshot() {
      return {
        marker,
        stage: options.stage,
        phase,
        count: queue.length,
        sequence,
        overflow,
        focused: document.hasFocus(),
        visibility: document.visibilityState,
        ...selection(),
        rows: queue.map((row) => ({ ...row })),
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const [target, handler] of handlers)
        for (const name of names) target.removeEventListener(name, handler, true);
      return { removed: names.length * handlers.length, count: queue.length, overflow };
    },
  };
}

function observationOptions(C, key, stage, marker) {
  return {
    key,
    stage,
    marker,
    iconSelector: C.iconSelector,
    closeSelector: C.closeSelector,
    modalHost: C.modalHost,
    sourceId: C.sourceId,
    heldId: C.heldId,
    blankId: C.blankId,
  };
}

function nativeEcho(snapshot, before, command, phase, expectedRole) {
  const type = { mouseMoved: 'mousemove', mousePressed: 'mousedown', mouseReleased: 'mouseup' }[
    command.type
  ];
  return snapshot.rows.find(
    (row) =>
      row.sequence > before &&
      row.observer === 'window' &&
      row.phase === phase &&
      row.type === type &&
      row.trusted === true &&
      row.x === command.x &&
      row.y === command.y &&
      (command.type === 'mouseMoved' || row.button === 0) &&
      (!expectedRole || row.role === expectedRole),
  );
}

function selectionPauseBarrier(record, diagnosticState) {
  if (!diagnosticState) {
    if (record.pauses !== 0 || record.resumes !== 0)
      throw Error('划词中性投递意外进入Debugger暂停');
    return !record.paused;
  }
  if (
    diagnosticState.scope !== 'selection-first-failure-readonly' ||
    diagnosticState.limit !== 12 ||
    diagnosticState.unownedPauses ||
    diagnosticState.errors.length ||
    diagnosticState.totalPauses > 12
  )
    throw Error('划词只读诊断暂停归属或预算失效');
  return (
    !record.paused &&
    !diagnosticState.paused &&
    record.pauses === record.resumes &&
    record.pauses === diagnosticState.totalPauses &&
    record.resumes === diagnosticState.actualResumes
  );
}

async function sendObservedSelection({
  command,
  expectedRole,
  phase,
  barrier,
  dispatch,
  until,
  read,
  report,
  persist,
}) {
  const before = await barrier('发送前:' + phase),
    sent = {
      phase,
      ...command,
      returned: false,
      before: {
        earlySequence: before.early.sequence,
        lateSequence: before.late.sequence,
      },
    };
  report.selectionSends.push(sent);
  persist();
  await dispatch(command);
  sent.returned = true;
  persist();
  await until(
    '划词原生事件实际投递:' + phase + ':' + command.type,
    async () => {
      const observed = await read();
      const early = nativeEcho(observed.early, before.early.sequence, command, phase, expectedRole),
        late = nativeEcho(observed.late, before.late.sequence, command, phase, expectedRole);
      sent.observed = { early: !!early, late: !!late };
      if (!early || !late) {
        persist();
        return null;
      }
      sent.echo = { earlySequence: early.sequence, lateSequence: late.sequence };
      persist();
      return true;
    },
    1500,
  );
  sent.after = await barrier('发送后:' + phase);
  return sent;
}

async function createSelectionDelivery({ page, win, C, report, persist, until }) {
  const lateKey = 'qualificationSelectionLate_' + randomUUID().replaceAll('-', ''),
    marker = randomUUID(),
    token = 'native-selection:' + randomUUID() + ':';
  report.selectionDelivery = {
    runtimeContexts: [],
    consoleRows: [],
    pauses: 0,
    resumes: 0,
    paused: false,
    barriers: [],
    mode: 'baseline',
    earlyKey: EARLY_KEY,
    lateKey,
  };
  const record = report.selectionDelivery;
  let diagnosticState = null;
  const listenConsole = (details) => {
    if (!details.message?.startsWith(token) || record.consoleRows.length >= 1024) return;
    try {
      record.consoleRows.push(JSON.parse(details.message.slice(token.length)));
      persist();
    } catch {
      /* Malformed diagnostic console rows are never used as input evidence. */
    }
  };
  const listenDebugger = (_event, method, params) => {
    if (method === 'Runtime.executionContextCreated' && record.runtimeContexts.length < 16)
      record.runtimeContexts.push({
        id: params.context.id,
        origin: params.context.origin,
        name: params.context.name,
        auxData: params.context.auxData,
      });
    if (method === 'Debugger.paused') {
      record.paused = true;
      record.pauses++;
      if (!diagnosticState)
        void page.debugger.sendCommand('Debugger.resume').catch(() => {
          record.resumeFailed = true;
          persist();
        });
    }
    if (method === 'Debugger.resumed') {
      record.paused = false;
      record.resumes++;
    }
    persist();
  };
  page.on('console-message', listenConsole);
  page.debugger.on('message', listenDebugger);
  const expression = `(()=>{const a=globalThis[${JSON.stringify(EARLY_KEY)}],b=globalThis[${JSON.stringify(lateKey)}];return {early:a?.snapshot()??null,late:b?.snapshot()??null}})()`;
  const read = async () => {
    const value = await page.executeJavaScript(expression);
    record.last = value;
    report.selectionEvents = value.late?.rows.filter((row) => row.observer === 'window') ?? [];
    persist();
    return value;
  };
  const barrier = async (label) => {
    const value = await until(
      '划词焦点/恢复/双读取屏障:' + label,
      async () => {
        if (
          !win.isVisible() ||
          win.isMinimized() ||
          !win.isFocused() ||
          !page.isFocused() ||
          record.paused
        )
          return null;
        const observed = await read();
        if (!observed.early || !observed.late) throw Error('划词早/晚观察器缺失');
        if (observed.early.overflow || observed.late.overflow) throw Error('划词观察队列预算耗尽');
        if (
          !observed.early.focused ||
          !observed.late.focused ||
          observed.early.visibility !== 'visible' ||
          observed.late.visibility !== 'visible'
        )
          return null;
        const other = await page.debugger.sendCommand('Runtime.evaluate', {
          expression,
          returnByValue: true,
        });
        if (other.exceptionDetails || !other.result?.value) throw Error('划词CDP状态读取失败');
        for (const stage of ['early', 'late']) {
          const a = observed[stage],
            b = other.result.value[stage];
          if (!b || a.marker !== b.marker || a.count !== b.count || a.sequence !== b.sequence)
            return null;
        }
        if (!selectionPauseBarrier(record, diagnosticState)) return null;
        return observed;
      },
      4000,
    );
    record.barriers.push({
      label,
      earlySequence: value.early.sequence,
      lateSequence: value.late.sequence,
      matchingWorld: true,
      focused: true,
      paused: false,
    });
    persist();
    return value;
  };
  try {
    await page.executeJavaScript(
      `(${installSelectionObservation.toString()})(${JSON.stringify(observationOptions(C, lateKey, 'late', marker))});globalThis[${JSON.stringify(EARLY_KEY)}]?.setToken(${JSON.stringify(token)});globalThis[${JSON.stringify(lateKey)}].setToken(${JSON.stringify(token)});void 0`,
    );
    await page.debugger.sendCommand('Runtime.enable');
  } catch (error) {
    page.removeListener('console-message', listenConsole);
    page.debugger.removeListener('message', listenDebugger);
    throw error;
  }
  return {
    read,
    barrier,
    enableReadOnlyDiagnostic(state) {
      if (
        diagnosticState ||
        record.pauses !== 0 ||
        record.resumes !== 0 ||
        state.scope !== 'selection-first-failure-readonly' ||
        state.limit !== 12
      )
        throw Error('划词只读诊断owner重复或形状无效');
      diagnosticState = state;
      state.preDiagnosticMode = record.mode;
      record.mode = 'read-only-diagnostic';
      persist();
    },
    async phase(value) {
      report.selectionPhase = value;
      await page.executeJavaScript(
        `globalThis[${JSON.stringify(EARLY_KEY)}].setPhase(${JSON.stringify(value)});globalThis[${JSON.stringify(lateKey)}].setPhase(${JSON.stringify(value)});void 0`,
      );
      persist();
    },
    send(command, expectedRole) {
      return sendObservedSelection({
        command,
        expectedRole,
        phase: report.selectionPhase,
        barrier,
        dispatch: (value) => page.debugger.sendCommand('Input.dispatchMouseEvent', value),
        until,
        read,
        report,
        persist,
      });
    },
    async enableNeutralComparison() {
      if (
        record.mode !== 'baseline' ||
        report.selectionSends.length !== 1 ||
        report.selectionSends[0].echo
      )
        throw Error('划词中性对照仅允许首move未送达一次');
      record.mode = 'debugger-enabled-neutral';
      await page.debugger.sendCommand('Debugger.enable');
      await page.debugger.sendCommand('Debugger.setPauseOnExceptions', { state: 'none' });
      record.debuggerEnabled = true;
      persist();
    },
    async dispose() {
      try {
        record.final = await read();
        record.cleanup = await page.executeJavaScript(
          `(()=>{const result={early:globalThis[${JSON.stringify(EARLY_KEY)}]?.dispose(),late:globalThis[${JSON.stringify(lateKey)}]?.dispose()};delete globalThis[${JSON.stringify(lateKey)}];return result})()`,
        );
        if (record.debuggerEnabled) await page.debugger.sendCommand('Debugger.disable');
        await page.debugger.sendCommand('Runtime.disable');
      } finally {
        page.removeListener('console-message', listenConsole);
        page.debugger.removeListener('message', listenDebugger);
        persist();
      }
    },
  };
}

module.exports = {
  EARLY_KEY,
  installSelectionObservation,
  observationOptions,
  nativeEcho,
  sendObservedSelection,
  createSelectionDelivery,
  selectionPauseBarrier,
};

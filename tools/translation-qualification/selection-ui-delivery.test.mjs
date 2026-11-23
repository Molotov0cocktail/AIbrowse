import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import C from './selection-ui-contract.cjs';
import {
  installSelectionObservation,
  observationOptions,
  EARLY_KEY,
  nativeEcho,
  sendObservedSelection,
  selectionPauseBarrier,
} from './selection-ui-delivery.cjs';

test('仅显式诊断owner允许已实际resumed的有界暂停，resume命令不替代恢复事件', () => {
  const record = { pauses: 1, resumes: 0, paused: true },
    trace = {
      scope: 'selection-first-failure-readonly',
      limit: 12,
      totalPauses: 1,
      actualResumes: 0,
      resumeCommands: 1,
      paused: true,
      unownedPauses: 0,
      errors: [],
    };
  assert.throws(() => selectionPauseBarrier(record, null));
  assert.equal(selectionPauseBarrier(record, trace), false);
  record.paused = false;
  trace.paused = false;
  assert.equal(selectionPauseBarrier(record, trace), false);
  record.resumes = 1;
  trace.actualResumes = 1;
  assert.equal(selectionPauseBarrier(record, trace), true);
  trace.unownedPauses = 1;
  assert.throws(() => selectionPauseBarrier(record, trace));
});

function observationFixture() {
  class Element {
    constructor(id, selector = '') {
      this.id = id;
      this.selector = selector;
    }
    matches(selector) {
      return this.selector === selector;
    }
    getRootNode() {
      return { host: { id: C.modalHost } };
    }
  }
  const registrations = { window: new Map(), document: new Map() },
    logs = [];
  const target = (name) => ({
    addEventListener(type, handler) {
      assert(!registrations[name].has(type));
      registrations[name].set(type, handler);
    },
    removeEventListener(type, handler) {
      assert.equal(registrations[name].get(type), handler);
      registrations[name].delete(type);
    },
  });
  let selected = C.source;
  const window = target('window'),
    document = Object.assign(target('document'), {
      getSelection: () => ({ toString: () => selected, isCollapsed: selected === '' }),
      hasFocus: () => true,
      visibilityState: 'visible',
    });
  const context = vm.createContext({
    window,
    document,
    Element,
    WeakMap,
    console: { log: (value) => logs.push(value) },
    performance: { now: () => 17 },
  });
  vm.runInContext(
    '(' +
      installSelectionObservation.toString() +
      ')(' +
      JSON.stringify(observationOptions(C, EARLY_KEY, 'early', 'marker')) +
      ')',
    context,
  );
  const api = context[EARLY_KEY];
  const emit = (type, overrides = {}, both = true) => {
    const event = {
      type,
      isTrusted: true,
      composedPath: () => [new Element(C.sourceId)],
      eventPhase: 1,
      defaultPrevented: false,
      cancelBubble: false,
      clientX: 25,
      clientY: 35,
      button: 0,
      buttons: 0,
      ...overrides,
    };
    registrations.window.get(type)(event);
    if (both) registrations.document.get(type)(event);
  };
  return {
    api,
    emit,
    logs,
    registrations,
    setSelected: (value) => {
      selected = value;
    },
  };
}

test('真实观察器先存队列再console；同事件两capture身份相同，丢console不丢native证据', () => {
  const { api, emit, logs } = observationFixture();
  api.setPhase('drag');
  emit('mouseup');
  const first = api.snapshot();
  assert.equal(logs.length, 0);
  assert.equal(first.count, 2);
  assert.equal(first.rows[0].eventId, first.rows[1].eventId);
  assert.equal(first.rows[0].role, 'source');
  assert.equal(first.rows[0].selection, C.source);
  assert.equal(first.rows[0].trusted, true);
  api.setToken('log:');
  emit('mouseup', { isTrusted: false });
  assert.equal(api.snapshot().count, 4);
  assert.equal(logs.length, 2);
  assert.equal(api.snapshot().rows[2].trusted, false);
  const copy = api.snapshot();
  copy.rows[0].trusted = false;
  assert.equal(api.snapshot().rows[0].trusted, true);
});

test('窗口capture有而document无的传播截断可区分；队列严格有界、幂等清理', () => {
  const { api, emit, registrations } = observationFixture();
  emit('mousemove', { cancelBubble: true }, false);
  assert.equal(api.snapshot().count, 1);
  assert.equal(api.snapshot().rows[0].observer, 'window');
  for (let i = 0; i < 300; i++) emit('mousemove');
  assert.equal(api.snapshot().count, 512);
  assert.equal(api.snapshot().overflow, true);
  assert.equal(api.dispose().removed, 14);
  assert.equal(api.dispose(), undefined);
  assert.equal(registrations.window.size + registrations.document.size, 0);
});

test('原生回声拒绝合成、旧phase/旧序号、错坐标和错误节点角色', () => {
  const row = {
      sequence: 10,
      observer: 'window',
      phase: 'drag',
      type: 'mousemove',
      trusted: true,
      role: 'source',
      x: 12,
      y: 13,
    },
    command = { type: 'mouseMoved', x: 12, y: 13 };
  assert(nativeEcho({ rows: [row] }, 9, command, 'drag', 'source'));
  for (const change of [
    { sequence: 9 },
    { observer: 'document' },
    { phase: 'old' },
    { type: 'mouseup' },
    { trusted: false },
    { x: 13 },
    { y: 12 },
    { role: 'other' },
  ])
    assert.equal(
      nativeEcho({ rows: [{ ...row, ...change }] }, 9, command, 'drag', 'source'),
      undefined,
    );
});

function deliveryFixture({ echo = true, late = true, stale = false, paused = false } = {}) {
  const calls = [],
    report = { selectionSends: [] };
  const rows = (sequence) => [
    {
      sequence,
      observer: 'window',
      phase: 'drag',
      type: 'mousemove',
      trusted: true,
      role: 'source',
      x: 12,
      y: 13,
    },
  ];
  return {
    calls,
    report,
    options: {
      command: { type: 'mouseMoved', x: 12, y: 13 },
      expectedRole: 'source',
      phase: 'drag',
      barrier: async (label) => {
        calls.push(label.startsWith('发送前') ? 'before' : 'after');
        if (paused) throw Error('paused');
        return { early: { sequence: 3 }, late: { sequence: 3 } };
      },
      dispatch: async () => {
        calls.push('dispatch');
      },
      until: async (_label, poll) => {
        calls.push('observe');
        const value = await poll();
        if (!value) throw Error('no native echo');
        return value;
      },
      read: async () => ({
        early: { rows: echo ? rows(stale ? 2 : 4) : [] },
        late: { rows: echo && late ? rows(stale ? 2 : 4) : [] },
      }),
      report,
      persist() {},
    },
  };
}

test('每事件发送前先执行恢复屏障，CDP返回后必须双队列有新可信回声，再过后屏障', async () => {
  const { options, calls, report } = deliveryFixture();
  await sendObservedSelection(options);
  assert.deepEqual(calls, ['before', 'dispatch', 'observe', 'after']);
  assert.equal(report.selectionSends[0].returned, true);
  assert.deepEqual(report.selectionSends[0].echo, { earlySequence: 4, lateSequence: 4 });
});

test('仅CDP命令成功、只early送达或旧回声均停止，不能继续后屏障冒充成功', async () => {
  for (const mode of [{ echo: false }, { late: false }, { stale: true }]) {
    const { options, calls, report } = deliveryFixture(mode);
    await assert.rejects(sendObservedSelection(options), /no native echo/);
    assert.deepEqual(calls, ['before', 'dispatch', 'observe']);
    assert.equal(report.selectionSends[0].echo, undefined);
  }
  const { options, calls, report } = deliveryFixture({ paused: true });
  await assert.rejects(sendObservedSelection(options), /paused/);
  assert.deepEqual(calls, ['before']);
  assert.equal(report.selectionSends.length, 0);
});

test('合成fixture在原安装前带早期观察器，真实中性区只提供几何、不改selection', () => {
  assert(C.fixture.startsWith('<script>'));
  assert(C.fixture.includes(C.blankId));
  assert(!C.fixture.includes('removeAllRanges'));
  assert(!C.fixture.includes('addRange'));
});

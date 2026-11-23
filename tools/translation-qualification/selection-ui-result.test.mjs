/* global structuredClone */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import C from './selection-ui-contract.cjs';
import {
  SELECTION_UI_CHECKS,
  SELECTION_UI_FULL_CHECKS,
  evaluateSelectionUi,
} from './selection-ui-result.mjs';
function fixture(stage = 'positive') {
  const count = stage === 'full' ? 2 : 1,
    texts = [C.source, C.held].slice(0, count),
    batches = texts.map((text) => ({ targetLanguage: C.target, paragraphs: [{ id: 'p0', text }] }));
  const r = {
    completed: true,
    willQuit: true,
    error: null,
    checks: Object.fromEntries(
      [...SELECTION_UI_CHECKS, ...(count === 2 ? SELECTION_UI_FULL_CHECKS : [])].map((n) => [
        n,
        true,
      ]),
    ),
    network: { denied: 0 },
    selectionStage: stage,
    selectionInputTransport: 'cdp',
    typedCalls: batches.map((b, i) => ({
      ...b,
      requestId: 'request_' + i,
      selectionOperation: { operationId: 'selection_' + i, generation: i + 1 },
    })),
    selectionSynthetic: { typed: 0, provider: 0, ui: { modal: false, icon: false } },
    selectionSyntheticIcon: { typed: 0, provider: 0, ui: { modal: false } },
    selectionResult: {
      modal: true,
      close: true,
      result: '合成译文 ' + C.target + ' ' + C.source,
      source: C.source,
    },
    selectionClosed: { modal: false, result: '', source: C.source },
    selectionSnapshot: { visibleText: C.source + '\n' + C.held },
    selectionDrags: [],
    selectionControls: [],
    selectionEvents: [],
    selectionSends: [],
    selectionClears: [],
    selectionDelivery: {
      pauses: 0,
      resumes: 0,
      paused: false,
      mode: 'baseline',
      runtimeContexts: [{ auxData: { isDefault: true } }],
      barriers: [{ matchingWorld: true, focused: true, paused: false }],
      final: Object.fromEntries(
        ['early', 'late'].map((stage) => [
          stage,
          {
            marker: stage + '-marker',
            stage,
            count: 0,
            sequence: 0,
            overflow: false,
            rows: [],
          },
        ]),
      ),
    },
  };
  const emit = (row) => {
    for (const stage of ['early', 'late']) {
      const state = r.selectionDelivery.final[stage];
      for (const observer of ['window', 'document'])
        state.rows.push({ ...row, stage, observer, sequence: ++state.sequence });
      state.count = state.rows.length;
    }
  };
  const send = (type, phase, role, x, y, selection = '') => {
    const before = Object.fromEntries(
      ['early', 'late'].map((stage) => [
        stage + 'Sequence',
        r.selectionDelivery.final[stage].sequence,
      ]),
    );
    emit({
      type: { mouseMoved: 'mousemove', mousePressed: 'mousedown', mouseReleased: 'mouseup' }[type],
      phase,
      role,
      trusted: true,
      x,
      y,
      button: type === 'mouseMoved' ? -1 : 0,
      selection,
      collapsed: selection === '',
    });
    const echo = Object.fromEntries(
      ['early', 'late'].map((stage) => [
        stage + 'Sequence',
        r.selectionDelivery.final[stage].sequence - 1,
      ]),
    );
    r.selectionSends.push({
      type,
      phase,
      x,
      y,
      returned: true,
      before,
      echo,
      after: Object.fromEntries(
        ['early', 'late'].map((stage) => [
          stage,
          {
            sequence: r.selectionDelivery.final[stage].sequence,
          },
        ]),
      ),
    });
    if (type === 'mouseReleased')
      emit({
        type: 'click',
        phase,
        role,
        trusted: true,
        x,
        y,
        button: 0,
        selection,
        collapsed: selection === '',
      });
  };
  emit({ phase: 'synthetic-selection', type: 'mouseup', trusted: false });
  texts.forEach((text, i) => {
    const prefix = i === 0 ? 'selection' : 'selection-held';
    r.selectionClears.push({
      phase: prefix + '-clear',
      x: 15,
      y: 12,
      selection: '',
      collapsed: true,
      trustedDownUpClick: true,
      noTyped: i === 0,
    });
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      send(type, prefix + '-clear', 'blank', 15, 12);
    r.selectionDrags.push({
      phase: prefix + '-drag',
      id: i === 0 ? C.sourceId : C.heldId,
      expected: text,
      actual: text,
      trustedMouseup: true,
      startedCollapsed: true,
      geometryOnly: true,
      start: { x: 20, y: 30 },
      end: { x: 250, y: 30 },
    });
    const sourceRole = i ? 'held' : 'source';
    send('mouseMoved', prefix + '-drag', sourceRole, 20, 30);
    send('mousePressed', prefix + '-drag', sourceRole, 20, 30);
    for (let step = 1; step <= 12; step++)
      send('mouseMoved', prefix + '-drag', sourceRole, 20 + step, 30);
    send('mouseReleased', prefix + '-drag', sourceRole, 250, 30, text);
    if (i === 0) emit({ phase: 'synthetic-icon', type: 'click', role: 'icon', trusted: false });
    for (const [role, host, selector] of [
      ['icon', C.iconHost, C.iconSelector],
      ['close', C.modalHost, C.closeSelector],
    ]) {
      r.selectionControls.push({
        phase: prefix + '-' + role,
        host,
        selector,
        visible: true,
        hit: true,
        x: 200,
        y: 90,
      });
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        send(type, prefix + '-' + role, role, 200, 90);
    }
  });
  r.selectionEvents = r.selectionDelivery.final.late.rows.filter(
    (row) => row.observer === 'window',
  );
  r.selectionDelivery.cleanup = Object.fromEntries(
    ['early', 'late'].map((stage) => [
      stage,
      {
        removed: 14,
        count: r.selectionDelivery.final[stage].count,
        overflow: false,
      },
    ]),
  );
  if (count === 2)
    r.selectionHeld = {
      index: 1,
      aborted: true,
      released: true,
      closedBeforeRelease: true,
      modalAbsent: true,
      lateResultAbsent: true,
      sourceUnchanged: true,
    };
  return {
    r,
    e: { exitCode: 0, forced: false },
    a: {
      requests: count + 1,
      providerCalls: count,
      rejected: 0,
      batches,
      aborted: count === 2 ? [1] : [],
      released: count === 2 ? [0, 1] : [0],
    },
  };
}
for (const stage of ['positive', 'full'])
  test(stage + '仅完整具名检查、实际几何可信事件和typed链成立才接受', () => {
    const { r, e, a } = fixture(stage);
    assert(evaluateSelectionUi(r, e, true, a, stage));
    for (const name of Object.keys(r.checks)) {
      const bad = structuredClone(r);
      delete bad.checks[name];
      assert(!evaluateSelectionUi(bad, e, true, a, stage), name);
    }
    for (const change of [
      (b) => (b.selectionResult.result = 'wrong'),
      (b) => (b.selectionSnapshot.links = [{ text: '合成译文' }]),
      (b) => (b.selectionSynthetic.typed = 1),
      (b) => (b.selectionSyntheticIcon.provider = 1),
      (b) => (b.selectionControls[0].host = 'fake'),
      (b) => b.selectionControls[0].x++,
      (b) => (b.selectionControls[0].hit = false),
      (b) => (b.selectionDrags[0].actual = 'partial'),
      (b) => b.selectionDrags[0].end.x++,
      (b) => b.selectionEvents.reverse(),
      (b) =>
        (b.selectionEvents.find(
          (row) => row.phase === 'selection-icon' && row.type === 'click',
        ).trusted = false),
      (b) => b.selectionEvents.splice(0, 1),
      (b) => (b.typedCalls[0].inputOperation = {}),
      (b) => (b.typedCalls[0].hoverOperation = {}),
      (b) => (b.typedCalls[0].selectionOperation.generation = 0),
      (b) => (b.typedCalls[0].selectionOperation = undefined),
      (b) => (b.network.denied = 1),
      (b) => (b.completed = false),
      (b) => (b.selectionDiagnosticCleanupFailed = true),
      (b) => (b.selectionStage = 'unknown'),
      (b) => (b.selectionDelivery.pauses = 1),
      (b) => (b.selectionDelivery.final.early.overflow = true),
      (b) => (b.selectionDelivery.runtimeContexts = []),
      (b) => (b.selectionSends[0].echo.earlySequence = 0),
      (b) => (b.selectionSends[0].returned = false),
      (b) => (b.selectionClears[0].selection = C.source),
      (b) => (b.selectionDrags[0].startedCollapsed = false),
    ]) {
      const bad = structuredClone(r);
      change(bad);
      assert(!evaluateSelectionUi(bad, e, true, a, stage));
    }
    for (const change of [
      (b) => (b.requests = 101),
      (b) => b.providerCalls++,
      (b) => (b.rejected = 1),
      (b) => (b.batches[0].paragraphs[0].text = 'Other'),
      (b) => (b.released = []),
    ]) {
      const bad = structuredClone(a);
      change(bad);
      assert(!evaluateSelectionUi(r, e, true, bad, stage));
    }
    assert(!evaluateSelectionUi(r, e, false, a, stage));
    assert(!evaluateSelectionUi(r, { exitCode: 0, forced: true }, true, a, stage));
  });
test('full必须第二operation关闭前撤销，释放晚响应后无浮层', () => {
  const { r, e, a } = fixture('full');
  for (const field of [
    'aborted',
    'released',
    'closedBeforeRelease',
    'modalAbsent',
    'lateResultAbsent',
    'sourceUnchanged',
  ]) {
    const bad = structuredClone(r);
    bad.selectionHeld[field] = false;
    assert(!evaluateSelectionUi(bad, e, true, a, 'full'));
  }
  const duplicate = structuredClone(r);
  duplicate.typedCalls[1].selectionOperation.operationId =
    duplicate.typedCalls[0].selectionOperation.operationId;
  assert(!evaluateSelectionUi(duplicate, e, true, a, 'full'));
  assert(!evaluateSelectionUi(r, e, true, { ...a, aborted: [0] }, 'full'));
  assert(!evaluateSelectionUi(r, e, true, { ...a, released: [0, 0] }, 'full'));
  assert(!evaluateSelectionUi(r, e, true, a, 'positive'));
});
test('坏形状安全失败；正控不得被称完整取消资格', () => {
  for (const bad of [null, {}, [], { selectionStage: 'positive' }])
    assert.equal(evaluateSelectionUi(bad, {}, true, {}), false);
  const { r, e, a } = fixture();
  assert(!evaluateSelectionUi(r, e, true, a, 'full'));
});

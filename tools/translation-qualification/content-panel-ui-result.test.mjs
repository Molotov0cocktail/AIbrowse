import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import {
  evaluateContentPanelMouseDiagnostic,
  CONTENT_PANEL_UI_CHECKS,
  evaluateContentPanelUi as evaluate,
  evaluateContentPanelHoverDiagnostic,
  classifyContentHoverPhase,
} from './content-panel-ui-result.mjs';
const execution = { exitCode: 0, forced: false },
  accounting = { requests: 5, providerCalls: 2, rejected: 0 };
const fixture = () => ({
  completed: true,
  willQuit: true,
  error: null,
  clickSetups: Array.from({ length: 3 }, () => ({
    sent: true,
    point: { x: 100, y: 100 },
    after: { ownerFocused: true, webContentsFocused: true },
    beforeTarget: { hitMatches: true, disabled: false },
  })),
  checks: Object.fromEntries(CONTENT_PANEL_UI_CHECKS.map((k) => [k, true])),
  clicks: [
    '原更多功能开启入口',
    '原更多功能关闭入口',
    '真实启用显示侧边栏',
    '浮球侧栏打开',
    '浮球侧栏关闭',
    '菜单侧栏打开',
    '菜单侧栏关闭',
    '浮球打开供主UI关闭',
    '主UI关闭后重新打开',
    '最终关闭',
  ].map((label) => ({
    label,
    actual: { trusted: true, expected: true },
    point: { x: 100, y: 100 },
    before: { ownerFocused: true, pageFocused: true, hit: true },
  })),
  menuReadiness: ['开启侧边栏', '关闭侧边栏'].map((label) => ({
    label,
    visible: true,
    hit: true,
    point: { x: 100, y: 100 },
  })),
  panelCalls: [true, false, true, false, true, true, false]
    .map((open) => ({
      channel: 'translation-content:set-panel',
      open,
      result: true,
      sender: 5,
    }))
    .concat([
      { channel: 'translation-content:set-panel-entry', result: { revision: 2, entry: 'hover' } },
    ]),
  entrySave: {
    before: { revision: 1 },
    after: { revision: 2, values: { pcFloatBall: { sidePanelEntry: 'hover' } } },
  },
  entryRefresh: { before: 2, after: 3, oldSettingsAbsent: true },
  panelCycles: Array.from({ length: 4 }, (_, i) => ({
    pageId: 5,
    panelId: 20 + i,
    token: 'token' + i,
    sequence: i * 2 + 1,
    bounds: { width: 350 },
  })),
  negativeProbes: [
    { dispatched: 8, before: 0, after: 0 },
    { dispatched: 8, before: 2, after: 2 },
  ],
  nativeScripts: [{ phase: 'install', returned: true }],
  network: { denied: 0 },
});

const hoverPhase = (label = 'initial') => ({
  label,
  installsBefore: 2,
  installsAfter: 2,
  cleanup: true,
  captureAttempt: true,
  events: [
    {
      type: 'mousemove',
      trusted: true,
      x: 30,
      y: 40,
      currentBallInPath: true,
      registeredBallInPath: true,
    },
  ],
  moves: [
    { kind: 'outside', point: { x: 10, y: 10 } },
    { kind: 'inside', point: { x: 30, y: 40 } },
  ],
  snapshots: ['registered', 'before-inside', 'inside-60ms', 'inside-700ms'].map((name) => ({
    name,
    installs: 2,
    view: { width: 100 },
    dom: {
      viewport: { width: 100 },
      point: { x: 30, y: 40 },
      hitBall: true,
      sameRegistered: true,
      registeredConnected: true,
      ball: { id: 1, connected: true, hovered: true },
    },
  })),
  classification: 'hover-observed',
});
function hoverReport(count = 1) {
  const report = fixture();
  report.mode = 'hover-diagnostic';
  report.hoverDiagnostic = {
    status: 'DIAGNOSTIC_ONLY',
    scope: 'current-document-hover',
    pageId: 5,
    maxPhases: 3,
    complete: true,
    stopReason: 'hover-observed',
    codeOwnerSha256: 'first',
    phases: ['initial', 'after-settings', 'after-open'].slice(0, count).map(hoverPhase),
  };
  report.captureAttempts = report.hoverDiagnostic.phases.map((phase) => ({
    name: 'hover-' + phase.label,
    status: 'saved',
  }));
  report.nativeScripts = ['first', 'latest'].map((sha) => ({
    phase: 'install',
    world: 2417,
    pageId: 5,
    sourceSha256: sha,
    returned: true,
    result: true,
  }));
  report.zltTrace = {
    sourceSha256: 'first',
    codeOwnerSelection: 'explicit-document-code-owner',
    limit: 20,
    pauses: [{ values: { lifeCurrent: true } }],
    resumed: 1,
    points: [1, 2, 3, 4],
    errors: [],
  };
  return report;
}
test('hover诊断即使完整采集也不得冒充full PASS，允许无到达事件的诚实分类', () => {
  for (const count of [1, 2, 3]) {
    const report = hoverReport(count);
    assert(evaluateContentPanelHoverDiagnostic(report, execution, true, accounting));
    assert(!evaluate(report, execution, true, accounting));
  }
  const report = hoverReport();
  report.hoverDiagnostic.phases[0].events = [];
  report.hoverDiagnostic.phases[0].classification = 'input-delivery-unproven';
  report.hoverDiagnostic.stopReason = 'input-delivery-unproven';
  assert(evaluateContentPanelHoverDiagnostic(report, execution, true, accounting));
});
test('仅注册节点未匹配不等于未投递：按实际current命中/身份/700ms分别分类', () => {
  for (const [change, expected] of [
    [
      (phase) => {
        phase.installsAfter++;
      },
      'node-or-instance-changed',
    ],
    [
      (phase) => {
        phase.snapshots[3].dom.sameRegistered = false;
      },
      'node-or-instance-changed',
    ],
    [
      (phase) => {
        phase.snapshots[1].dom.hitBall = false;
      },
      'hit-unproven',
    ],
    [
      (phase) => {
        phase.events = [];
      },
      'input-delivery-unproven',
    ],
    [
      (phase) => {
        phase.events[0].trusted = false;
      },
      'input-delivery-unproven',
    ],
    [
      (phase) => {
        phase.events[0].currentBallInPath = false;
      },
      'current-target-unproven',
    ],
    [
      (phase) => {
        phase.snapshots[3].dom.ball.hovered = false;
      },
      'hover-state-unproven',
    ],
  ]) {
    const phase = hoverPhase();
    change(phase);
    assert.equal(classifyContentHoverPhase(phase), expected);
  }
});
test('超过3hover/20事件、未清理、错代码owner、伪分类与预算漂移均拒绝诊断完成', () => {
  for (const change of [
    (r) => r.hoverDiagnostic.phases.push(hoverPhase('fourth')),
    (r) => {
      r.hoverDiagnostic.phases[0].events = Array(21).fill(r.hoverDiagnostic.phases[0].events[0]);
    },
    (r) => {
      r.hoverDiagnostic.phases[0].cleanup = false;
    },
    (r) => {
      r.hoverDiagnostic.phases[0].snapshots.pop();
    },
    (r) => {
      r.hoverDiagnostic.phases[0].events[0].trusted = 'true';
    },
    (r) => {
      r.hoverDiagnostic.phases[0].events = [];
    },
    (r) => {
      r.hoverDiagnostic.stopReason = 'invented';
    },
    (r) => {
      r.zltTrace.sourceSha256 = 'latest';
    },
    (r) => {
      r.zltTrace.resumed = 0;
    },
    (r) => {
      r.hoverDiagnostic.codeOwnerSha256 = 'latest';
    },
    (r) => {
      r.captureAttempts = [];
    },
  ]) {
    const report = hoverReport(3);
    change(report);
    assert(!evaluateContentPanelHoverDiagnostic(report, execution, true, accounting));
  }
  assert(!evaluateContentPanelHoverDiagnostic(hoverReport(), execution, false, accounting));
  assert(
    !evaluateContentPanelHoverDiagnostic(hoverReport(), execution, true, {
      ...accounting,
      providerCalls: 21,
    }),
  );
});
test('截图失败只有留实际尝试分类才可作为诊断证据，不掩盖为正常截图', () => {
  const report = hoverReport();
  report.captureAttempts[0].status = 'capture-rejected';
  assert(evaluateContentPanelHoverDiagnostic(report, execution, true, accounting));
  report.captureAttempts[0].status = 'pending';
  assert(!evaluateContentPanelHoverDiagnostic(report, execution, true, accounting));
});
test('实际renderer observer记录错目标和替换节点，20条封顶且显式撤监听器', () => {
  const text = readFileSync(new URL('./content-panel-ui-harness.cjs', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('harness.cjs', text, 99, true, 1),
    functions = [];
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'installHoverObservation')
      functions.push(node.getText(tree));
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.equal(functions.length, 1);
  const make = (name) => ({
    classList: { contains: (value) => value === name },
    isConnected: true,
    getBoundingClientRect: () => ({ x: 20, y: 30, width: 20, height: 20 }),
    matches: () => true,
    contains: () => false,
  });
  const first = make('imt-fb-btn-content'),
    second = make('imt-fb-btn-content'),
    outside = make('other');
  let current = first;
  const listeners = new Map(),
    logs = [];
  const sandbox = vm.createContext({
    document: {
      querySelectorAll: () => [current],
      elementFromPoint: () => current,
      hasFocus: () => true,
      visibilityState: 'visible',
    },
    window: {
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type, fn) => {
        assert.equal(listeners.get(type), fn);
        listeners.delete(type);
      },
    },
    getComputedStyle: () => ({
      pointerEvents: 'auto',
      opacity: '1',
      visibility: 'visible',
      display: 'block',
    }),
    innerWidth: 100,
    innerHeight: 100,
    devicePixelRatio: 1,
    performance: { now: () => 1 },
    console: { log: (value) => logs.push(value) },
  });
  vm.runInContext(functions[0] + ';installHoverObservation("trace","PREFIX:")', sandbox);
  const emit = (target) =>
    listeners.get('mousemove')({
      type: 'mousemove',
      isTrusted: true,
      target,
      clientX: 30,
      clientY: 40,
      composedPath: () => [target],
    });
  emit(outside);
  current = second;
  first.isConnected = false;
  emit(second);
  for (let i = 0; i < 30; i++) emit(second);
  assert.equal(logs.length, 20);
  const events = logs.map((line) => JSON.parse(line.slice(7)));
  assert.equal(events[0].currentBallInPath, false);
  assert.equal(events[1].currentBallInPath, true);
  assert.equal(events[1].registeredBallInPath, false);
  assert.equal(events[1].registeredConnected, false);
  assert.equal(events[1].sameRegistered, false);
  assert.equal(sandbox.trace.snapshot().sameRegistered, false);
  sandbox.trace.dispose();
  assert.equal(listeners.size, 0);
  assert.equal(sandbox.trace, undefined);
});
test('完整原入口门可通过，每项缺失均拒绝', () => {
  assert(evaluate(fixture(), execution, true, accounting));
  for (const k of CONTENT_PANEL_UI_CHECKS) {
    const r = fixture();
    delete r.checks[k];
    assert(!evaluate(r, execution, true, accounting));
  }
});
test('合成点击冒充真实、错文档、假关闭、重复实例及负控泄露均拒绝', () => {
  for (const corrupt of [
    (r) => (r.clicks[0].actual.trusted = false),
    (r) => (r.clicks[1].actual.expected = false),
    (r) => r.clicks.splice(2, 1),
    (r) => (r.panelCalls[0].sender = 8),
    (r) => (r.panelCalls[1].open = true),
    (r) => (r.panelCalls[2].result = false),
    (r) => (r.panelCycles[1].panelId = 20),
    (r) => (r.panelCycles[2].sequence = 1),
    (r) => (r.negativeProbes[0].after = 1),
    (r) => (r.nativeScripts = []),
    (r) => (r.network.denied = 1),
  ]) {
    const r = fixture();
    corrupt(r);
    assert(!evaluate(r, execution, true, accounting));
  }
});
test('异常退出、源码漂移与超预算不得通过', () => {
  assert(!evaluate(fixture(), { exitCode: 0, forced: true }, true, accounting));
  assert(!evaluate(fixture(), execution, false, accounting));
  for (const changes of [
    { requests: 101 },
    { providerCalls: 21 },
    { providerCalls: 0 },
    { rejected: 1 },
  ])
    assert(!evaluate(fixture(), execution, true, { ...accounting, ...changes }));
});
test('原更多功能缺真实导航或菜单仅存在但不可见不可命中均拒绝', () => {
  for (const corrupt of [
    (r) => r.clicks.shift(),
    (r) => (r.clicks[0].actual.trusted = false),
    (r) => (r.clicks[0].before.pageFocused = false),
    (r) => delete r.menuReadiness,
    (r) => (r.menuReadiness[0].visible = false),
    (r) => (r.menuReadiness[1].hit = false),
  ]) {
    const r = fixture();
    corrupt(r);
    assert(!evaluate(r, execution, true, accounting));
  }
});
test('设置保存后的重装未完成或仍是旧设置面板时不能通过', () => {
  for (const corrupt of [
    (r) => delete r.entryRefresh,
    (r) => (r.entryRefresh.after = r.entryRefresh.before),
    (r) => (r.entryRefresh.oldSettingsAbsent = false),
  ]) {
    const r = fixture();
    corrupt(r);
    assert(!evaluate(r, execution, true, accounting));
  }
});
test('显式焦点前置缺失、未发送或命中失效不能宣称原popup点击资格', () => {
  for (const corrupt of [
    (r) => delete r.clickSetups,
    (r) => (r.clickSetups[2].after.webContentsFocused = false),
    (r) => (r.clickSetups[2].after.ownerFocused = false),
    (r) => (r.clickSetups[2].sent = false),
    (r) => (r.clickSetups[2].beforeTarget.hitMatches = false),
    (r) => (r.clickSetups[2].beforeTarget.disabled = true),
  ]) {
    const r = fixture();
    corrupt(r);
    assert(!evaluate(r, execution, true, accounting));
  }
});

test('鼠标trace只判有界采集完成，不把未激活状态当入口通过', () => {
  const r = fixture();
  r.zltTrace = {
    scope: 'read-only-closure',
    limit: 20,
    pauses: [{ exception: false, values: { ae: false } }],
    resumed: 1,
    errors: [],
    points: ['render', 'register', 'fire', 'cleanup'].map((kind) => ({ kind })),
    sourceSha256: 'bound',
  };
  r.nativeScripts = [{ phase: 'install', world: 2417, sourceSha256: 'bound' }];
  r.mouseDiagnostic = {
    scope: 'input-delivery-only',
    complete: true,
    moves: [
      'sendInputEvent',
      'sendInputEvent',
      'sendInputEvent',
      'sendInputEvent',
      'cdp',
      'cdp',
    ].map((method) => ({ method, point: { x: 100, y: 100 } })),
    snapshots: Array.from({ length: 12 }, () => ({
      dom: { ball: {}, container: { class: 'inactive' }, hits: [], containsHit: false },
      view: { width: 1200 },
      content: { width: 1280 },
    })),
    events: [{ trusted: true, type: 'mouseover', path: [] }],
  };
  assert(evaluateContentPanelMouseDiagnostic(r, execution, true, accounting));
  delete r.checks.ballOpenClose;
  assert(evaluateContentPanelMouseDiagnostic(r, execution, true, accounting));
  assert(!evaluate(r, execution, true, accounting));
  for (const change of [
    (t) => (t.mouseDiagnostic.events = []),
    (t) => t.mouseDiagnostic.moves.pop(),
    (t) => t.mouseDiagnostic.snapshots.pop(),
    (t) => (t.mouseDiagnostic.events[0].trusted = 'true'),
    (t) => (t.mouseDiagnostic.complete = false),
    (t) => (t.zltTrace.resumed = 0),
    (t) => (t.zltTrace.sourceSha256 = 'wrong'),
    (t) => (t.zltTrace.pauses = Array(21).fill({})),
  ]) {
    const bad = globalThis.structuredClone(r);
    change(bad);
    assert(!evaluateContentPanelMouseDiagnostic(bad, execution, true, accounting));
  }
});

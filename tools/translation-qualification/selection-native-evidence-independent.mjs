/* global structuredClone */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Offline examination of frozen evidence; never launches Electron or sends input/network.
const root = path.resolve(process.argv[2]);
const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const input = read('input.json');
const report = read('result.json');
const summary = read('summary.json');
const execution = read('execution.json');
const ledger = read('accounting.json');
const archives = read('bound-tools.json');
const changedArchivedTools = [];
for (const [file, digest] of Object.entries(input.binding)) {
  if (archives[file]) {
    assert.equal(archives[file].sha256, digest);
    assert.equal(hash(path.join(root, archives[file].file)), digest, file);
    if (hash(file) !== digest) changedArchivedTools.push(file);
  } else assert.equal(hash(file), digest, file);
}
assert.equal(input.scenario, 'selection');
assert.equal(input.selectionStage, 'full');
assert.equal(input.mode, 'FULL');
assert.equal(summary.stable, true);
assert.equal(summary.status, 'PASS');
assert.equal(summary.realProviderCalls, 0);
assert.deepEqual(summary.execution, execution);
assert.deepEqual(summary.accounting, ledger);
assert.deepEqual(read('live-accounting.json'), ledger);
const approved = JSON.parse(
  fs.readFileSync(path.join(root, '../selection-single-codec-independent-review.json'), 'utf8'),
);
assert.equal(approved.status, 'PASS');
for (const [file, digest] of Object.entries(approved.candidateFiles))
  if (file.startsWith('src/')) assert.equal(input.binding[file], digest, file);
const C = createRequire(import.meta.url)(path.join(root, 'bound-tools/selection-ui-contract.cjs'));
const { evaluateSelectionUi } = await import(
  pathToFileURL(path.join(root, 'bound-tools/selection-ui-result.mjs'))
);

function verify(r, a) {
  assert(evaluateSelectionUi(r, execution, true, a, 'full'));
  assert.equal(Object.keys(r.checks).length, 16);
  assert.equal(a.requests, 3);
  assert.equal(a.providerCalls, 2);
  assert.deepEqual(a.aborted, [1]);
  assert.deepEqual(a.released, [0, 1]);
  assert.equal(r.network.provider, 2);
  assert.equal(r.selectionDelivery.mode, 'baseline');
  assert.equal(r.selectionSends.length, 48);
  assert.deepEqual(r.pausedErrors, []);
  assert.equal(new Set(r.typedCalls.map((call) => call.requestId)).size, 2);
  assert.deepEqual(
    r.typedCalls.map((call) => call.selectionOperation.generation),
    [1, 2],
  );
  for (const [i, call] of r.typedCalls.entries()) {
    assert.deepEqual(Object.keys(call).sort(), [
      'paragraphs',
      'requestId',
      'selectionOperation',
      'sourceLanguage',
      'targetLanguage',
    ]);
    assert.equal(call.sourceLanguage, 'en');
    assert.deepEqual(call.paragraphs, [{ id: 'p0', text: [C.source, C.held][i] }]);
    assert.deepEqual(a.batches[i], {
      sourceLanguage: call.sourceLanguage,
      targetLanguage: call.targetLanguage,
      paragraphs: call.paragraphs,
    });
  }
  const operations = r.operations.filter((op) =>
    /:(begin-selection|translate|cancel-selection)$/.test(op.channel),
  );
  assert.deepEqual(
    operations.map((op) => op.channel.split(':')[1]),
    [
      'begin-selection',
      'translate',
      'cancel-selection',
      'begin-selection',
      'translate',
      'cancel-selection',
    ],
  );
  assert(operations.every((op) => op.returned));
  // Grants have no `ok` field. Its lossy false recording does not mean failed begin.
  assert.deepEqual(
    operations.filter((op) => op.channel.endsWith(':translate')).map((op) => op.ok),
    [true, false],
  );
  assert(operations.filter((op) => op.channel.endsWith(':cancel-selection')).every((op) => op.ok));
  const snapshot = r.selectionSnapshot;
  const expectedBody = `${C.source} Native input qualification area. ${C.source} ${C.held} Input Textarea Password Other focus`;
  assert.equal(snapshot.visibleText, expectedBody);
  assert.equal(snapshot.visibleText.split(C.source).length - 1, 2);
  assert.deepEqual(snapshot.headings, [{ level: 1, text: C.source }]);
  assert.deepEqual(snapshot.buttons, [{ id: 'el-0', text: 'Other focus' }]);
  assert.deepEqual(snapshot.links, []);
  assert.equal(snapshot.selection, C.source);
  assert.equal(snapshot.url, input.base + '/fixture');
  assert.equal(snapshot.meta.readyState, 'complete');
  assert.equal(snapshot.meta.degraded, 'none');
  assert.deepEqual(snapshot.meta.warnings, []);
  assert.deepEqual(snapshot.inputs, [
    { id: 'el-1', type: 'text' },
    { id: 'el-2', type: 'textarea' },
    { id: 'el-3', type: 'password' },
  ]);
  for (const state of [r.selectionClosed, r.selectionLastUi]) {
    assert.equal(state.modal, false);
    assert.equal(state.icon, false);
    assert.equal(state.close, false);
    assert.equal(state.result, '');
    assert.equal(state.source, C.source);
    assert.equal(state.held, C.held);
  }
  const finals = r.selectionDelivery.final;
  assert.notEqual(finals.early.marker, finals.late.marker);
  assert.equal(finals.early.count, 220);
  assert.equal(finals.late.count, 216);
  assert.equal(finals.early.rows.filter((row) => row.phase === 'setup').length, 4);
  assert.equal(r.selectionEvents.length, 108);
  // Both observers must see each event, with the same identity and field values.
  for (const stage of ['early', 'late']) {
    const rows = finals[stage].rows;
    for (let i = 0; i < rows.length; i += 2) {
      const w = rows[i],
        d = rows[i + 1];
      assert.equal(w.observer, 'window');
      assert.equal(d.observer, 'document');
      for (const field of [
        'eventId',
        'phase',
        'type',
        'trusted',
        'role',
        'eventPhase',
        'x',
        'y',
        'button',
        'buttons',
        'selection',
        'collapsed',
      ])
        assert.equal(d[field], w[field], stage + ':' + field);
      assert(w.at <= d.at);
      assert.equal(w.eventPhase, 1);
      assert.equal(w.defaultPrevented, false);
      assert.equal(d.cancelBubble, false);
    }
  }
  const early = finals.early.rows.filter((row) => row.phase !== 'setup');
  assert.equal(early.length, finals.late.rows.length);
  for (const [i, e] of early.entries()) {
    const l = finals.late.rows[i];
    for (const field of [
      'phase',
      'observer',
      'type',
      'trusted',
      'role',
      'x',
      'y',
      'button',
      'buttons',
      'selection',
      'collapsed',
    ])
      assert.equal(e[field], l[field], 'early/late:' + field);
    assert(e.at <= l.at);
  }
  const mouseRows = r.selectionEvents.filter(
    (row) => row.trusted && ['mousemove', 'mousedown', 'mouseup'].includes(row.type),
  );
  assert.equal(mouseRows.length, 48);
  assert.equal(r.selectionEvents.filter((row) => !row.trusted).length, 4);
  assert.equal(r.selectionEvents.filter((row) => row.trusted && row.type === 'click').length, 8);
  for (const [i, send] of r.selectionSends.entries()) {
    const event = mouseRows[i];
    assert.equal(event.sequence, send.echo.lateSequence);
    assert.equal(event.buttons, send.buttons);
    assert.deepEqual(send.observed, { early: true, late: true });
    for (const stage of ['early', 'late']) {
      // The intentional synthetic-icon negative control adds one event at both observers.
      assert.equal(
        send.before[stage + 'Sequence'],
        i
          ? r.selectionSends[i - 1].after[stage].sequence + (i === 18 ? 2 : 0)
          : 6 + (stage === 'early' ? 4 : 0),
      );
      assert.equal(send.after[stage].marker, finals[stage].marker);
      assert.deepEqual(
        send.after[stage].rows,
        finals[stage].rows.slice(0, send.after[stage].count),
      );
    }
  }
  for (const prefix of ['selection', 'selection-held']) {
    const clear = r.selectionEvents.find(
      (e) => e.phase === prefix + '-clear' && e.type === 'click',
    );
    const down = r.selectionEvents.find(
      (e) => e.phase === prefix + '-drag' && e.type === 'mousedown',
    );
    assert(clear.trusted && clear.collapsed && clear.selection === '');
    assert(down.trusted && down.collapsed && down.selection === '');
    assert(clear.at < down.at);
    for (const role of ['icon', 'close']) {
      const events = r.selectionEvents.filter(
        (e) =>
          e.phase === prefix + '-' + role && ['mousedown', 'mouseup', 'click'].includes(e.type),
      );
      assert.deepEqual(
        events.map((e) => e.type),
        ['mousedown', 'mouseup', 'click'],
      );
      assert(events.every((e) => e.trusted && e.role === role));
    }
  }
  assert(
    r.nativeScripts
      .filter((s) => s.phase === 'install')
      .every((s) => s.returned && s.result && s.world === 2417),
  );
}
verify(report, ledger);
const mutations = [
  [
    '源引用混入正文但无译文标记',
    (r) => {
      r.selectionSnapshot.visibleText += ' ' + C.source;
    },
  ],
  [
    '丢一段原文',
    (r) => {
      r.selectionSnapshot.visibleText = C.source;
    },
  ],
  [
    '旧generation复用',
    (r) => {
      r.typedCalls[1].selectionOperation.generation = 1;
    },
  ],
  [
    '重复requestId',
    (r) => {
      r.typedCalls[1].requestId = r.typedCalls[0].requestId;
    },
  ],
  [
    '非p0单项',
    (r) => {
      r.typedCalls[0].paragraphs[0].id = 'p1';
    },
  ],
  [
    '错误源语种',
    (r) => {
      r.typedCalls[0].sourceLanguage = 'ja';
    },
  ],
  [
    '跨用途',
    (r) => {
      r.typedCalls[0].inputOperation = {};
    },
  ],
  [
    '少cancel回执',
    (r) => {
      r.operations = r.operations.filter((o) => !o.channel.endsWith(':cancel-selection'));
    },
  ],
  [
    'cancel未成功',
    (r) => {
      r.operations.find((o) => o.channel.endsWith(':cancel-selection')).ok = false;
    },
  ],
  [
    '晚浮层再现',
    (r) => {
      r.selectionLastUi.modal = true;
    },
  ],
  [
    '晚图标残留',
    (r) => {
      r.selectionLastUi.icon = true;
    },
  ],
  [
    '晚结果残留',
    (r) => {
      r.selectionLastUi.result = 'late';
    },
  ],
  [
    '第二源被写',
    (r) => {
      r.selectionLastUi.held += 'modified';
    },
  ],
  [
    '缺实际晚释放',
    (_r, a) => {
      a.released = [0];
    },
  ],
  [
    '错取消请求',
    (_r, a) => {
      a.aborted = [0];
    },
  ],
  [
    '原始安装失败',
    (r) => {
      r.nativeScripts.find((s) => s.phase === 'install').result = false;
    },
  ],
  [
    '实际投递缺晚观察',
    (r) => {
      r.selectionSends[0].observed.late = false;
    },
  ],
  [
    'CDP返回但无echo',
    (r) => {
      delete r.selectionSends[0].echo;
    },
  ],
  [
    'CDP复用旧echo',
    (r) => {
      r.selectionSends[1].echo = r.selectionSends[0].echo;
    },
  ],
  [
    'document观察被伪造',
    (r) => {
      r.selectionDelivery.final.early.rows[11].trusted = false;
    },
  ],
  [
    '两world marker相同',
    (r) => {
      r.selectionDelivery.final.late.marker = r.selectionDelivery.final.early.marker;
    },
  ],
  [
    '拖选未始于空区',
    (r) => {
      r.selectionDrags[0].startedCollapsed = false;
    },
  ],
  [
    '首清区未折叠',
    (r) => {
      r.selectionClears[0].collapsed = false;
    },
  ],
];
for (const key of Object.keys(report.checks))
  mutations.push([
    '缺门:' + key,
    (r) => {
      r.checks[key] = false;
    },
  ]);
for (const [name, mutate] of mutations) {
  const r = structuredClone(report),
    a = structuredClone(ledger);
  mutate(r, a);
  assert.throws(() => verify(r, a), name);
}
for (const capture of report.captures) assert.equal(hash(capture.file), capture.sha256);
assert.equal(fs.readFileSync(path.join(root, 'release-1'), 'utf8'), 'release');
const output = {
  status: 'PASS',
  qualification: '有限划词原UI原件审核，网络覆盖缺口单列，不是整体P0–P5验收',
  evidence: root,
  bindingCount: Object.keys(input.binding).length,
  archivedToolCount: Object.keys(archives).length,
  changedArchivedTools,
  gates: 16,
  nativeCommands: 48,
  earlyRows: 220,
  lateRows: 216,
  lateWindowEvents: 108,
  rejectedEvidenceMutations: mutations.length,
  sourceBodyOccurrences: 2,
  accounting: ledger,
  uiErrors: report.uiErrors.length,
  nativeRunsByReviewer: 0,
  networkCallsByReviewer: 0,
  limitations: [
    'Chromium网络harness监听被生产file安全监听覆盖，local=0与本机请求账本不等；denied=0不能证明全局零外网。Node fetch只允许本机替身，Node http/https全部拒绝。',
    '源文两次是fixture h1和p，原浮层源引用及译文均不在SourceSnapshot正文。',
    '已abort后release时response.destroyed，未发出成功晚包；不证明不可取消服务的实际晚包。',
    'cancel回执及持有请求连接关闭可证明本场撤销；旧票据重放拒绝复用获批代码测试，未新增native重放。',
    '所有者DOM观察包括已知icon/modal及close/result；不冒称穷举所有document节点内存泄漏。',
  ],
};
if (process.argv[3])
  fs.writeFileSync(path.resolve(process.argv[3]), JSON.stringify(output, null, 2) + '\n', {
    flag: 'wx',
  });
process.stdout.write(JSON.stringify(output, null, 2) + '\n');

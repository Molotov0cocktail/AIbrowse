/* global structuredClone */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Offline review of one frozen run. No app launch, input injection or evidence rewrite.
const root = path.resolve(process.argv[2]);
const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const input = read('input.json');
const result = read('result.json');
const summary = read('summary.json');
const execution = read('execution.json');
const accounting = read('accounting.json');
const archives = read('bound-tools.json');
assert.equal(input.scenario, 'input');
assert.equal(input.mode, 'FULL');
for (const [file, digest] of Object.entries(input.binding)) assert.equal(hash(file), digest, file);
for (const [file, archived] of Object.entries(archives)) {
  assert.equal(archived.sha256, input.binding[file]);
  assert.equal(hash(path.join(root, archived.file)), archived.sha256, file);
}
assert.deepEqual(summary.execution, execution);
assert.deepEqual(summary.accounting, accounting);
assert.deepEqual(read('live-accounting.json'), accounting);
assert.equal(summary.realProviderCalls, 0);
assert.equal(summary.stable, true);
const { evaluateInputUi, INPUT_UI_CHECKS, INPUT_UI_SEGMENTS } = await import(
  pathToFileURL(path.join(root, 'bound-tools/input-ui-result.mjs'))
);
assert(evaluateInputUi(result, execution, true, accounting));
assert.equal(summary.status, 'PASS');

function verify(report, ledger) {
  assert(evaluateInputUi(report, execution, true, ledger));
  assert.equal(Object.keys(report.checks).length, 20);
  assert.equal(report.network.provider, 5);
  assert.equal(ledger.requests, 7);
  assert.deepEqual(ledger.aborted, [2, 3, 4]);
  assert.deepEqual(ledger.released, [0, 1, 2, 3, 4]);
  assert.equal(new Set(report.typedCalls.map((call) => call.requestId)).size, 5);
  assert.deepEqual(
    report.typedCalls.map((call) => call.inputOperation.generation),
    [1, 2, 3, 4, 5],
  );
  for (const [index, call] of report.typedCalls.entries()) {
    assert.deepEqual(Object.keys(call).sort(), [
      'inputOperation',
      'paragraphs',
      'requestId',
      'sourceLanguage',
      'targetLanguage',
    ]);
    assert.deepEqual(call.paragraphs, [{ id: 'p0', text: INPUT_UI_SEGMENTS[index] }]);
    assert.equal(call.sourceLanguage, 'en');
    assert.deepEqual(ledger.batches[index], {
      sourceLanguage: call.sourceLanguage,
      targetLanguage: call.targetLanguage,
      paragraphs: call.paragraphs,
    });
  }
  const translationReplies = report.operations.filter(
    (row) => row.channel === 'translation-content:translate',
  );
  assert.deepEqual(
    translationReplies.map((row) => [row.returned, row.ok]),
    [
      [true, true],
      [true, true],
      [true, false],
      [true, false],
      [true, false],
    ],
  );
  const cancellations = report.operations.filter(
    (row) => row.channel === 'translation-content:cancel-input',
  );
  assert.equal(cancellations.length, 6);
  assert(cancellations.every((row) => row.returned && row.ok));

  assert.equal(report.clicks.length, 15);
  for (const click of report.clicks) {
    assert(click.actual.pathRegistered && click.actual.pathCurrent && click.actual.state.same);
    assert.deepEqual(
      click.sends.map((send) => send.type),
      ['mouseMove', 'mouseDown', 'mouseUp'],
    );
    for (const [index, send] of click.sends.entries()) {
      assert.equal(send.transport, 'electron');
      assert(send.before.ready && send.after.ready);
      if (send.before.traced) {
        assert.equal(send.before.paused, false);
        assert.equal(send.before.owned, send.before.resumed);
        assert.equal(send.before.debuggerPauses, send.before.debuggerResumes);
      }
      assert(send.atMs <= send.returnedAtMs && send.returnedAtMs <= send.deliveredAtMs);
      if (index > 0) assert(click.sends[index - 1].after.atMs <= send.atMs);
      const received = click.events
        .slice(send.eventCountBefore)
        .find((event) => event.type === send.type.toLowerCase());
      assert(received?.trusted && received.expected);
      assert.equal(received.clientX, click.point.x);
      assert.equal(received.clientY, click.point.y);
      assert(received.receivedAtMs >= send.atMs && received.receivedAtMs <= send.deliveredAtMs);
    }
    assert(click.events.some((event) => event.type === 'click' && event.trusted && event.expected));
  }
  const chip = report.clicks.filter(
    (click) => click.selector === '[class$="-input-target-lang-chip"]',
  );
  const undo = report.clicks.filter(
    (click) => click.selector === '[class$="-input-target-lang-bar-undo"]',
  );
  assert.equal(chip.length, 2);
  assert.equal(undo.length, 2);
  for (const [index, click] of undo.entries()) {
    assert.equal(click.label, '撤销');
    assert.equal(click.shadowHost, '[class*="-input-target-lang-bar-host"]');
    assert(chip[index].actual.receivedAtMs < click.actual.receivedAtMs);
  }

  assert.equal(report.inputDebugger.active, false);
  assert.equal(report.inputDebugger.truncated, false);
  assert.equal(report.inputDebugger.pauses, 13);
  assert.equal(report.inputDebugger.resumes, 13);
  assert.equal(report.inputTrace.totalOwnedPauses, 13);
  assert.equal(report.inputTrace.resumed, 13);
  assert.deepEqual(report.inputTrace.errors, []);
  assert.deepEqual(report.pausedErrors, []);
  assert(
    report.nativeScripts.some(
      (row) =>
        row.phase === 'install' &&
        row.returned &&
        row.result &&
        row.world === 2417 &&
        row.sourceSha256 === report.inputTrace.sourceSha256,
    ),
  );
  for (const kind of ['remember', 'after-write', 'bindBar', 'canExpand']) {
    const rows = report.inputTrace.pauses.filter((row) => row.kind === kind);
    assert(rows.length > 0);
    assert(rows.every((row) => !row.base.exception && row.lifecycle.values.lifeCurrent));
  }
  for (const id of ['value', 'area']) {
    const events = report.inputs.filter((event) => event.id === id);
    const firstShortcut = events.findIndex(
      (event) => event.event === 'keydown' && event.key === 'i' && event.alt && event.trusted,
    );
    assert(firstShortcut >= 0);
    const changes = events
      .slice(firstShortcut)
      .filter((event) => event.event === 'input')
      .slice(0, 2);
    assert.deepEqual(
      changes.map((event) => [event.trusted, event.length]),
      [
        [true, 49],
        [true, 39],
      ],
    );
  }
  assert(
    report.inputs.some(
      (event) =>
        event.id === 'password' && event.event === 'input' && event.trusted && event.length === 26,
    ),
  );
  assert(
    report.inputs.some(
      (event) =>
        event.id === 'password' &&
        event.key === 'i' &&
        event.alt &&
        event.trusted &&
        event.length === 26,
    ),
  );
  assert(
    report.inputs.some(
      (event) => event.id === 'value' && event.key === 'i' && event.alt && event.trusted === false,
    ),
  );
  const reused = report.focusReuse.filter((row) => row.reused);
  assert.equal(reused.length, 3);
  for (const row of reused) {
    assert(row.barrier.ready);
    for (const state of [row.before, row.after]) {
      assert(
        state.eligible &&
          state.registeredSame &&
          state.editable &&
          state.connected &&
          state.visible &&
          state.focused &&
          state.active &&
          state.enabled,
      );
      assert(!state.disabled && !state.readOnly);
    }
  }
  const held = reused.find((row) => row.before.hitKind === 'input-loading');
  assert.equal(held.before.value, 'Hold old synthetic sentence.');
  assert.equal(held.after.value, held.before.value);
  assert.equal(held.after.hitKind, 'input-loading');
  assert.equal(report.focusReuse[6].before.value, 'New synthetic sentence.');
  assert.equal(report.focusReuse[7].before.value, 'Hold replacement synthetic sentence.');
  assert(
    report.inputCursors.every(
      (row) =>
        row.after.start === row.after.length &&
        row.after.end === row.after.length &&
        row.after.selectedChars === 0,
    ),
  );

  const snapshot = report.sourceSnapshot;
  assert.equal(snapshot.meta.readyState, 'complete');
  assert.equal(snapshot.meta.degraded, 'none');
  assert.equal(snapshot.inputs[0].value, '合成译文 zh-CN A green bicycle waits near the library');
  assert.equal(snapshot.inputs.find((row) => row.type === 'password').value, undefined);
  const { inputs, ...source } = snapshot;
  assert.equal(JSON.stringify(source).includes('合成译文'), false);
  assert.equal(inputs.length, 3);
  assert(snapshot.visibleText.includes('A green bicycle waits near the library.'));
  return {
    trustedClicks: report.clicks.length,
    originalChipAndUndoClicks: chip.length + undo.length,
    pauseResumePairs: 13,
    checkedInputEvents: report.inputs.length,
    reusedFocus: reused.length,
  };
}
const facts = verify(result, accounting);
const mutations = [
  [
    '取消索引重复',
    (_r, a) => {
      a.aborted = [2, 2, 2];
    },
  ],
  [
    '缺晚释放',
    (_r, a) => {
      a.released.pop();
    },
  ],
  [
    '操作重用',
    (r) => {
      r.typedCalls[1].inputOperation.operationId = r.typedCalls[0].inputOperation.operationId;
    },
  ],
  [
    '错误冻结语种',
    (r) => {
      r.typedCalls[2].targetLanguage = 'ja';
    },
  ],
  [
    '另一用途冒充',
    (r) => {
      r.typedCalls[0].hoverOperation = {};
    },
  ],
  [
    '芯片无up',
    (r) => {
      r.clicks[6].events = r.clicks[6].events.filter((e) => e.type !== 'mouseup');
    },
  ],
  [
    '撤销合成click',
    (r) => {
      r.clicks[7].actual.trusted = false;
    },
  ],
  [
    'up早于down恢复',
    (r) => {
      r.clicks[6].sends[2].atMs = r.clicks[6].sends[1].atMs;
    },
  ],
  [
    '恢复仍暂停',
    (r) => {
      r.clicks[6].sends[2].before.paused = true;
    },
  ],
  [
    '焦点复用失去身份',
    (r) => {
      r.focusReuse[5].after.registeredSame = false;
    },
  ],
  [
    '密码无实际快捷键',
    (r) => {
      r.inputs = r.inputs.filter((e) => e.id !== 'password' || e.key !== 'i');
    },
  ],
  [
    'textarea未恢复原值',
    (r) => {
      r.inputs.find((e) => e.id === 'area' && e.event === 'input' && e.length === 49).length = 39;
    },
  ],
  [
    'source混入译文',
    (r) => {
      r.sourceSnapshot.visibleText += '合成译文';
    },
  ],
];
for (const name of INPUT_UI_CHECKS)
  mutations.push([
    '缺门:' + name,
    (r) => {
      r.checks[name] = false;
    },
  ]);
for (const [name, mutate] of mutations) {
  const r = structuredClone(result),
    a = structuredClone(accounting);
  mutate(r, a);
  assert.throws(() => verify(r, a), name);
}
const compiled = await build({
  entryPoints: ['src/main/ai/context-builder.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const serializationSha = createHash('sha256').update(compiled.outputFiles[0].text).digest('hex');
assert.equal(serializationSha, result.contextSerialization.sha256);
const block = module.exports.serializeUntrustedBlock(result.sourceSnapshot, 'snapshot', [
  { name: 'inputs', content: JSON.stringify(result.sourceSnapshot.inputs) },
]);
assert(block.includes('<section name="inputs" kind="current-ui" source_trust="unverified"'));
assert(block.includes('合成译文 zh-CN'));
for (const capture of result.captures) assert.equal(hash(capture.file), capture.sha256);
for (const index of [2, 3, 4])
  assert.equal(fs.readFileSync(path.join(root, 'release-' + index), 'utf8'), 'release');
const report = {
  status: 'PASS',
  scope: '普通input/textarea整框原Alt+I→目标chip展开→原Undo及编辑/移焦/导航取消限定原件审核',
  baseline: '6698616c90022a791535ecc92af710a3fa5b4ea6',
  evidence: root,
  bindingCount: Object.keys(input.binding).length,
  archivedToolCount: Object.keys(archives).length,
  checks: INPUT_UI_CHECKS.length,
  facts,
  discriminatingMutations: mutations.length,
  accounting,
  serializationSha,
  screenshots: result.captures,
  uiErrors: result.uiErrors,
  realProviderCallsByReviewer: 0,
  nativeRunsByReviewer: 0,
  modelActual: '工具未回显，无法验证',
  boundaries: [
    '工具注入Electron可信事件及insertText，非物理键盘或OS IME。',
    'settings以受控profile建立；原鼠标模式开关真实操作，其余设置初始化不计原UI资格。',
    '两张PNG仅显示原鼠标设置和input译文/chip；textarea和Undo视觉不单独截图，行为由原件事件/值断言核验。',
    '取消后释放的是已中止loopback响应；不能冒充恶意服务绕过abort仍送达成功回包。',
    '晚值与导航URL/新文档就绪由绑定harness直接读取和严格断言；原件不保存逐次值/导航单独时间线。',
    '不覆盖retarget真实重选、多行/选区/双语等全部输入模式、CE完整原UI、物理IME或整个P0–P5。',
    'UI错误仍有unsupported/device-settings，启动有维护准入handler错误；不声称零错误。',
  ],
};
if (process.argv[3])
  fs.writeFileSync(path.resolve(process.argv[3]), JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
  });
process.stdout.write(
  JSON.stringify({
    status: report.status,
    bindingCount: report.bindingCount,
    archivedToolCount: report.archivedToolCount,
    facts,
    discriminatingMutations: mutations.length,
  }) + '\n',
);

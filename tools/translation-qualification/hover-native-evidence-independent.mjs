/* global structuredClone */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { evaluateHoverUi } from './hover-ui-result.mjs';

// Offline review only: never launches the app, sends input, or rewrites run evidence.
const root = path.resolve(process.argv[2]);
const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const input = read('input.json'),
  result = read('result.json'),
  summary = read('summary.json'),
  accounting = read('accounting.json'),
  execution = read('execution.json');
assert.equal(input.scenario, 'hover');
assert.equal(input.mode, 'FULL');
assert.equal(summary.stable, true);
assert.deepEqual(summary.accounting, accounting);
assert.deepEqual(summary.execution, execution);
assert(evaluateHoverUi(result, execution, summary.stable, accounting));
assert.equal(summary.realProviderCalls, 0);

const drift = Object.entries(input.binding).flatMap(([file, expected]) => {
  const actual = fs.existsSync(file) ? hash(file) : null;
  return actual === expected ? [] : [{ file, expected, actual }];
});
assert(drift.every(({ file }) => file === 'src/main/translation/ui-local-backup-patch.ts'));
const review = JSON.parse(
  fs.readFileSync(path.join(root, '..', 'hover-keyboard-cancel-independent-review.json'), 'utf8'),
);
for (const file of [
  'src/main/translation/client-hover-guard.ts',
  'src/main/translation/client-hover-guard.test.ts',
  'src/main/translation/client-hover-patch.ts',
]) {
  assert.equal(input.binding[file], review.bindings.find((row) => row.path === file).sha256);
  assert.equal(input.binding[file], hash(file));
}
for (const capture of result.captures) assert.equal(hash(capture.file), capture.sha256);
assert(
  result.nativeScripts.some(
    (row) =>
      row.phase === 'install' &&
      row.returned &&
      row.sourceSha256 === result.hoverTrace.sourceSha256,
  ),
);
assert.equal(result.hoverTrace.totalOwnedPauses, result.hoverTrace.resumed);
assert.equal(result.hoverDebugger.pauses, result.hoverDebugger.resumes);
assert.equal(result.hoverDebugger.active, false);
assert.deepEqual(result.hoverTrace.errors, []);
assert.deepEqual(result.pausedErrors, []);
assert.deepEqual(result.hoverHeldCleanup, { removed: 3 });

function verifyTimeline(report) {
  const sends = report.hoverSends,
    events = report.hoverEvents;
  assert.equal(sends.length, 13);
  assert.equal(events.length, 16);
  assert(events.slice(0, 3).every((event) => event.trusted === false));
  for (let index = 0; index < sends.length; index++) {
    const sent = sends[index],
      event = events[index + 3];
    assert.equal(sent.eventCountBefore, index + 3);
    assert.equal(sent.transport, 'cdp');
    assert.equal(event.trusted, true);
    assert.equal(event.type, sent.phase.split(':')[0].toLowerCase());
    assert(event.receivedAtMs >= sent.atMs && event.receivedAtMs <= sent.deliveredAtMs);
    assert(sent.before.ready && sent.after.ready && !sent.before.paused && !sent.after.paused);
  }
  const send = sends.at(-1),
    event = events.at(-1);
  assert.equal(event.type, 'mousemove');
  assert.equal(event.clientX, 10);
  assert.equal(event.clientY, 10);
  const [before, after, late] = report.hoverHeldDom;
  assert.deepEqual(
    report.hoverHeldDom.map((row) => row.phase),
    ['before-cancel', 'after-cancel', 'after-late-release'],
  );
  assert(before.atMs < send.atMs && send.deliveredAtMs < after.atMs && after.atMs < late.atMs);
  assert.equal(before.value.childCount, 2);
  assert(before.value.descendants.some((node) => node.class.includes('loading-spinner')));
  for (const phase of [after, late]) {
    assert.equal(phase.value.text, 'Hold old synthetic sentence.');
    assert.equal(phase.value.innerText, 'Hold old synthetic sentence.');
    assert.equal(phase.value.childCount, 1);
    assert.equal(phase.value.firstChildOriginal, true);
    assert.equal(phase.value.truncated, false);
    assert.deepEqual(phase.value.descendants, []);
  }
  const cancellations = report.operations.filter(
    (row) => row.channel === 'translation-content:cancel-hover',
  );
  assert.equal(cancellations.length, 2);
  assert(cancellations.every((row) => row.returned && row.ok));
  return {
    sendAtMs: send.atMs,
    eventObservedAtMs: event.receivedAtMs,
    deliveredAtMs: send.deliveredAtMs,
    cleanedObservedAtMs: after.atMs,
    lateReleasedObservedAtMs: late.atMs,
    cleanupObservationAfterSendMs: after.atMs - send.atMs,
    cleanupObservationAfterEventMs: after.atMs - event.receivedAtMs,
    additionalInputAfterFinalMove: events.slice(send.eventCountBefore + 1).length,
  };
}
const timeline = verifyTimeline(result);
for (const change of [
  (value) => value.hoverEvents.push({ ...value.hoverEvents.at(-1), receivedAtMs: 99999 }),
  (value) => {
    value.hoverHeldDom[1].value = value.hoverHeldDom[0].value;
  },
  (value) => {
    value.operations = value.operations.filter(
      (row) => row.channel !== 'translation-content:cancel-hover',
    );
  },
]) {
  const changed = structuredClone(result);
  change(changed);
  assert.throws(() => verifyTimeline(changed));
}
process.stdout.write(
  JSON.stringify(
    {
      verdict: 'PASS',
      run: root,
      checks: Object.keys(result.checks).length,
      boundFiles: Object.keys(input.binding).length,
      currentDrift: drift,
      timeline,
      requests: accounting.requests,
      syntheticProviderCalls: accounting.providerCalls,
      realProviderCalls: summary.realProviderCalls,
      execution,
      recordedStable: summary.stable,
      trace: {
        pauses: result.hoverTrace.totalOwnedPauses,
        resumes: result.hoverTrace.resumed,
        lastObservedAtMs: result.hoverTrace.pauses.at(-1).observedAtMs,
        loadingPrivatePoints: result.hoverTrace.pauses.filter((row) =>
          row.kind.startsWith('loading-'),
        ).length,
      },
      evidenceHashes: Object.fromEntries(
        ['input.json', 'result.json', 'summary.json', 'accounting.json', 'execution.json'].map(
          (name) => [name, hash(path.join(root, name))],
        ),
      ),
      negativeControls: 3,
      limits: [
        '真实Chromium可信事件由CDP注入，不是物理鼠标键盘操作证明；Provider为loopback替身。',
        'FULL模式没有loading内部断点，cancel-hover没有精确时间戳；时间只表示DOM清理已经被观测的上界，不是guard内部耗时。',
        '固定夹具原UI的Alt翻译、还原、来源投影、移开取消及晚响应无写回通过；不扩展为所有模式、通用网站、真实服务质量或完整P0-P5通过。',
        '历史8f及102c失败/因果不足保持，本次不倒推其完整根因。',
        '当前唯一ui-local-backup-patch后继漂移不覆盖；原件仍绑定当场构建。',
      ],
    },
    null,
    2,
  ) + '\n',
);

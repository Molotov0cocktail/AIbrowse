/* global structuredClone */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import C from './subtitle-preferences-contract.cjs';
import diagnostics from './input-ui-diagnostic.cjs';
import {
  subtitlePreferencesIssues,
  requiredChecks,
  classifySubtitlePreferenceBegins,
} from './subtitle-preferences-result.mjs';

test('固定popup双footer按实际设置文字唯一命中；重复/缺失拒绝且媒体唯一性不变', async () => {
  const source = fs.readFileSync(
    new URL('./subtitle-preferences-scenario.cjs', import.meta.url),
    'utf8',
  );
  const expression = /const nativeClick = ([\s\S]*?);\n {2}let firstPopup/u.exec(source)?.[1];
  assert.equal(typeof expression, 'string');
  const run = async (texts, selector) => {
    const calls = [],
      document = {
        querySelectorAll: (actual) => {
          assert.equal(actual, selector);
          return texts.map((textContent) => ({ textContent }));
        },
      };
    const wc = { executeJavaScript: async (code) => vm.runInNewContext(code, { document }) };
    const nativeClick = vm.runInNewContext('(' + expression + ')', {
      until: async (_label, read) => {
        const value = await read();
        if (!value) throw Error('唯一实际控件未出现');
        return value;
      },
      click: async (page, label, actual) =>
        calls.push({ samePage: page === wc, label, selector: actual }),
    });
    await nativeClick(wc, selector);
    return calls;
  };
  assert.deepEqual(await run([' 设置 ', ' 更多设置 '], '.footer-link-btn'), [
    { samePage: true, label: '设置', selector: '.footer-link-btn' },
  ]);
  await assert.rejects(run(['设置', '设置'], '.footer-link-btn'));
  await assert.rejects(run(['更多设置'], '.footer-link-btn'));
  assert.deepEqual(await run([' Seek first cue '], C.controls.first), [
    { samePage: true, label: 'Seek first cue', selector: C.controls.first },
  ]);
  await assert.rejects(run(['Seek first cue', 'Seek first cue'], C.controls.first));
});
const clone = (x) => structuredClone(x);
const sha = (n) => String(n).repeat(64);
const execution = { exitCode: 0, forced: false };
test('实际第二场CAS缺省generalRule插入位置不同仍只改变指定布尔值', () => {
  const { r, accounting } = fixture(),
    p = r.subtitlePreferences;
  // Exact nonsensitive settings projection and key order observed in preferences run 2c4b4185.
  const before = {
    popupMode: 'full',
    enableInputTranslation: true,
    enableInputTranslationWithoutTriggerKey: false,
    inputTranslationMode: 'translation',
    inputTargetLanguage: 'zh-CN',
    inputTranslationService: 'aibrowse-model',
    subtitleTranslateService: 'aibrowse-model',
    service: 'aibrowse-model',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: false },
  };
  const after = {
    popupMode: 'full',
    enableInputTranslation: true,
    enableInputTranslationWithoutTriggerKey: false,
    inputTranslationMode: 'translation',
    inputTargetLanguage: 'zh-CN',
    inputTranslationService: 'aibrowse-model',
    subtitleTranslateService: 'aibrowse-model',
    generalRule: { 'subtitleRule.add': { autoEnableSubtitle: false } },
    service: 'aibrowse-model',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: false },
  };
  p.initialSettings.settings.values = clone(before);
  let prior = before;
  for (const [index, row] of p.saves.entries()) {
    row.before.settings.values = clone(prior);
    const value = index === 0 ? clone(after) : clone(prior);
    value.generalRule['subtitleRule.add'][row.key === 'auto' ? 'autoEnableSubtitle' : 'disabled'] =
      row.desired;
    row.after.settings.values = value;
    prior = value;
  }
  p.finalSettings.settings.values = clone(prior);
  assert.deepEqual(subtitlePreferencesIssues(r, execution, true, accounting), []);
  const foreign = vm.runInNewContext('(' + JSON.stringify({ r, accounting }) + ')');
  assert.deepEqual(subtitlePreferencesIssues(foreign.r, execution, true, foreign.accounting), []);
  const snapshot = r.subtitlePreferences.sourceSnapshots[0].snapshot;
  snapshot.meta = Object.fromEntries(Object.entries(snapshot.meta).reverse());
  assert.deepEqual(subtitlePreferencesIssues(r, execution, true, accounting), []);
  snapshot.buttons.reverse();
  assert.ok(
    subtitlePreferencesIssues(r, execution, true, accounting).includes('completeSourceExclusion'),
  );
  snapshot.buttons.reverse();
  snapshot.meta.extra = false;
  assert.ok(
    subtitlePreferencesIssues(r, execution, true, accounting).includes('completeSourceExclusion'),
  );
  delete snapshot.meta.extra;
  const removed = snapshot.meta.readyState;
  delete snapshot.meta.readyState;
  assert.ok(
    subtitlePreferencesIssues(r, execution, true, accounting).includes('completeSourceExclusion'),
  );
  snapshot.meta.readyState = removed;
  r.subtitlePreferences.saves[0].after.settings.values.service = 'google';
  assert.ok(
    subtitlePreferencesIssues(r, execution, true, accounting).includes('casOnlyPreference-0'),
  );
});
function fixture() {
  const setting = (n, auto, disabled) => ({
    origin: 'atomic-state-v1',
    generation: n + 1,
    manifestSha256: sha(n),
    blockSha256: sha(n),
    settings: {
      revision: n,
      values: {
        subtitleTranslateService: 'aibrowse-model',
        generalRule: { 'subtitleRule.add': { autoEnableSubtitle: auto, disabled } },
      },
    },
  });
  const control = (key, checked) => ({
    id: C.ids[key],
    name: C.ids[key],
    checked,
    text: key === 'auto' ? '自动开启字幕' : '永久禁用字幕',
    selector: 'label[for=' + JSON.stringify(C.ids[key]) + ']',
  });
  const media = (time, caption) => ({
    url: 'http://127.0.0.1:49152/fixture',
    bounded: true,
    videoVisible: true,
    videoCount: 1,
    baselineTitle: C.baselineTitle,
    baselineText: C.baselineText,
    media: {
      paused: true,
      busy: false,
      seeking: false,
      error: null,
      lastError: null,
      eventOverflow: false,
      eventSequence: 3,
      currentSrc: 'http://127.0.0.1:49152/subtitle-media/media-a.webm',
      currentTime: time,
      duration: 24,
      videoWidth: 320,
      videoHeight: 180,
      readyState: 4,
      playbackRate: 1,
      tracks: [
        { kind: 'subtitles', language: 'en', mode: 'hidden', cues: clone(C.cues) },
        { mode: 'disabled' },
        { mode: 'disabled' },
      ],
    },
    captions: caption
      ? [
          {
            connected: true,
            visible: true,
            sourceVisible: true,
            targetVisible: true,
            source: C.cues[0].text,
            target: C.targetPrefix + C.cues[0].text,
          },
        ]
      : [],
  });
  const before = setting(0, true, false),
    r = {
      completed: true,
      willQuit: true,
      error: null,
      mode: 'FULL',
      checks: Object.fromEntries(requiredChecks.map((k) => [k, true])),
      clicks: [],
      nativeScripts: [
        {
          pageId: 1,
          phase: 'install',
          world: 2417,
          returned: true,
          result: true,
          sourceSha256: sha(0),
        },
      ],
      subtitleBegins: [],
      subtitleCancels: [],
      typedCalls: [],
      network: { denied: 0, local: 4 },
      networkAdmission: {
        version: 1,
        sessions: 3,
        productionRegistrations: 2,
        unsupportedRegistrations: 0,
        productionDenials: 0,
        callbackFailures: 0,
      },
      uiErrors: [],
      pageErrors: [],
      pausedErrors: [],
      uiErrorsOverflow: false,
      pageErrorsOverflow: false,
    };
  const p = (r.subtitlePreferences = {
    qualificationScope: C.qualificationScope,
    explicitCapabilitySetup: false,
    elapsedMs: 12000,
    initialSettings: before,
    initialControls: { auto: control('auto', true), disabled: control('disabled', false) },
    reopenedControls: { auto: control('auto', false), disabled: control('disabled', false) },
    saves: [],
    samples: [],
    sourceSnapshots: [
      { phase: 'on', snapshot: { visibleText: C.baselineTitle + ' ' + C.baselineText } },
    ],
    surfaces: Array.from({ length: 6 }, (_, i) => ({ pageId: i + 2, destroyed: true })),
    nativeLedger: {
      controls: Array.from({ length: 10 }, () => ({ trusted: true })),
      events: ['seeking', 'seeked', 'play', 'pause', 'timeupdate'].map((type) => ({
        type,
        trusted: true,
      })),
    },
    held: { index: 1 },
    cancelObserved: { index: 1, aborted: [1] },
  });
  let prior = before,
    auto = true,
    disabled = false;
  for (const [i, [key, desired]] of [
    ['auto', false],
    ['auto', true],
    ['disabled', true],
    ['disabled', false],
    ['auto', false],
  ].entries()) {
    if (key === 'auto') auto = desired;
    else disabled = desired;
    const after = setting(i + 1, auto, disabled),
      target = control(key, !desired),
      install = {
        pageId: 1,
        phase: 'install',
        world: 2417,
        returned: true,
        result: true,
        sourceSha256: sha(i + 1),
      };
    r.nativeScripts.push(install);
    r.clicks.push({
      label: target.text,
      selector: target.selector,
      actual: { trusted: true, expected: true, receivedAtMs: i * 1000 + 10 },
      events: ['mousedown', 'mouseup', 'click'].map((type) => ({ type, trusted: true })),
    });
    p.saves.push({
      key,
      desired,
      before: prior,
      after,
      target,
      readback: control(key, desired),
      clickIndex: i,
      observation: {
        overflow: false,
        rows: [
          { id: C.ids[key], name: C.ids[key], checked: desired, trusted: true, type: 'change' },
        ],
      },
      installBefore: i + 1,
      installAfter: i + 2,
      install,
    });
    prior = after;
  }
  p.finalSettings = prior;
  for (const [i, phase] of [
    'initial',
    'off',
    'on',
    'pause-before',
    'pause-after',
    'disabled',
    'held',
    'cancelled',
    'late-release',
  ].entries()) {
    const n = i < 2 ? 0 : i < 6 ? 1 : 2;
    p.samples.push({
      phase,
      value: media(i === 0 ? 0 : 0.87, i >= 2 && i <= 4),
      counts: { typed: n, provider: n, begins: n },
    });
  }
  for (let i = 0; i < 2; i++) {
    const operationId = 'op' + i,
      generation = i + 1;
    r.subtitleBegins.push({
      authority: 1,
      returned: true,
      payload: { operationId, sourceLanguage: 'en', targetLanguage: C.target, cues: clone(C.cues) },
      grant: { operationId, generation, service: 'aibrowse-model', targetLanguage: C.target },
    });
    r.typedCalls.push({
      authority: 1,
      requestId: 'request' + i,
      subtitleOperation: { operationId, generation },
      sourceLanguage: 'en',
      targetLanguage: C.target,
      mediaTime: 0.87,
      paragraphs: [{ id: 'a1', text: C.cues[0].text }],
    });
  }
  const accounting = {
    requests: 6,
    rejected: 0,
    realProviderCalls: 0,
    providerCalls: 2,
    providerConcurrent: 0,
    maxProviderConcurrent: 1,
    batches: clone(r.typedCalls),
    aborted: [1],
    released: [0, 1],
  };
  p.sourceSnapshots[0].snapshot = {
    url: 'http://127.0.0.1:49152/fixture',
    title: 'Subtitle qualification',
    visibleText:
      'Subtitle qualification page Baseline page text stays readable. Seek first cueSeek final cueSeek overlap Rate 0.5Rate 2Play briefly then pausePause',
    headings: [{ level: 1, text: C.baselineTitle }],
    links: [],
    buttons: [
      'Seek first cue',
      'Seek final cue',
      'Seek overlap',
      'Rate 0.5',
      'Rate 2',
      'Play briefly then pause',
      'Pause',
    ].map((text, i) => ({ id: 'el-' + i, text })),
    meta: {
      capturedAt: 1,
      documentId: 2,
      readyState: 'complete',
      degraded: 'none',
      mainDocument: 'complete',
      warnings: [],
    },
    viewport: { scrollX: 0, scrollY: 0, width: 1280, height: 720 },
  };
  p.heldIntervalStart = {
    counts: clone(p.samples[5].counts),
    accounting: {
      ...clone(accounting),
      providerCalls: 1,
      batches: clone(accounting.batches.slice(0, 1)),
      aborted: [],
      released: [0],
      providerConcurrent: 0,
    },
  };
  p.beforeAutoOff = {
    authority: 1,
    index: 1,
    callIndex: 1,
    call: clone(r.typedCalls[1]),
    clickIndex: 4,
    observedAtMs: 4000,
    accounting: { ...clone(accounting), providerConcurrent: 1, aborted: [], released: [0] },
  };
  p.cancelObserved = {
    index: 1,
    aborted: [1],
    observedAtMs: 4020,
    accounting: { ...clone(accounting), released: [0] },
  };
  p.releaseObserved = { observedAtMs: 4030, accounting: clone(accounting) };
  p.nativeLedger = { events: [], controls: [] };
  let mediaTime = 0;
  const emit = (type) =>
    p.nativeLedger.events.push({
      type,
      sequence: p.nativeLedger.events.length + 1,
      at: p.nativeLedger.events.length + 1,
      currentTime: mediaTime,
      paused: type !== 'play',
      playbackRate: 1,
      error: null,
      lastError: null,
      trusted: true,
    });
  emit('loadedmetadata');
  for (const key of ['first', 'tick', 'first', 'tick', 'first', 'tick', 'tick', 'first', 'tick']) {
    const before = { currentTime: mediaTime, paused: true },
      eventSequence = p.nativeLedger.events.length;
    if (key === 'first') {
      mediaTime = 0.75;
      emit('seeking');
      emit('seeked');
    } else {
      emit('play');
      mediaTime += 0.11;
      emit('timeupdate');
      emit('pause');
    }
    p.nativeLedger.controls.push({
      id: C.controls[key].slice(1),
      trusted: true,
      before,
      after: { currentTime: mediaTime, paused: true, error: null, lastError: null },
      eventSequence,
      finishedSequence: p.nativeLedger.events.length,
    });
    r.clicks.push({
      selector: C.controls[key],
      actual: { trusted: true, expected: true },
      sends: ['mouseMove', 'mouseDown', 'mouseUp'].map((type) => ({
        type,
        transport: 'electron',
        atMs: 1,
        returnedAtMs: 2,
        deliveredAtMs: 3,
        before: { ready: true },
        after: { ready: true },
      })),
    });
  }
  return { r, accounting };
}
test('完整原件通过；关键证据变异必须拒绝', async (t) => {
  const { r, accounting } = fixture();
  assert.deepEqual(subtitlePreferencesIssues(r, execution, true, accounting), []);
  const mutations = {
    wrongId: (x) => {
      x.r.subtitlePreferences.saves[0].observation.rows[0].id = 'forged';
    },
    wrongText: (x) => {
      x.r.subtitlePreferences.samples[2].value.captions[0].target = '伪造译文';
    },
    clock: (x) => {
      x.r.typedCalls[0].mediaTime = null;
    },
    cas: (x) => {
      x.r.subtitlePreferences.saves[1].after.generation += 1;
    },
    gesture: (x) => {
      x.r.clicks[0].events[0].trusted = false;
    },
    change: (x) => {
      x.r.subtitlePreferences.saves[0].observation.rows[0].trusted = false;
    },
    blankLabel: (x) => {
      x.r.subtitlePreferences.saves[0].target.text = '';
    },
    install: (x) => {
      x.r.subtitlePreferences.saves[0].install.result = false;
    },
    legacy: (x) => {
      x.r.subtitlePreferences.initialSettings.settings.values.generalRule.enableSubtitle = true;
    },
    directory: (x) => {
      x.r.subtitleBegins[0].payload.cues[0].text += ' ';
    },
    paused: (x) => {
      x.r.subtitlePreferences.samples[4].value.media.currentTime += 0.1;
    },
    cancellation: (x) => {
      x.accounting.aborted = [];
    },
    lateWrite: (x) => {
      x.r.subtitlePreferences.samples[8].value.captions = clone(
        x.r.subtitlePreferences.samples[2].value.captions,
      );
    },
    budget: (x) => {
      x.accounting.requests = 101;
    },
    physical: (x) => {
      x.accounting.maxProviderConcurrent = 3;
    },
    source: (x) => {
      x.r.subtitlePreferences.sourceSnapshots[0].snapshot.visibleText += C.targetPrefix;
    },
    noSnapshot: (x) => {
      x.r.subtitlePreferences.sourceSnapshots = [];
    },
    uiError: (x) => {
      x.r.uiErrors.push('旧白名单亦拒绝');
    },
    missingErrors: (x) => {
      delete x.r.pausedErrors;
    },
    overflow: (x) => {
      x.r.pageErrorsOverflow = true;
    },
    count: (x) => {
      x.r.subtitlePreferences.samples[1].counts.typed = 1;
    },
    shutdown: (x) => {
      x.r.completed = false;
    },
    bound: (x) => {
      x.r.subtitlePreferences.samples[0].value.bounded = false;
    },
    heldAlreadyAborted: (x) => {
      x.r.subtitlePreferences.beforeAutoOff.accounting.aborted.push(1);
    },
    heldAlreadyReleased: (x) => {
      x.r.subtitlePreferences.beforeAutoOff.accounting.released.push(1);
    },
    heldNotPhysical: (x) => {
      x.r.subtitlePreferences.beforeAutoOff.accounting.providerConcurrent = 0;
    },
    heldOldIndex: (x) => {
      x.r.subtitlePreferences.held.index = 0;
      x.r.subtitlePreferences.beforeAutoOff.index = 0;
      x.r.subtitlePreferences.cancelObserved.index = 0;
    },
    heldWrongCall: (x) => {
      x.r.subtitlePreferences.beforeAutoOff.callIndex = 0;
    },
    heldWrongAuthority: (x) => {
      x.r.subtitlePreferences.beforeAutoOff.call.authority = 2;
    },
    heldWrongBatch: (x) => {
      x.r.subtitlePreferences.beforeAutoOff.accounting.batches[1].paragraphs[0].text = 'unrelated';
    },
    heldReleaseBeforeAbort: (x) => {
      x.r.subtitlePreferences.cancelObserved.accounting.released.push(1);
    },
    heldTimeoutWindow: (x) => {
      x.r.clicks[4].actual.receivedAtMs = 33011;
    },
    sourceOrdinaryPollution: (x) => {
      x.r.subtitlePreferences.sourceSnapshots[0].snapshot.visibleText += ' unrelated injected text';
    },
    reusedInstall: (x) => {
      const rows = x.r.subtitlePreferences.saves;
      for (const row of rows) {
        row.installBefore = 1;
        row.installAfter = 2;
        row.install = clone(rows[0].install);
      }
    },
    repeatedSurface: (x) => {
      for (const row of x.r.subtitlePreferences.surfaces) row.pageId = 2;
    },
    bareControlClaims: (x) => {
      x.r.subtitlePreferences.nativeLedger.controls = Array.from({ length: 10 }, () => ({
        trusted: true,
      }));
    },
    missingDelivery: (x) => {
      delete x.r.clicks[5].sends;
    },
    extraServiceChange: (x) => {
      x.r.subtitlePreferences.saves[0].after.settings.values.service = 'google';
    },
  };
  for (const [name, mutate] of Object.entries(mutations))
    await t.test(name, () => {
      const x = clone({ r, accounting });
      mutate(x);
      assert.ok(subtitlePreferencesIssues(x.r, execution, true, x.accounting).length > 0);
    });
  assert.ok(subtitlePreferencesIssues(r, execution, false, accounting).length > 0);
});
test('真实实例authority分组允许重装重置；同实例重复与越权关联拒绝', async (t) => {
  function resetFixture() {
    const f = fixture();
    for (let i = 0; i < 2; i++) {
      const b = f.r.subtitleBegins[i],
        call = f.r.typedCalls[i];
      b.authority = call.authority = i + 1;
      b.payload.operationId =
        b.grant.operationId =
        call.subtitleOperation.operationId =
          'subtitle_1';
      b.grant.generation = call.subtitleOperation.generation = 1;
      call.requestId = 'client_1';
    }
    f.r.subtitleCancels = [
      {
        authority: 1,
        returned: true,
        result: true,
        payload: { operationId: 'subtitle_1', generation: 1 },
      },
      { authority: 2, returned: true, result: false, payload: { operationId: 'not_granted_yet' } },
    ];
    f.r.subtitlePreferences.beforeAutoOff.call = clone(f.r.typedCalls[1]);
    f.r.subtitlePreferences.beforeAutoOff.authority = 2;
    return f;
  }
  const good = resetFixture();
  assert.deepEqual(subtitlePreferencesIssues(good.r, execution, true, good.accounting), []);
  const mutations = {
    repeatedOperation: (f) => {
      f.r.subtitleBegins[1].authority = 1;
    },
    repeatedRequest: (f) => {
      f.r.typedCalls[1].authority = 1;
    },
    nonIncreasingGeneration: (f) => {
      const b = f.r.subtitleBegins[1];
      b.authority = 1;
      b.payload.operationId = b.grant.operationId = 'other';
    },
    missingBeginAuthority: (f) => {
      delete f.r.subtitleBegins[0].authority;
    },
    missingCallAuthority: (f) => {
      delete f.r.typedCalls[0].authority;
    },
    missingCancelAuthority: (f) => {
      delete f.r.subtitleCancels[0].authority;
    },
    wrongAuthority: (f) => {
      f.r.typedCalls[0].authority = 3;
    },
    overflowAuthority: (f) => {
      f.r.subtitleBegins[0].authority = 1025;
    },
    zeroAuthority: (f) => {
      f.r.subtitleCancels[0].authority = 0;
    },
    cancelWrongAuthorityGrant: (f) => {
      f.r.subtitleCancels[0].authority = 3;
    },
    cancelWrongGeneration: (f) => {
      f.r.subtitleCancels[0].payload.generation = 2;
    },
    deniedCannotAuthorizeCall: (f) => {
      f.r.subtitleBegins[0].grant = null;
    },
    missingGrant: (f) => {
      delete f.r.subtitleBegins[0].grant;
    },
    badGrant: (f) => {
      f.r.subtitleBegins[0].grant = {};
    },
    incomplete: (f) => {
      f.r.subtitleBegins[0].returned = false;
    },
  };
  for (const [name, mutate] of Object.entries(mutations))
    await t.test(name, () => {
      const f = resetFixture();
      mutate(f);
      assert.ok(subtitlePreferencesIssues(f.r, execution, true, f.accounting).length);
    });
  const denied = resetFixture();
  denied.r.subtitleBegins.push({
    authority: 2,
    returned: true,
    grant: null,
    payload: { ...clone(denied.r.subtitleBegins[1].payload), operationId: 'denied_or_retired' },
  });
  assert.equal(
    classifySubtitlePreferenceBegins(denied.r.subtitleBegins).at(-1).outcome,
    'denied-or-retired-unattributed',
  );
  assert.deepEqual(subtitlePreferencesIssues(denied.r, execution, true, denied.accounting), []);
  denied.r.subtitleCancels.push({
    authority: 2,
    returned: true,
    result: true,
    payload: { operationId: 'denied_or_retired' },
  });
  assert.deepEqual(subtitlePreferencesIssues(denied.r, execution, true, denied.accounting), []);
});
test('空input取真实关联label并经共享定位器命中；空label拒绝', () => {
  const id = C.ids.auto,
    input = {
      id,
      name: id,
      tagName: 'INPUT',
      type: 'checkbox',
      checked: true,
      disabled: false,
      isConnected: true,
      textContent: '',
    };
  const label = {
    htmlFor: id,
    isConnected: true,
    textContent: ' 自动开启字幕 ',
    tagName: 'LABEL',
    scrollIntoView() {},
    getBoundingClientRect: () => ({ x: 10, y: 20, width: 200, height: 30 }),
    contains: (x) => x === label || x === input,
    matches: () => false,
    closest: () => null,
  };
  input.labels = [label];
  const context = vm.createContext({
    document: {
      getElementById: (key) => (key === id ? input : null),
      querySelectorAll: () => [label],
      elementFromPoint: () => label,
      hasFocus: () => true,
      activeElement: input,
    },
    window: {
      location: { href: 'http://127.0.0.1/other' },
      addEventListener() {},
      removeEventListener() {},
      console: { log() {} },
    },
    innerWidth: 800,
    innerHeight: 600,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', pointerEvents: 'auto' }),
  });
  const read = vm.runInContext('(' + C.preferenceControl.toString() + ')', context);
  const target = read(id);
  assert.equal(target.text, '自动开启字幕');
  assert.equal(target.checked, true);
  const observe = vm.runInContext(
    '(' + diagnostics.installControlObservation.toString() + ')',
    context,
  );
  const observation = observe('offline:', target.selector, null, target.text);
  assert.ok(observation.locate().point);
  observation.dispose();
  label.textContent = ' ';
  assert.equal(read(id), null);
});

test('固定Y_空label形态使用实际同nav文字；路由/关联/重复/禁用拒绝', async (t) => {
  function model() {
    const id = C.ids.auto,
      selector = 'label[for=' + JSON.stringify(id) + ']';
    const input = {
      id,
      name: id,
      type: 'checkbox',
      tagName: 'INPUT',
      checked: true,
      isConnected: true,
      disabled: false,
      textContent: '',
    };
    const nav = {
      isConnected: true,
      textContent: '自动开启双语字幕开启时自动显示双语字幕',
      contains: (node) => node === input || node === label,
      querySelectorAll: (q) =>
        q === 'input[type="checkbox"]' ? [input] : q === selector ? [label] : [],
    };
    const label = {
      htmlFor: id,
      control: input,
      tagName: 'LABEL',
      isConnected: true,
      textContent: '',
      closest: (q) => (q === 'div.nav' ? nav : null),
      contains: (node) => node === input || node === label,
      matches: () => false,
      scrollIntoView() {},
      getBoundingClientRect: () => ({ x: 20, y: 30, width: 42, height: 24 }),
    };
    input.labels = [label];
    const location = { href: 'aibrowse-translation-ui://client/options.html#subtitle' };
    const document = {
      location,
      getElementById: (key) => (key === input.id ? input : null),
      querySelectorAll: (q) =>
        q === selector ? [label] : q === '[id=' + JSON.stringify(id) + ']' ? [input] : [],
      elementFromPoint: () => input,
      activeElement: input,
      hasFocus: () => true,
    };
    const context = vm.createContext({
      document,
      location,
      window: { location, addEventListener() {}, removeEventListener() {}, console: { log() {} } },
      innerWidth: 800,
      innerHeight: 600,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', pointerEvents: 'auto' }),
    });
    const read = vm.runInContext('(' + C.preferenceControl.toString() + ')', context),
      observe = vm.runInContext(
        '(' + diagnostics.installControlObservation.toString() + ')',
        context,
      );
    return { id, input, label, nav, location, document, read, observe, selector };
  }
  const good = model(),
    target = good.read(good.id);
  assert.equal(target.text, good.nav.textContent);
  assert.equal(target.selector, good.selector);
  const observation = good.observe('offline-y:', target.selector, null, target.text);
  assert.ok(observation.locate().point, '真实共享helper必须定位原空label');
  observation.dispose();
  const mutations = {
    route: (m) => {
      m.location.href = 'aibrowse-translation-ui://client/options.html#services';
    },
    id: (m) => {
      m.input.id = 'unrelated';
    },
    association: (m) => {
      m.label.control = null;
    },
    disabled: (m) => {
      m.input.disabled = true;
    },
    duplicate: (m) => {
      m.input.labels.push(m.label);
    },
    extraCheckbox: (m) => {
      m.nav.querySelectorAll = (q) =>
        q === 'input[type="checkbox"]' ? [m.input, m.input] : [m.label];
    },
    emptyTitle: (m) => {
      m.nav.textContent = ' ';
    },
  };
  for (const [name, mutate] of Object.entries(mutations))
    await t.test(name, () => {
      const m = model();
      mutate(m);
      assert.equal(m.read(m.id), null);
    });
});

test('完整scene离线端口模型：真实代码串接五次CAS/安装/hold取消/晚release/重开', async () => {
  const base = fixture(),
    report = { typedCalls: [], subtitleBegins: [], clicks: [], nativeScripts: [], checks: {} };
  let atomic = clone(base.r.subtitlePreferences.initialSettings),
    clock = 0,
    options = null,
    serial = 10,
    auto = true,
    disabled = false;
  const files = new Map(),
    account = {
      requests: 4,
      providerCalls: 0,
      aborted: [],
      released: [],
      batches: [],
      providerConcurrent: 0,
    },
    surfaces = [];
  const state = clone(base.r.subtitlePreferences.samples[0].value);
  const rows = [];
  const descriptor = (key) => ({
    ...clone(base.r.subtitlePreferences.initialControls[key]),
    checked: key === 'auto' ? auto : disabled,
  });
  const makeSurface = (kind) => {
    const id = ++serial,
      owner = {
        isDestroyed: () => destroyed,
        destroy: () => {
          destroyed = true;
        },
      };
    let destroyed = false;
    const wc = {
      get id() {
        if (destroyed) throw Error('销毁后不得读WC id');
        return id;
      },
      getURL: () => 'aibrowse-translation-ui://client/' + kind + '.html',
      isLoading: () => false,
      isDestroyed: () => destroyed,
      owner,
      executeJavaScript: async (code) => {
        if (code.startsWith('(' + C.preferenceControl.toString()))
          return descriptor(code.endsWith(JSON.stringify(C.ids.auto) + ')') ? 'auto' : 'disabled');
        if (code.includes(C.observePreferences.toString())) {
          rows.length = 0;
          return undefined;
        }
        if (code === 'window.__subtitlePreferenceObservation()')
          return { rows: clone(rows), overflow: false };
        return code.includes('#subtitle') ? '视频字幕' : '设置';
      },
    };
    surfaces.push(wc);
    return wc;
  };
  const page = {
    id: 1,
    focus() {},
    session: { extensions: { getAllExtensions: () => [] } },
    executeJavaScript: async (code) => {
      if (code === '(' + C.readPageState.toString() + ')()') return clone(state);
      if (code.includes('__subtitleQualification.events'))
        return clone(base.r.subtitlePreferences.nativeLedger);
      return code.includes('subtitle-tick') ? 'Play briefly then pause' : 'Seek first cue';
    },
  };
  const win = { contentView: { children: [] }, focus() {} };
  function request() {
    if (!auto || disabled) return;
    const index = account.providerCalls++;
    const call = { ...clone(base.r.typedCalls[index]), index };
    report.typedCalls.push(call);
    account.batches.push(clone(call));
    report.subtitleBegins.push({ ...clone(base.r.subtitleBegins[index]), index });
    if (files.has('hold-next-subtitle') && !files.has('subtitle-held.json')) {
      files.set('subtitle-held.json', JSON.stringify({ index }));
      account.providerConcurrent = 1;
    } else account.released.push(index);
  }
  const click = async (wc, text, selector) => {
    assert.ok(text.trim().length > 0);
    report.clicks.push({ label: text, selector, actual: { receivedAtMs: ++clock } });
    if (selector === '.footer-link-btn') {
      options = makeSurface('options');
      return;
    }
    if (selector === 'a[href="#subtitle"]') return;
    if (wc === page) {
      state.media.currentTime =
        selector === C.controls.first ? 0.75 : state.media.currentTime + 0.11;
      state.captions =
        auto && !disabled && !files.has('subtitle-held.json')
          ? clone(base.r.subtitlePreferences.samples[2].value.captions)
          : [];
      return;
    }
    assert.equal(wc, options);
    const key = selector.includes(C.ids.auto) ? 'auto' : 'disabled';
    if (key === 'auto') auto = !auto;
    else disabled = !disabled;
    const desired = key === 'auto' ? auto : disabled;
    rows.push({
      id: C.ids[key],
      name: C.ids[key],
      checked: desired,
      trusted: true,
      type: 'change',
    });
    atomic.generation++;
    atomic.settings.revision++;
    atomic.manifestSha256 = sha(atomic.settings.revision);
    atomic.blockSha256 = sha(atomic.settings.revision);
    atomic.settings.values.generalRule['subtitleRule.add'] = { autoEnableSubtitle: auto, disabled };
    report.nativeScripts.push({ pageId: page.id, phase: 'install', returned: true, result: true });
    if ((!auto || disabled) && files.has('subtitle-held.json')) {
      account.aborted.push(JSON.parse(files.get('subtitle-held.json')).index);
      account.providerConcurrent = 0;
    }
    state.captions = [];
    request();
  };
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    require: (name) => {
      if (name === 'node:path') return path;
      if (name === 'node:perf_hooks') return { performance: { now: () => ++clock } };
      if (name === './subtitle-preferences-contract.cjs') return C;
      if (name === './input-ui-diagnostic.cjs') return { readAtomicSettings: () => clone(atomic) };
      if (name === 'electron')
        return {
          BrowserWindow: { fromWebContents: (wc) => wc.owner },
          webContents: { getAllWebContents: () => surfaces.filter((wc) => !wc.isDestroyed()) },
        };
      if (name === 'node:fs')
        return {
          existsSync: (file) => files.has(path.basename(file)),
          readFileSync: (file) => files.get(path.basename(file)),
          writeFileSync: (file, value) => {
            const key = path.basename(file);
            files.set(key, value);
            if (key.startsWith('release-')) account.released.push(Number(key.slice(8)));
          },
        };
      throw Error('不应调用端口:' + name);
    },
  });
  vm.runInContext(
    fs.readFileSync(new URL('./subtitle-preferences-scenario.cjs', import.meta.url), 'utf8'),
    context,
  );
  await module.exports({
    page,
    win,
    tab: { id: 'tab' },
    popupView: makeSurface('popup'),
    popup: async () => makeSurface('popup'),
    report,
    check: (key, value) => {
      report.checks[key] = value;
    },
    until: async (label, read) => {
      const value = await read();
      assert.ok(value, label);
      return value;
    },
    delay: async () => {},
    invoke: async () => clone(base.r.subtitlePreferences.sourceSnapshots[0].snapshot),
    click,
    capture: async () => {},
    persist() {},
    live: () => clone(account),
    root: 'D:/offline-test',
    input: { subtitleStage: 'preferences', subtitleExplicitCapabilitySetup: false },
  });
  assert.equal(report.subtitlePreferences.saves.length, 5);
  assert.equal(report.subtitlePreferences.reopenedControls.auto.checked, false);
  assert.equal(report.subtitlePreferences.reopenedControls.disabled.checked, false);
  assert.deepEqual(account.aborted, [1]);
  assert.deepEqual(account.released, [0, 1]);
  assert.equal(
    surfaces.every((wc) => wc.isDestroyed()),
    true,
  );
  assert.equal(report.checks.subtitlePreferencesScenarioCompleted, true);
});

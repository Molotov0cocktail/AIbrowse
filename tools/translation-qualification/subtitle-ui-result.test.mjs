/* global structuredClone */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script, createContext } from 'node:vm';
import fs from 'node:fs';
import { URL } from 'node:url';
import C from './subtitle-ui-contract.cjs';
import diagnostics from './input-ui-diagnostic.cjs';
import { SUBTITLE_MEDIA_CUES } from './subtitle-media-fixture.mjs';
import {
  evaluateSubtitleUi,
  qualificationScope,
  requiredChecks,
  subtitleUiIssues,
  classifySubtitleUiErrors,
} from './subtitle-ui-result.mjs';

const clone = (value) => structuredClone(value);
const sha = 'a'.repeat(64);
const base = 'http://127.0.0.1:49152';
const execution = { exitCode: 0, forced: false };
const activeAt = (time) => C.cues.filter((cue) => cue.start <= time && time <= cue.end);
const normalized = (value) => value.replace(/\s+/gu, ' ').trim();

function mediaControlHarness({
  nodes,
  click,
  selector = C.controls.first,
  textContent = ' Seek first cue ',
} = {}) {
  const button = {
    tagName: 'BUTTON',
    textContent,
    disabled: false,
    isConnected: true,
    getBoundingClientRect: () => ({ x: 20, y: 40, width: 120, height: 24 }),
    scrollIntoView() {},
    matches: () => false,
    closest: () => null,
    contains: (value) => value === button,
  };
  const matches = nodes ?? [button];
  const context = createContext({
    document: {
      querySelectorAll: (value) => (value === selector ? matches : []),
      elementFromPoint: () => button,
      activeElement: button,
      hasFocus: () => true,
    },
    window: { addEventListener() {}, removeEventListener() {}, console: { log() {} } },
    innerWidth: 800,
    innerHeight: 600,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', pointerEvents: 'auto' }),
  });
  const observe = (label) => {
    const install = new Script(
      '(' + diagnostics.installControlObservation.toString() + ')',
    ).runInContext(context);
    return install('offline-control:', selector, null, label);
  };
  const calls = [];
  const page = {
    executeJavaScript: async (source) => new Script(source).runInContext(context),
  };
  const scenarioSource = fs.readFileSync(
    new URL('./subtitle-ui-scenario.cjs', import.meta.url),
    'utf8',
  );
  const expression = /const press = ([\s\S]*?);\n {2}const tick =/u.exec(scenarioSource)?.[1];
  assert.equal(typeof expression, 'string');
  const press = new Script('(' + expression + ')').runInNewContext({
    C,
    page,
    guardBudget() {},
    click:
      click ??
      (async (actualPage, label, selector) => {
        const observation = observe(label);
        try {
          const located = observation.locate();
          calls.push({ page: actualPage, label, selector, located });
          assert.notEqual(located.point, null, '真实原click规则必须定位到唯一媒体按钮');
        } finally {
          observation.dispose();
        }
      }),
  });
  return { press, calls, observe, button };
}

test('actual installControlObservation requires exact nonempty media-button label', () => {
  const { observe } = mediaControlHarness();
  const empty = observe(''),
    exact = observe('Seek first cue');
  try {
    assert.equal(empty.locate().point, null);
    assert.deepEqual(JSON.parse(JSON.stringify(exact.locate().point)), { x: 80, y: 52 });
  } finally {
    empty.dispose();
    exact.dispose();
  }
});

test('actual subtitle press supplies the DOM label accepted by the real click observer', async () => {
  const { press, calls } = mediaControlHarness();
  await press('first');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].label, 'Seek first cue');
  assert.equal(calls[0].selector, '#subtitle-seek-first');
  assert.notEqual(calls[0].located.point, null);
});

test('all fixed media buttons use their actual DOM label with the real click observer', async () => {
  const labels = new Map(
    [...C.fixture.matchAll(/<button id="([^"]+)">([^<]*)<\/button>/gu)].map((match) => [
      '#' + match[1],
      match[2],
    ]),
  );
  for (const [key, selector] of Object.entries(C.controls)) {
    const textContent = labels.get(selector);
    assert.equal(typeof textContent, 'string');
    const { press, calls } = mediaControlHarness({ selector, textContent });
    await press(key);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].label, textContent.trim());
    assert.equal(calls[0].selector, selector);
  }
});

test('actual press rejects missing, duplicate, blank, disabled, detached or non-button matches before input', async () => {
  const button = {
    tagName: 'BUTTON',
    textContent: 'Seek first cue',
    disabled: false,
    isConnected: true,
  };
  for (const nodes of [
    [],
    [button, { ...button }],
    [{ ...button, textContent: ' ' }],
    [{ ...button, disabled: true }],
    [{ ...button, isConnected: false }],
    [{ ...button, tagName: 'DIV' }],
  ]) {
    const sent = [];
    const { press } = mediaControlHarness({ nodes, click: async (...args) => sent.push(args) });
    await assert.rejects(press('first'), /唯一已连接且有确切文字/u);
    assert.equal(sent.length, 0);
  }
  const sent = [];
  const { press } = mediaControlHarness({ click: async (...args) => sent.push(args) });
  await assert.rejects(press('unknown'), /固定合同/u);
  assert.equal(sent.length, 0);
});

test('actual seek waits for a connected original container then ticks, without demanding cue text first', async () => {
  const source = fs.readFileSync(new URL('./subtitle-ui-scenario.cjs', import.meta.url), 'utf8');
  const expression = /const seek = ([\s\S]*?);\n {2}const settings =/u.exec(source)?.[1];
  assert.equal(typeof expression, 'string');
  const phases = [];
  const state = {
    media: { paused: true, seeking: false, currentTime: 0.75 },
    captions: [{ connected: true, source: '', target: '' }],
  };
  const seek = new Script('(' + expression + ')').runInNewContext({
    press: async () => phases.push('native-press'),
    read: async () => state,
    mediaReady: () => true,
    until: async (_name, predicate) => {
      const value = await predicate();
      if (!value) throw Error('未挂载原字幕容器');
      phases.push('connected-original-container');
      return value;
    },
    tick: async () => phases.push('native-tick'),
  });
  await seek('first', 0.75);
  assert.deepEqual(phases, ['native-press', 'connected-original-container', 'native-tick']);
  phases.length = 0;
  state.captions[0].connected = false;
  await assert.rejects(seek('first', 0.75), /未挂载/u);
  assert.deepEqual(phases, ['native-press']);
});

// This is evaluator test data, never a native execution claim.
function evidence() {
  const tracks = [
    {
      kind: 'subtitles',
      language: 'en',
      label: 'Synthetic A',
      mode: 'hidden',
      cues: clone(C.cues),
    },
    {
      kind: 'subtitles',
      language: 'en',
      label: 'Synthetic A alternate',
      mode: 'disabled',
      cues: null,
    },
    { kind: 'subtitles', language: 'en', label: 'Synthetic B', mode: 'disabled', cues: null },
  ];
  let clock = 0,
    rate = 1;
  const events = [],
    controls = [],
    samples = [];
  const media = () => ({
    currentTime: clock,
    duration: 24,
    paused: true,
    playbackRate: rate,
    seeking: false,
    readyState: 4,
    currentSrc: base + '/subtitle-media/media-a.webm',
    videoWidth: 320,
    videoHeight: 180,
    busy: false,
    lastError: null,
    error: null,
    eventOverflow: false,
    eventSequence: events.length,
    tracks: clone(tracks),
  });
  const event = (type, paused = true) =>
    events.push({
      ...media(),
      sequence: events.length + 1,
      type,
      trusted: true,
      at: events.length * 20,
      paused,
    });
  const state = () => ({
    url: base + '/fixture',
    media: media(),
    videoVisible: true,
    videoCount: 1,
    bounded: true,
    baselineTitle: C.baselineTitle,
    baselineText: C.baselineText,
    captions: [
      {
        id: 'original-host',
        connected: true,
        visible: true,
        sourceVisible: true,
        targetVisible: true,
        rect: { x: 20, y: 140, width: 300, height: 44 },
        source: normalized(
          activeAt(clock)
            .map((cue) => cue.text)
            .join(' '),
        ),
        target: normalized(
          activeAt(clock)
            .map((cue) => C.targetPrefix + cue.text)
            .join(' '),
        ),
      },
    ],
  });
  const record = (phase) => {
    const value = state();
    samples.push({ phase, value });
    return value;
  };
  const control = (name, action) => {
    const row = {
      id: 'subtitle-' + name,
      trusted: true,
      eventSequence: events.length,
      before: media(),
    };
    action();
    row.after = media();
    row.finishedSequence = events.length;
    controls.push(row);
  };
  const seek = (name, target) =>
    control(name, () => {
      clock = target;
      event('seeking');
      event('timeupdate');
      event('seeked');
    });
  const tick = (phase) =>
    control('tick', () => {
      event('play', false);
      event('playing', false);
      clock += 0.11 * rate;
      event('timeupdate', false);
      event('pause');
      record(phase);
    });
  event('loadedmetadata');
  event('loadeddata');
  const initial = state();
  seek('seek-first', 0.75);
  tick('tick-first');
  record('subtitleOriginalFirst');
  const pauseBefore = record('pause-before'),
    pauseAfter = record('pause-after');
  seek('seek-final', 18.5);
  tick('tick-final');
  record('subtitleOriginalFinal');
  seek('seek-overlap', 4.5);
  tick('tick-overlap');
  record('subtitleOriginalOverlap');
  control('rate-half', () => {
    rate = 0.5;
    event('ratechange');
  });
  tick('tick-half');
  record('subtitleOriginalHalfRate');
  control('rate-double', () => {
    rate = 2;
    event('ratechange');
  });
  tick('tick-double');
  record('subtitleOriginalDoubleRate');
  const begins = [1, 2, 3].map((generation) => ({
    payload: {
      operationId: 'subtitle' + generation,
      mediaId: 'media1',
      trackId: 'track1',
      trackRevision: generation,
      sourceLanguage: 'en',
      targetLanguage: C.target,
      cues: C.cues.map((cue, index) => ({ ...cue, id: 'cue_' + generation + '_' + index })),
    },
    returned: true,
    grant: {
      operationId: 'subtitle' + generation,
      generation,
      service: 'aibrowse-model',
      targetLanguage: C.target,
    },
  }));
  const calls = begins.map((begin, index) => ({
    requestId: 'client_' + index,
    sourceLanguage: 'en',
    targetLanguage: C.target,
    subtitleOperation: {
      operationId: begin.grant.operationId,
      generation: begin.grant.generation,
    },
    mediaTime: [0.82, 18.56, 4.55][index],
    paragraphs: (index === 0
      ? begin.payload.cues
      : index === 1
        ? [begin.payload.cues[6]]
        : begin.payload.cues.slice(2, 4)
    ).map((cue) => ({ id: cue.id, text: cue.text })),
  }));
  const counts = { typed: calls.length, provider: calls.length, begins: begins.length };
  const phases = [
    'subtitleOriginalFirst',
    'subtitleOriginalFinal',
    'subtitleOriginalOverlap',
    'subtitleOriginalHalfRate',
    'subtitleOriginalDoubleRate',
  ];
  const report = {
    completed: true,
    willQuit: true,
    error: null,
    mode: 'FULL',
    checks: Object.fromEntries(requiredChecks.map((key) => [key, true])),
    uiErrors: [],
    pageErrors: [],
    uiErrorsOverflow: false,
    pageErrorsOverflow: false,
    pausedErrors: [],
    network: { local: 19, denied: 0, provider: calls.length },
    networkAdmission: {
      version: 1,
      sessions: 2,
      productionRegistrations: 3,
      unsupportedRegistrations: 0,
      productionDenials: 0,
      callbackFailures: 0,
    },
    typedCalls: calls,
    subtitleBegins: begins,
    subtitleCancels: begins.slice(0, -1).map((begin) => ({
      payload: { operationId: begin.grant.operationId },
      returned: true,
      result: true,
    })),
    clicks: [
      { selector: '[aria-label="沉浸式翻译"]', actual: { trusted: true, expected: true } },
      ...controls.map((control) => ({
        selector: '#' + control.id,
        actual: { trusted: true, expected: true },
      })),
    ],
    captures: phases.map((phase) => ({
      name: 'original-subtitle-' + phase,
      file: 'D:\\test\\' + phase + '.png',
      sha256: sha,
    })),
    subtitle: {
      qualificationScope,
      capabilitySetup: 'synthetic-main-setup',
      explicitCapabilitySetup: true,
      autoPreferenceUi: 'NOT RUN',
      autoPreferenceStopUi: 'NOT RUN',
      unsupported: Object.fromEntries(
        [
          'showingTracks',
          'richTextAndAllStyles',
          'heldLateResponse',
          'fullscreen',
          'mediaOrTrackSwitch',
          'realSitesAndWatchingPerformance',
          'physicalOsOperation',
        ].map((key) => [key, 'NOT RUN']),
      ),
      budget: {
        milliseconds: 120000,
        loopbackRequests: 100,
        fakeCalls: 20,
        realCalls: 0,
        media: 2,
        tracks: 3,
        cues: 32,
        sourceCharacters: 8192,
        physicalConcurrent: 2,
      },
      elapsedMs: 5000,
      settingsRead: {
        origin: 'atomic-state-v1',
        generation: 2,
        revision: 1,
        manifestSha256: sha,
        blockSha256: sha,
        capabilityEnabled: true,
        subtitleService: 'aibrowse-model',
      },
      popupCleanup: {
        existed: true,
        destroyed: true,
        container: 'window',
        windowDestroyed: true,
      },
      mediaFixture: {
        manifestSha256: sha,
        contentReproducible: true,
        crossEnvironmentByteReproducible: 'NOT CLAIMED',
        assets: [
          'media-a.webm',
          'media-b.webm',
          'track-a.vtt',
          'track-a-alt.vtt',
          'track-b.vtt',
        ].map((name) => ({
          name,
          bytes: name.endsWith('.webm') ? 550000 : 420,
          sha256: sha,
          route: '/subtitle-media/' + name,
        })),
      },
      initial,
      initialCounts: { typed: 0, provider: 0, begins: 0 },
      samples,
      pause: { before: pauseBefore, after: pauseAfter },
      sourceSnapshots: phases.map((phase) => ({
        phase,
        snapshot: {
          url: base + '/fixture',
          visibleText: C.baselineTitle + '\n' + C.baselineText,
          meta: { documentId: 'fixture-document', capturedAt: '2026-11-08T00:00:00.000Z' },
        },
      })),
      nativeEvents: events,
      controls,
      firstClock: 0.86,
      cleanup: {
        mechanism: 'ordinary-navigation',
        before: clone(counts),
        after: clone(counts),
        oldOperationIds: begins.map((begin) => begin.grant.operationId),
        destination: {
          url: base + '/next',
          media: null,
          videoCount: 0,
          videoVisible: false,
          captions: [],
          bounded: true,
          baselineTitle: null,
          baselineText: null,
        },
      },
    },
  };
  const accounting = {
    requests: 19,
    rejected: 0,
    providerCalls: calls.length,
    realProviderCalls: 0,
    providerConcurrent: 0,
    maxProviderConcurrent: 2,
    batches: calls.map((call) => ({
      sourceLanguage: call.sourceLanguage,
      targetLanguage: call.targetLanguage,
      paragraphs: clone(call.paragraphs),
    })),
    aborted: [],
    released: [0, 1, 2],
  };
  return { report, accounting };
}

test('contract is exactly the verified seven raw media cues, including whitespace and overlaps', () => {
  assert.deepEqual(C.cues, SUBTITLE_MEDIA_CUES);
  assert.deepEqual(
    C.allowedTexts,
    SUBTITLE_MEDIA_CUES.map((cue) => cue.text),
  );
  assert.equal(C.cues[0].text.endsWith(' '), true);
  assert.equal(C.cues[2].start < C.cues[3].start && C.cues[2].end > C.cues[3].start, true);
  assert.equal(Object.isFrozen(C), true);
  assert.equal(C.cues.every(Object.isFrozen), true);
});

test('fixture contains seekable recording sources, native controls, three VTTs and no autoplay', () => {
  assert.equal((C.fixture.match(/<video\b/gu) ?? []).length, 1);
  assert.equal((C.fixture.match(/<track\b/gu) ?? []).length, 3);
  assert.match(C.fixture, /<video[^>]*controls muted preload="auto"[^>]*media-a\.webm/u);
  assert.doesNotMatch(C.fixture, /captureStream|autoplay|\.textContent\s*=|\.innerHTML\s*=/u);
  assert.match(C.fixture, /track\.mode = 'hidden'/u);
  assert.match(C.fixture, /event\.isTrusted/u);
  assert.match(C.fixture, /video\.play\(\)/u);
  assert.match(C.fixture, /video\.pause\(\)/u);
  assert.match(C.fixture, /video\.currentTime = 18\.5/u);
  assert.match(C.fixture, /video\.playbackRate = 0\.5/u);
  assert.match(C.fixture, /video\.playbackRate = 2/u);
  assert.match(C.fixture, /href="data:,"/u);
  assert.match(C.nextFixture, /href="data:,"/u);
  assert.doesNotMatch(C.nextFixture, /<video|<track/u);
  const source = /<script>([\s\S]*)<\/script>/u.exec(C.fixture)?.[1];
  assert.equal(typeof source, 'string');
  assert.doesNotThrow(() => new Script(source));
  assert.doesNotThrow(() => new Script('(' + C.readPageState.toString() + ')()'));
});

test('complete synthetic evaluator evidence passes only its narrow feasibility scope', () => {
  const { report, accounting } = evidence();
  assert.deepEqual(subtitleUiIssues(report, execution, true, accounting), []);
  assert.equal(evaluateSubtitleUi(report, execution, true, accounting), true);
  assert.equal(report.subtitle.autoPreferenceUi, 'NOT RUN');
  assert.equal(report.subtitle.unsupported.physicalOsOperation, 'NOT RUN');
});

test('rejects a real user-page subtitle error even with every other gate passing', () => {
  const { report, accounting } = evidence();
  report.pageErrors = [{ message: '字幕哨兵' }];
  assert.equal(evaluateSubtitleUi(report, execution, true, accounting), false);
  assert.equal(
    subtitleUiIssues(report, execution, true, accounting).includes('runtimeErrors'),
    true,
  );
});

test('missing user-page error observation is not interpreted as zero errors', () => {
  const { report, accounting } = evidence();
  delete report.pageErrors;
  assert.equal(evaluateSubtitleUi(report, execution, true, accounting), false);
  assert.equal(
    subtitleUiIssues(report, execution, true, accounting).includes('runtimeErrors'),
    true,
  );
});

const retainedMessages = Object.freeze([
  'Immersive Translate ERROR: getAdvanceConditionInfo error Error: 原版控件暂不支持此操作：unsupported',
  'Immersive Translate ERROR: sync dynamic-i18n error Error: 原版控件暂不支持此操作：unsupported',
  'Uncaught (in promise) Error: 原版控件暂不支持此操作：unsupported',
  'Uncaught (in promise) Error: 原版控件暂不支持此操作：device-settings',
]);

test('only the four exact unresolved original-UI strings may be retained in this scope', () => {
  assert.deepEqual(C.retainedOriginalUiErrorMessages, retainedMessages);
  assert.equal(Object.isFrozen(C.retainedOriginalUiErrorMessages), true);
  const { report, accounting } = evidence();
  report.uiErrors = retainedMessages.flatMap((message, index) =>
    Array([13, 2, 4, 2][index]).fill(message),
  );
  const original = clone(report.uiErrors);
  assert.equal(report.uiErrors.length, 21);
  assert.equal(evaluateSubtitleUi(report, execution, true, accounting), true);
  const projection = classifySubtitleUiErrors(report);
  assert.deepEqual(projection.retainedOriginalUiErrors, original);
  assert.deepEqual(projection.unknownOriginalUiErrors, []);
  assert.equal(projection.observedOriginalUiErrorsCount, 21);
  assert.deepEqual(
    projection.retainedOriginalUiErrorCounts,
    retainedMessages.map((message, index) => ({ message, count: [13, 2, 4, 2][index] })),
  );
  assert.deepEqual(report.uiErrors, original);
  assert.equal(projection.qualificationScope, qualificationScope);
  assert.notEqual(projection.retainedOriginalUiErrors, report.uiErrors);
});

for (const message of retainedMessages)
  test('known original UI error remains fatal when observed on the user page: ' + message, () => {
    const { report, accounting } = evidence();
    report.uiErrors = [message];
    report.pageErrors = [{ message }];
    assert.equal(evaluateSubtitleUi(report, execution, true, accounting), false);
  });

for (const message of [
  retainedMessages[0] + 'x',
  retainedMessages[1].slice(0, -1),
  retainedMessages[2].replace('unsupported', 'Unsupported'),
  retainedMessages[3].replace('device-settings', 'device-settingx'),
  ' ' + retainedMessages[0],
  retainedMessages[1] + ' ',
  retainedMessages[2] + '\nUncaught字幕异常',
  retainedMessages[3] + ':subtitle',
  'Immersive Translate ERROR: 未知原UI错误',
])
  test('rejects unknown original UI error without prefix/trim matching: ' + message, () => {
    const { report, accounting } = evidence();
    report.uiErrors = [message];
    assert.equal(evaluateSubtitleUi(report, execution, true, accounting), false);
    assert.deepEqual(classifySubtitleUiErrors(report).retainedOriginalUiErrors, []);
    assert.deepEqual(classifySubtitleUiErrors(report).unknownOriginalUiErrors, [message]);
    assert.deepEqual(report.uiErrors, [message]);
  });

test('runtime error collections must exist as arrays and may not hide objects as known strings', () => {
  for (const key of ['pageErrors', 'pausedErrors', 'uiErrors']) {
    for (const value of [undefined, null, true, '', {}]) {
      const { report, accounting } = evidence();
      report[key] = value;
      assert.equal(evaluateSubtitleUi(report, execution, true, accounting), false, key);
    }
  }
  const { report, accounting } = evidence();
  report.uiErrors = [{ message: retainedMessages[0] }];
  assert.equal(evaluateSubtitleUi(report, execution, true, accounting), false);
  assert.deepEqual(classifySubtitleUiErrors(report).unknownOriginalUiErrors, report.uiErrors);
});

test('actual scenario settings observation reads subtitle service from the canonical top level', () => {
  const source = fs.readFileSync(new URL('./subtitle-ui-scenario.cjs', import.meta.url), 'utf8');
  const projection = /subtitle\.settingsRead = \{[\s\S]*?\n {2}\};/u.exec(source)?.[0];
  assert.equal(typeof projection, 'string');
  const subtitle = {};
  const settings = {
    origin: 'atomic-state-v1',
    generation: 2,
    manifestSha256: sha,
    blockSha256: sha,
    settings: {
      revision: 1,
      values: {
        subtitleTranslateService: 'aibrowse-model',
        generalRule: { enableSubtitle: true, subtitleTranslateService: 'google' },
      },
    },
  };
  new Script(projection).runInNewContext({ subtitle, settings });
  assert.equal(subtitle.settingsRead.subtitleService, 'aibrowse-model');
  assert.equal(subtitle.settingsRead.capabilityEnabled, true);
});

test('truncated or unknown error collection state cannot pass zero-error gates', () => {
  for (const key of ['uiErrorsOverflow', 'pageErrorsOverflow']) {
    for (const value of [undefined, null, true, 0, 'false']) {
      const { report, accounting } = evidence();
      report[key] = value;
      assert.equal(evaluateSubtitleUi(report, execution, true, accounting), false, key);
      assert.equal(
        subtitleUiIssues(report, execution, true, accounting).includes('runtimeErrors'),
        true,
      );
    }
  }
});

const mutations = [
  [
    'scope is not a full subtitle pass',
    'qualificationScope',
    (r) => {
      r.subtitle.qualificationScope = 'full-subtitle-pass';
    },
  ],
  [
    'missing explicit synthetic capability declaration',
    'capabilityAndPreferenceSemantics',
    (r) => {
      delete r.subtitle.explicitCapabilitySetup;
    },
  ],
  [
    'auto preference cannot be relabeled capability UI',
    'capabilityAndPreferenceSemantics',
    (r) => {
      r.subtitle.autoPreferenceUi = 'PASS';
    },
  ],
  [
    'unrun physical OS action cannot be claimed',
    'scopeHonesty',
    (r) => {
      r.subtitle.unsupported.physicalOsOperation = true;
    },
  ],
  [
    'missing persisted settings receipt',
    'persistedCapability',
    (r) => {
      r.subtitle.settingsRead.manifestSha256 = null;
    },
  ],
  [
    'capability false',
    'persistedCapability',
    (r) => {
      r.subtitle.settingsRead.capabilityEnabled = false;
    },
  ],
  [
    'unclosed initial popup',
    'popupCleanup',
    (r) => {
      r.subtitle.popupCleanup.destroyed = false;
    },
  ],
  [
    'destroyed WC cannot hide a surviving standalone popup window',
    'popupCleanup',
    (r) => {
      r.subtitle.popupCleanup.container = 'window';
      r.subtitle.popupCleanup.windowDestroyed = false;
    },
  ],
  [
    'destroyed WC cannot leave an attached visible popup view',
    'popupCleanup',
    (r) => {
      r.subtitle.popupCleanup = {
        existed: true,
        destroyed: true,
        container: 'view',
        viewAttached: true,
        viewVisible: true,
      };
    },
  ],
  [
    'unknown popup native container is not qualified',
    'popupCleanup',
    (r) => {
      delete r.subtitle.popupCleanup.container;
    },
  ],
  [
    'missing media hash',
    'mediaFixtureIdentity',
    (r) => {
      r.subtitle.mediaFixture.assets[0].sha256 = 'unverified';
    },
  ],
  [
    'unbounded media artifact',
    'mediaFixtureIdentity',
    (r) => {
      r.subtitle.mediaFixture.assets[0].bytes = 4 * 1048576 + 1;
    },
  ],
  [
    'cross environment byte claim rejected',
    'mediaFixtureIdentity',
    (r) => {
      r.subtitle.mediaFixture.crossEnvironmentByteReproducible = true;
    },
  ],
  [
    'live or unknown duration',
    'defaultPaused',
    (r) => {
      r.subtitle.initial.media.duration = null;
    },
  ],
  [
    'wrong physical recording size',
    'defaultPaused',
    (r) => {
      r.subtitle.initial.media.videoWidth = 640;
    },
  ],
  [
    'showing track forbidden in this scope',
    'defaultPaused',
    (r) => {
      r.subtitle.initial.media.tracks[0].mode = 'showing';
    },
  ],
  [
    'second enabled native track',
    'defaultPaused',
    (r) => {
      r.subtitle.initial.media.tracks[1].mode = 'hidden';
    },
  ],
  [
    'raw native cue whitespace changed',
    'defaultPaused',
    (r) => {
      r.subtitle.initial.media.tracks[0].cues[0].text = 'Ada counted';
    },
  ],
  [
    'default prefetch not silently allowed',
    'defaultPaused',
    (r) => {
      r.subtitle.initialCounts.provider = 1;
    },
  ],
  [
    'screenshot cannot replace original visible translation',
    'subtitleOriginalFinal',
    (r) => {
      r.subtitle.samples.find((s) => s.phase === 'subtitleOriginalFinal').value.captions[0].target =
        '';
    },
  ],
  [
    'old caption after seek',
    'subtitleOriginalFinal',
    (r) => {
      r.subtitle.samples.find((s) => s.phase === 'subtitleOriginalFinal').value.captions[0].source =
        C.cues[0].text;
    },
  ],
  [
    'one overlap cue omitted',
    'subtitleOriginalOverlap',
    (r) => {
      r.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalOverlap',
      ).value.captions[0].source = C.cues[2].text;
    },
  ],
  [
    'target hidden while source exists',
    'subtitleOriginalFirst',
    (r) => {
      r.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalFirst',
      ).value.captions[0].targetVisible = false;
    },
  ],
  [
    'wall clock cannot stand in for media time',
    'subtitleOriginalHalfRate',
    (r) => {
      r.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalHalfRate',
      ).value.media.currentTime = null;
    },
  ],
  [
    'wrong playback rate',
    'subtitleOriginalDoubleRate',
    (r) => {
      r.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalDoubleRate',
      ).value.media.playbackRate = 1;
    },
  ],
  [
    'pause changes actual clock',
    'pauseStable',
    (r) => {
      r.subtitle.pause.after.media.currentTime += 0.01;
    },
  ],
  [
    'source includes translated subtitle layer',
    'sourceProjection',
    (r) => {
      r.subtitle.sourceSnapshots[0].snapshot.editableText = '合成译文 zh-CN subtitle';
    },
  ],
  [
    'source includes original subtitle layer',
    'sourceProjection',
    (r) => {
      r.subtitle.sourceSnapshots[0].snapshot.visibleText += C.cues[2].text;
    },
  ],
  [
    'baseline page lost',
    'sourceProjection',
    (r) => {
      r.subtitle.sourceSnapshots[0].snapshot.visibleText = C.baselineTitle;
    },
  ],
  [
    'untrusted synthetic media event',
    'nativeMediaEvents',
    (r) => {
      r.subtitle.nativeEvents[0].trusted = false;
    },
  ],
  [
    'event overflow/missing sequence',
    'nativeMediaEvents',
    (r) => {
      r.subtitle.nativeEvents.splice(2, 1);
    },
  ],
  [
    'effect boolean instead of actual controls',
    'trustedMediaControls',
    (r) => {
      r.subtitle.controls = true;
    },
  ],
  [
    'tick did not advance media',
    'trustedMediaControls',
    (r) => {
      r.subtitle.controls[1].after.currentTime = r.subtitle.controls[1].before.currentTime;
    },
  ],
  [
    'synthetic click',
    'trustedClickLedger',
    (r) => {
      r.clicks[1].actual.trusted = false;
    },
  ],
  [
    'begin missing raw source cue',
    'typedSourceDirectories',
    (r) => {
      r.subtitleBegins[0].payload.cues.pop();
    },
  ],
  [
    'begin normalized raw source text',
    'typedSourceDirectories',
    (r) => {
      r.subtitleBegins[0].payload.cues[0].text = 'Ada counted';
    },
  ],
  [
    'ungranted operation',
    'typedSourceDirectories',
    (r) => {
      r.subtitleBegins[0].grant = null;
    },
  ],
  [
    'reused generation',
    'typedSourceDirectories',
    (r) => {
      r.subtitleBegins[1].grant.generation = 1;
    },
  ],
  [
    'typed token wrong generation',
    'typedSubtitleRequests',
    (r) => {
      r.typedCalls[0].subtitleOperation.generation = 99;
    },
  ],
  [
    'other purpose mixed into subtitle call',
    'typedSubtitleRequests',
    (r) => {
      r.typedCalls[0].selectionOperation = { operationId: 'selection1', generation: 1 };
    },
  ],
  [
    'p0 placeholder ID cannot replace registered cue ID',
    'typedSubtitleRequests',
    (r) => {
      r.typedCalls[0].paragraphs[0].id = 'p0';
    },
  ],
  [
    'wire trims raw trailing whitespace',
    'typedSubtitleRequests',
    (r) => {
      r.typedCalls[0].paragraphs[0].text = 'Ada counted';
    },
  ],
  [
    'wire removes placeholder token',
    'typedSubtitleRequests',
    (r) => {
      r.typedCalls[0].paragraphs[5].text = 'Do not remove .';
    },
  ],
  [
    'wire removes sound cue',
    'typedSubtitleRequests',
    (r) => {
      r.typedCalls[0].paragraphs[4].text = 'The screen remains clear.';
    },
  ],
  [
    'future cue only observed after its start',
    'futurePrefetchClock',
    (r) => {
      for (const call of r.typedCalls) call.mediaTime = 23;
    },
  ],
  [
    'unknown prefetch clock is not zero',
    'futurePrefetchClock',
    (r) => {
      for (const call of r.typedCalls) call.mediaTime = null;
    },
  ],
  [
    'old seek operation never retired',
    'seekOperationRetirement',
    (r) => {
      r.subtitleCancels = [];
    },
  ],
  [
    'cancel returned false',
    'seekOperationRetirement',
    (r) => {
      r.subtitleCancels[0].result = false;
    },
  ],
  [
    'navigation left original host',
    'navigationCleanup',
    (r) => {
      r.subtitle.cleanup.destination.captions = [{}];
    },
  ],
  [
    'new calls after document replacement',
    'navigationCleanup',
    (r) => {
      r.subtitle.cleanup.after.typed++;
    },
  ],
  [
    'missing independent network observation',
    'networkObservation',
    (r) => {
      delete r.networkAdmission;
    },
  ],
  [
    'unknown network listener registration',
    'networkObservation',
    (r) => {
      r.networkAdmission.unsupportedRegistrations = 1;
    },
  ],
  [
    'network callback failure',
    'networkObservation',
    (r) => {
      r.networkAdmission.callbackFailures = 1;
    },
  ],
  [
    'unplanned external request',
    'networkObservation',
    (r) => {
      r.network.denied = 1;
    },
  ],
  [
    'missing actual real call counter',
    'providerBodyAndPhysicalAccounting',
    (_r, a) => {
      delete a.realProviderCalls;
    },
  ],
  [
    'physical concurrency exceeds two',
    'providerBodyAndPhysicalAccounting',
    (_r, a) => {
      a.maxProviderConcurrent = 3;
    },
  ],
  [
    'physical request still alive at finish',
    'providerBodyAndPhysicalAccounting',
    (_r, a) => {
      a.providerConcurrent = 1;
    },
  ],
  [
    'fake body differs from typed body',
    'providerBodyAndPhysicalAccounting',
    (_r, a) => {
      a.batches[0].paragraphs[0].text = 'Ada counted';
    },
  ],
  [
    'aborted fake request not full success',
    'providerBodyAndPhysicalAccounting',
    (_r, a) => {
      a.aborted.push(0);
    },
  ],
  [
    'loopback budget exceeded',
    'providerBodyAndPhysicalAccounting',
    (_r, a) => {
      a.requests = 101;
    },
  ],
  [
    'fake call count mismatch',
    'providerBodyAndPhysicalAccounting',
    (_r, a) => {
      a.providerCalls++;
    },
  ],
  [
    'missing release',
    'providerBodyAndPhysicalAccounting',
    (_r, a) => {
      a.released.pop();
    },
  ],
  [
    'extra false check never ignored',
    'requiredChecks',
    (r) => {
      r.checks.extra = false;
    },
  ],
  [
    'truthy check is not proof',
    'requiredChecks',
    (r) => {
      r.checks.subtitleFuturePrefetch = 'PASS';
    },
  ],
  [
    'UI runtime error',
    'runtimeErrors',
    (r) => {
      r.uiErrors.push({ message: 'failure' });
    },
  ],
  [
    'time budget exceeded',
    'scopeBudget',
    (r) => {
      r.subtitle.elapsedMs = 120001;
    },
  ],
];
for (const [name, gate, mutate] of mutations)
  test('rejects ' + name, () => {
    const { report, accounting } = evidence();
    mutate(report, accounting);
    const issues = subtitleUiIssues(report, execution, true, accounting);
    assert.equal(evaluateSubtitleUi(report, execution, true, accounting), false);
    assert.equal(issues.includes(gate), true, JSON.stringify(issues));
  });

test('cannot pass abnormal process exit, force quit, drift or incomplete lifecycle', () => {
  const { report, accounting } = evidence();
  for (const process of [{ exitCode: 1, forced: false }, { exitCode: 0, forced: true }, null])
    assert.equal(evaluateSubtitleUi(report, process, true, accounting), false);
  assert.equal(evaluateSubtitleUi(report, execution, false, accounting), false);
  for (const key of ['completed', 'willQuit']) {
    const failed = clone(report);
    failed[key] = false;
    assert.equal(evaluateSubtitleUi(failed, execution, true, accounting), false);
  }
  assert.equal(evaluateSubtitleUi(null, execution, true, accounting), false);
});

test('accepts truthful navigation without requiring unreliable unload IPC arrival', () => {
  const { report, accounting } = evidence();
  report.subtitleCancels.push({
    payload: { operationId: report.subtitleBegins.at(-1).grant.operationId },
    returned: true,
    result: false,
  });
  assert.equal(evaluateSubtitleUi(report, execution, true, accounting), true);
  assert.equal(report.subtitle.unsupported.heldLateResponse, 'NOT RUN');
});

test('view cleanup does not require destroying its main BrowserWindow', () => {
  const { report, accounting } = evidence();
  report.subtitle.popupCleanup = {
    existed: true,
    destroyed: true,
    container: 'view',
    viewAttached: false,
    viewVisible: false,
  };
  assert.equal(evaluateSubtitleUi(report, execution, true, accounting), true);
});

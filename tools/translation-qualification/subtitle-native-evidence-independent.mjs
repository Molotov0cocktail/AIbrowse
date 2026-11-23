// Read-only reconstruction of one bounded native subtitle run. No Electron or network.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

export const defaultRoot = path.resolve(
  'log/translation-integration-20261107/subtitle-ui-cc75b663-8ef3-44e4-9203-b412d8ec19ac',
);
export const retirementRoot = path.resolve(
  'log/translation-integration-20261107/subtitle-ui-7ec5e6a6-8472-4d5c-aff5-046db89673f4',
);
export const retirementReview = path.resolve(
  'log/translation-integration-20261107/client-retirement-independent-review.json',
);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const hashFile = (file) => sha(fs.readFileSync(file));
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const normalize = (value) => value.replace(/\s+/gu, ' ').trim();
const cues = [
  { id: 'a1', start: 0.5, end: 1.2, text: 'Ada counted ' },
  { id: 'a2', start: 1.2, end: 2, text: '17 bright stars.' },
  { id: 'a3', start: 3, end: 6, text: 'A: The blue light is steady.' },
  { id: 'a4', start: 4, end: 5.5, text: 'B: I can see it too.' },
  { id: 'a5', start: 8, end: 10, text: '[wind] The screen remains clear.' },
  { id: 'a6', start: 12, end: 14, text: 'Do not remove {0}.' },
  { id: 'a7', start: 18, end: 21, text: 'The final signal arrives.' },
];
const buttons = [
  'Seek first cue',
  'Seek final cue',
  'Seek overlap',
  'Rate 0.5',
  'Rate 2',
  'Play briefly then pause',
  'Pause',
];
const phases = ['First', 'Final', 'Overlap', 'HalfRate', 'DoubleRate'].map(
  (suffix) => 'subtitleOriginal' + suffix,
);
const expectedControls = [
  'seek-first',
  'tick',
  'seek-final',
  'tick',
  'seek-overlap',
  'tick',
  'rate-half',
  'tick',
  'rate-double',
  'tick',
].map((suffix) => 'subtitle-' + suffix);
const expectedText =
  'Subtitle qualification page Baseline page text stays readable. Seek first cueSeek final cueSeek overlap Rate 0.5Rate 2Play briefly then pausePause';

export function loadEvidence(root = defaultRoot) {
  return Object.fromEntries(
    ['input', 'result', 'summary', 'accounting', 'execution'].map((name) => [
      name,
      json(path.join(root, name + '.json')),
    ]),
  );
}

export function independentIssues(data) {
  const { result: r, accounting: a, execution: e, summary, input } = data;
  const s = r.subtitle;
  const failures = [];
  const check = (name, action) => {
    try {
      action();
    } catch (error) {
      failures.push({ name, reason: error.message.slice(0, 240) });
    }
  };
  const media = (state) => {
    assert.equal(state.bounded, true);
    assert.equal(state.videoCount, 1);
    assert.equal(state.videoVisible, true);
    assert.equal(state.url, input.base + '/fixture');
    const m = state.media;
    assert.ok(Number.isFinite(m.currentTime) && m.currentTime >= 0 && m.currentTime <= 24);
    assert.equal(m.duration, 24);
    assert.equal(m.videoWidth, 320);
    assert.equal(m.videoHeight, 180);
    assert.equal(m.currentSrc, input.base + '/subtitle-media/media-a.webm');
    assert.ok(m.readyState >= 2);
    assert.equal(m.error, null);
    assert.equal(m.lastError, null);
    assert.equal(m.eventOverflow, false);
    assert.equal(m.tracks.length, 3);
    assert.deepEqual(
      m.tracks.map((t) => [t.mode, t.kind, t.language]),
      [
        ['hidden', 'subtitles', 'en'],
        ['disabled', 'subtitles', 'en'],
        ['disabled', 'subtitles', 'en'],
      ],
    );
    assert.deepEqual(m.tracks[0].cues, cues);
    assert.deepEqual(
      m.tracks.slice(1).map((t) => t.cues),
      [null, null],
    );
  };
  const caption = (state) => {
    const active = cues.filter(
      (cue) => cue.start <= state.media.currentTime && state.media.currentTime <= cue.end,
    );
    assert.ok(active.length);
    assert.equal(state.captions.length, 1);
    const c = state.captions[0];
    for (const key of ['connected', 'visible', 'sourceVisible', 'targetVisible'])
      assert.equal(c[key], true);
    assert.equal(c.id, 'immersive-translate-caption-window');
    assert.equal(normalize(c.source), normalize(active.map((cue) => cue.text).join(' ')));
    assert.equal(
      normalize(c.target),
      normalize(active.map((cue) => '合成译文 zh-CN ' + cue.text).join(' ')),
    );
    assert.ok(c.rect.width > 0 && c.rect.height > 0);
    return active.map((cue) => cue.id);
  };
  check('completion', () => {
    assert.equal(r.completed, true);
    assert.equal(r.willQuit, true);
    assert.equal(r.error, null);
    assert.deepEqual(e, { exitCode: 0, forced: false });
    assert.equal(summary.stable, true);
    assert.equal(Object.keys(r.checks).length, 24);
    assert.ok(Object.values(r.checks).every((v) => v === true));
    assert.equal(s.qualificationScope, 'native-loaded-hidden-plain-original-subtitle-feasibility');
  });
  check('nativeInstallation', () => {
    assert.equal(r.inputTraceOriginalSha256, input.originalInputSha);
    assert.equal(
      input.originalInputSha,
      '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
    );
    const installs = r.nativeScripts.filter((record) => record.phase === 'install');
    assert.equal(installs.length, 1);
    const install = installs[0];
    assert.equal(install.documentUrl, input.base + '/fixture');
    assert.equal(install.world, 2417);
    assert.equal(install.documentGeneration, 1);
    assert.equal(install.returned, true);
    assert.equal(install.result, true);
    assert.match(install.sourceSha256, /^[a-f0-9]{64}$/u);
    assert.ok(install.length > 5000000);
  });
  check('honestScope', () => {
    assert.equal(s.capabilitySetup, 'synthetic-main-setup');
    assert.equal(s.explicitCapabilitySetup, true);
    assert.equal(input.subtitleExplicitCapabilitySetup, true);
    assert.equal(s.autoPreferenceUi, 'NOT RUN');
    assert.equal(s.autoPreferenceStopUi, 'NOT RUN');
    assert.deepEqual(
      Object.keys(s.unsupported).sort(),
      [
        'showingTracks',
        'richTextAndAllStyles',
        'heldLateResponse',
        'fullscreen',
        'mediaOrTrackSwitch',
        'realSitesAndWatchingPerformance',
        'physicalOsOperation',
      ].sort(),
    );
    assert.ok(Object.values(s.unsupported).every((v) => v === 'NOT RUN'));
    assert.deepEqual(s.budget, {
      milliseconds: 120000,
      loopbackRequests: 100,
      fakeCalls: 20,
      realCalls: 0,
      media: 2,
      tracks: 3,
      cues: 32,
      sourceCharacters: 8192,
      physicalConcurrent: 2,
    });
    assert.ok(s.elapsedMs > 0 && s.elapsedMs <= 120000);
  });
  check('nativeDirectoryAllSamples', () => {
    media(s.initial);
    s.samples.forEach((sample) => media(sample.value));
    assert.equal(s.initial.media.currentTime, 0);
    assert.equal(s.initial.media.paused, true);
    assert.deepEqual(s.initialCounts, { typed: 0, provider: 0, begins: 0 });
  });
  phases.forEach((phase, index) =>
    check(phase, () => {
      const rows = s.samples.filter((sample) => sample.phase === phase);
      assert.equal(rows.length, 1);
      const state = rows[0].value;
      media(state);
      assert.equal(state.media.paused, true);
      assert.equal(state.media.busy, false);
      assert.equal(state.media.seeking, false);
      assert.equal(state.media.playbackRate, [1, 1, 1, 0.5, 2][index]);
      assert.deepEqual(
        caption(state),
        [['a1'], ['a7'], ['a3', 'a4'], ['a3', 'a4'], ['a3', 'a4']][index],
      );
    }),
  );
  check('pause', () => {
    media(s.pause.before);
    media(s.pause.after);
    caption(s.pause.before);
    caption(s.pause.after);
    assert.equal(s.pause.before.media.paused, true);
    assert.equal(s.pause.after.media.paused, true);
    assert.equal(s.pause.before.media.currentTime, s.pause.after.media.currentTime);
    assert.deepEqual(s.pause.before.captions, s.pause.after.captions);
  });
  check('captureAssociation', () => {
    assert.deepEqual(
      r.captures.map((capture) => capture.name),
      phases.map((phase) => 'original-subtitle-' + phase),
    );
    assert.equal(new Set(r.captures.map((capture) => capture.file)).size, 5);
    for (const capture of r.captures) {
      assert.equal(path.basename(capture.file), capture.name + '.png');
      assert.match(capture.sha256, /^[a-f0-9]{64}$/u);
    }
  });
  check('exactSourceProjection', () => {
    assert.deepEqual(
      s.sourceSnapshots.map((row) => row.phase),
      phases,
    );
    let lastCapture = 0;
    for (const { snapshot } of s.sourceSnapshots) {
      assert.equal(snapshot.visibleText, expectedText);
      assert.equal(snapshot.url, input.base + '/fixture');
      assert.equal(snapshot.title, 'Subtitle qualification');
      assert.deepEqual(snapshot.headings, [{ level: 1, text: 'Subtitle qualification page' }]);
      assert.deepEqual(
        snapshot.buttons,
        buttons.map((text, index) => ({ id: 'el-' + index, text })),
      );
      assert.deepEqual(snapshot.links, []);
      assert.deepEqual(
        { ...snapshot.meta, capturedAt: 0 },
        {
          capturedAt: 0,
          documentId: 2,
          readyState: 'complete',
          degraded: 'none',
          mainDocument: 'complete',
          warnings: [],
        },
      );
      assert.ok(snapshot.meta.capturedAt > lastCapture);
      lastCapture = snapshot.meta.capturedAt;
      assert.ok(!JSON.stringify(snapshot).includes('合成译文'));
      for (const cue of cues) assert.ok(!JSON.stringify(snapshot).includes(cue.text.trim()));
    }
  });
  check('nativeEventsControlsAndDelivery', () => {
    const events = s.nativeEvents;
    assert.ok(events.length > 20 && events.length <= 256);
    let at = 0;
    events.forEach((event, index) => {
      assert.equal(event.sequence, index + 1);
      assert.equal(event.trusted, true);
      assert.ok(event.at >= at);
      at = event.at;
      assert.equal(event.error, null);
      assert.equal(event.lastError, null);
    });
    assert.deepEqual(
      s.controls.map((c) => c.id),
      expectedControls,
    );
    for (const control of s.controls) {
      assert.equal(control.trusted, true);
      assert.ok(control.finishedSequence >= control.eventSequence);
      assert.equal(control.after.paused, true);
      assert.equal(control.after.error, null);
      if (control.id === 'subtitle-tick') {
        assert.ok(
          control.after.currentTime > control.before.currentTime &&
            control.after.currentTime - control.before.currentTime < 0.5,
        );
        assert.ok(
          events.some(
            (e) =>
              e.type === 'play' &&
              e.sequence > control.eventSequence &&
              e.sequence <= control.finishedSequence,
          ),
        );
      }
    }
    for (const type of [
      'loadedmetadata',
      'loadeddata',
      'timeupdate',
      'play',
      'pause',
      'seeking',
      'seeked',
      'ratechange',
    ])
      assert.ok(events.some((e) => e.type === type));
    [0.75, 18.5, 4.5].forEach((time, index) => {
      assert.equal(s.controls[index * 2].after.currentTime, time);
      assert.ok(events.some((e) => e.type === 'seeked' && e.currentTime === time));
    });
    assert.equal(s.controls[6].after.playbackRate, 0.5);
    assert.equal(s.controls[8].after.playbackRate, 2);
    assert.equal(r.clicks.length, 11);
    assert.deepEqual(
      r.clicks.slice(1).map((c) => c.selector),
      expectedControls.map((id) => '#' + id),
    );
    for (const click of r.clicks) {
      assert.equal(click.actual.trusted, true);
      assert.equal(click.actual.expected, true);
      for (const type of ['mousedown', 'mouseup', 'click'])
        assert.ok(click.events.some((e) => e.type === type && e.trusted && e.expected));
      assert.deepEqual(
        click.sends.map((s) => s.type),
        ['mouseMove', 'mouseDown', 'mouseUp'],
      );
      for (let index = 0; index < click.sends.length; index++) {
        const send = click.sends[index];
        assert.ok(['electron', 'cdp'].includes(send.transport));
        assert.ok(send.atMs <= send.returnedAtMs && send.returnedAtMs <= send.deliveredAtMs);
        if (index) assert.ok(send.atMs >= click.sends[index - 1].deliveredAtMs);
      }
      assert.ok(!click.failed);
      assert.ok(click.cleanup.cleanup.removed > 0);
    }
  });
  check('grantDirectoryAndTypedCorrelation', () => {
    assert.equal(r.subtitleBegins.length, 3);
    assert.equal(r.typedCalls.length, 5);
    r.subtitleBegins.forEach((begin, index) => {
      const p = begin.payload,
        g = begin.grant;
      assert.equal(begin.returned, true);
      assert.equal(p.mediaId, 'media9');
      assert.equal(p.trackId, 'track10');
      assert.equal(p.trackRevision, 13 + index * 2);
      assert.equal(g.operationId, p.operationId);
      assert.equal(g.generation, index + 1);
      assert.equal(g.service, 'aibrowse-model');
      assert.equal(g.targetLanguage, 'zh-CN');
      assert.deepEqual(
        p.cues,
        cues.map((cue, index) => ({ ...cue, id: 'cue' + (index + 1) })),
      );
    });
    const callsByGrant = [[], [], []];
    for (const call of r.typedCalls) {
      assert.equal(call.sourceLanguage, 'en');
      assert.equal(call.targetLanguage, 'zh-CN');
      assert.ok(!call.inputOperation && !call.hoverOperation && !call.selectionOperation);
      const begin = r.subtitleBegins.find(
        (b) =>
          b.grant.operationId === call.subtitleOperation.operationId &&
          b.grant.generation === call.subtitleOperation.generation,
      );
      assert.ok(begin);
      assert.ok(Number.isFinite(call.mediaTime));
      callsByGrant[begin.grant.generation - 1].push(call.paragraphs.map((p) => p.id));
      for (const p of call.paragraphs)
        assert.ok(begin.payload.cues.some((c) => c.id === p.id && c.text === p.text));
    }
    assert.deepEqual(callsByGrant, [
      [
        ['cue1', 'cue2', 'cue3', 'cue4'],
        ['cue5', 'cue6', 'cue7'],
      ],
      [['cue7']],
      [['cue3', 'cue4', 'cue5', 'cue6'], ['cue7']],
    ]);
    assert.deepEqual(
      r.typedCalls.map((c) => c.mediaTime),
      [
        s.controls[1].after.currentTime,
        s.controls[1].after.currentTime,
        s.controls[3].after.currentTime,
        s.controls[5].after.currentTime,
        s.controls[5].after.currentTime,
      ],
    );
    assert.equal(new Set(r.typedCalls.map((c) => c.requestId)).size, 5);
    assert.equal(
      r.operations.filter(
        (o) =>
          o.channel === 'translation-content:translate' && o.returned === true && o.ok === true,
      ).length,
      5,
    );
    assert.equal(
      r.operations.filter(
        (o) => o.channel === 'translation-content:begin-subtitle' && o.returned === true,
      ).length,
      3,
    );
  });
  check('futurePrefetch', () => {
    assert.ok(r.typedCalls[0].mediaTime < 1.2);
    assert.ok(r.typedCalls[1].mediaTime < 8);
    assert.equal(r.typedCalls[1].paragraphs.at(-1).id, 'cue7');
  });
  check('cancelAndNavigation', () => {
    assert.deepEqual(
      r.subtitleCancels.map((c) => [c.payload.operationId, c.returned, c.result]),
      [
        ['subtitle8', true, true],
        ['subtitle12', true, true],
        ['subtitle14', true, true],
      ],
    );
    assert.equal(s.cleanup.mechanism, 'ordinary-navigation');
    assert.deepEqual(s.cleanup.before, { typed: 5, provider: 5, begins: 3 });
    assert.deepEqual(s.cleanup.after, s.cleanup.before);
    assert.deepEqual(
      s.cleanup.oldOperationIds,
      r.subtitleBegins.map((b) => b.grant.operationId),
    );
    assert.deepEqual(s.cleanup.destination, {
      url: input.base + '/next',
      media: null,
      videoVisible: false,
      videoCount: 0,
      captions: [],
      bounded: true,
      baselineTitle: null,
      baselineText: null,
    });
  });
  check('physicalAndNetworkAccounting', () => {
    assert.equal(a.requests, 9);
    assert.equal(a.providerCalls, 5);
    assert.equal(a.realProviderCalls, 0);
    assert.equal(a.rejected, 0);
    assert.deepEqual(
      a.batches,
      r.typedCalls.map((c) => ({
        sourceLanguage: c.sourceLanguage,
        targetLanguage: c.targetLanguage,
        paragraphs: c.paragraphs,
      })),
    );
    assert.deepEqual(a.aborted, []);
    assert.deepEqual(a.released, [0, 1, 2, 3, 4]);
    assert.equal(a.providerConcurrent, 0);
    assert.equal(a.maxProviderConcurrent, 1);
    assert.deepEqual(r.network, { local: 4, denied: 0, provider: 5 });
    assert.equal(r.network.local + r.network.provider, a.requests);
    assert.deepEqual(r.networkAdmission, {
      version: 1,
      sessions: 3,
      productionRegistrations: 2,
      unsupportedRegistrations: 0,
      productionDenials: 0,
      callbackFailures: 0,
    });
    assert.deepEqual(summary.accounting, a);
  });
  check('zeroRuntimeErrors', () => {
    assert.deepEqual(r.uiErrors, []);
    assert.deepEqual(r.pausedErrors, []);
    assert.equal(r.uiErrorsOverflow, false);
    assert.equal(r.pageErrorsOverflow, false);
    assert.deepEqual(r.pageErrors, []);
  });
  return failures;
}

export function verifyReviewBinding(index, previous) {
  for (const [file, digest] of Object.entries(previous.sourceHashes))
    assert.equal(index[file].sha256, digest, file);
  for (const [file, digest] of Object.entries(previous.supportingSourceHashes ?? {}))
    assert.equal(index[file].sha256, digest, file);
  assert.equal(
    sha(
      Object.entries(previous.sourceHashes)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([f, h]) => f + '\0' + h + '\n')
        .join(''),
    ),
    previous.finalhash,
  );
}

export async function verifyArchives(root = defaultRoot, options = {}) {
  const sourceReview =
    options.sourceReview ??
    path.join(path.dirname(root), 'subtitle-stats-boundary-independent-review.json');
  const expectedStatus = options.expectedStatus ?? 'FAIL';
  assert.ok(['PASS', 'FAIL'].includes(expectedStatus));
  const { input, result, accounting } = loadEvidence(root);
  const index = json(path.join(root, 'bound-candidate.json'));
  const tools = json(path.join(root, 'bound-tools.json'));
  assert.deepEqual(
    Object.keys(index).sort(),
    Object.keys(input.binding)
      .filter((f) => !path.isAbsolute(f))
      .sort(),
  );
  let bytes = 0;
  for (const [original, entry] of Object.entries(index)) {
    assert.equal(input.binding[original], entry.sha256);
    assert.equal(entry.file, path.join('bound-candidate', entry.sha256));
    const file = path.resolve(root, entry.file),
      stat = fs.lstatSync(file);
    assert.equal(path.dirname(file), path.join(root, 'bound-candidate'));
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1);
    assert.equal(fs.realpathSync(file), file);
    assert.equal(stat.size, entry.bytes);
    assert.equal(hashFile(file), entry.sha256);
    bytes += stat.size;
  }
  for (const [original, entry] of Object.entries(tools)) {
    assert.equal(entry.sha256, input.binding[original]);
    assert.equal(entry.file, path.join('bound-tools', path.basename(original)));
    assert.equal(hashFile(path.join(root, entry.file)), entry.sha256);
  }
  for (const [file, digest] of Object.entries(input.binding).filter(([file]) =>
    path.isAbsolute(file),
  )) {
    // Only the explicitly bound public program and synthetic media are read.
    assert.ok(file === input.originalInputSource || path.dirname(file) === input.subtitleMediaRoot);
    assert.equal(hashFile(file), digest);
  }
  const previous = json(sourceReview);
  verifyReviewBinding(index, previous);
  for (const capture of result.captures) {
    assert.equal(path.dirname(capture.file), path.join(root, 'captures'));
    assert.equal(hashFile(capture.file), capture.sha256);
    assert.equal(fs.readFileSync(capture.file).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }
  const journalBytes = fs.readFileSync(path.join(root, 'live-accounting.jsonl'));
  assert.ok(journalBytes.length <= 16 * 1048576);
  assert.equal(journalBytes.at(-1), 10);
  const rows = journalBytes
    .toString('utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(rows.length <= 1024);
  rows.forEach((row, i) => {
    assert.equal(row.version, 1);
    assert.equal(row.sequence, i + 1);
    if (i)
      for (const k of [
        'requests',
        'providerCalls',
        'rejected',
        'realProviderCalls',
        'maxProviderConcurrent',
      ])
        assert.ok(row.snapshot[k] >= rows[i - 1].snapshot[k]);
    assert.ok(row.snapshot.providerConcurrent >= 0 && row.snapshot.providerConcurrent <= 2);
  });
  assert.deepEqual(rows.at(-1).snapshot, accounting);
  const mediaManifest = json(path.join(input.subtitleMediaRoot, 'manifest.json'));
  assert.equal(
    hashFile(path.join(input.subtitleMediaRoot, 'manifest.json')),
    result.subtitle.mediaFixture.manifestSha256,
  );
  assert.deepEqual(mediaManifest.assets, result.subtitle.mediaFixture.assets);
  for (const asset of mediaManifest.assets) {
    assert.equal(hashFile(path.join(input.subtitleMediaRoot, asset.name)), asset.sha256);
    assert.equal(fs.statSync(path.join(input.subtitleMediaRoot, asset.name)).size, asset.bytes);
  }
  const boundEvaluator = await import(
    pathToFileURL(path.join(root, 'bound-tools', 'subtitle-ui-result.mjs'))
  );
  const data = loadEvidence(root);
  assert.equal(data.summary.status, expectedStatus);
  assert.equal(data.summary.pass, expectedStatus === 'PASS');
  assert.deepEqual(
    boundEvaluator.subtitleUiIssues(
      data.result,
      data.execution,
      data.summary.stable,
      data.accounting,
    ),
    expectedStatus === 'PASS' ? [] : ['runtimeErrors'],
  );
  const diagnostic = await import(
    pathToFileURL(path.join(root, 'bound-tools', 'input-ui-diagnostic.cjs'))
  );
  const settings = diagnostic.default.readAtomicSettings(path.join(root, 'profile', 'translation'));
  assert.equal(settings.manifestSha256, result.subtitle.settingsRead.manifestSha256);
  assert.equal(settings.blockSha256, result.subtitle.settingsRead.blockSha256);
  assert.equal(settings.generation, 1);
  assert.equal(settings.settings.revision, 1);
  assert.equal(settings.settings.values.generalRule.enableSubtitle, true);
  assert.equal(settings.settings.values.subtitleTranslateService, 'aibrowse-model');
  const mediaTool = await import(
    pathToFileURL(path.join(root, 'bound-tools', 'subtitle-media-fixture.mjs'))
  );
  const parsedMedia = mediaTool.inspectSubtitleWebm(
    fs.readFileSync(path.join(input.subtitleMediaRoot, 'media-a.webm')),
  );
  assert.equal(parsedMedia.durationSeconds, 24);
  assert.equal(parsedMedia.seekPoints.length, 24);
  assert.equal(
    fs.readFileSync(path.join(input.subtitleMediaRoot, 'track-a.vtt'), 'utf8'),
    mediaTool.subtitleFixtureVtt(cues),
  );
  return {
    candidateFiles: Object.keys(index).length,
    candidateBytes: bytes,
    tools: Object.keys(tools).length,
    reviewedSourceFiles: Object.keys(previous.sourceHashes).length,
    reviewedSupportingFiles: Object.keys(previous.supportingSourceHashes ?? {}).length,
    sourceReview: path.basename(sourceReview),
    sourceFinalhash: previous.finalhash,
    journalRows: rows.length,
    journalBytes: journalBytes.length,
    screenshots: result.captures.length,
    syntheticSettings:
      'manifest/block hash verified; generation1/revision1/explicit enableSubtitle',
    mediaSeekPoints: parsedMedia.seekPoints.length,
    externalPublicOrSyntheticBindings:
      Object.keys(input.binding).length - Object.keys(index).length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : defaultRoot;
  const sourceReview = process.argv[3] ? path.resolve(process.argv[3]) : undefined;
  const expectedStatus = process.argv[4] ?? 'FAIL';
  const data = loadEvidence(root),
    issues = independentIssues(data),
    archives = await verifyArchives(root, { sourceReview, expectedStatus });
  const report = {
    verdict:
      issues.length === 0
        ? 'PASS：仅已加载hidden plain原字幕可行性限定scope；完整P0–P5未通过'
        : 'REPAIR：零页面错误或功能门未通过；完整scope及P0–P5未通过',
    root,
    issues,
    archives,
    pageErrors: data.result.pageErrors,
    mediaTimes: data.result.typedCalls.map((c) => c.mediaTime),
    actualRunsByReviewer: { native: 0, network: 0, provider: 0 },
    hashes: Object.fromEntries(
      [
        'input.json',
        'result.json',
        'summary.json',
        'accounting.json',
        'execution.json',
        'bound-candidate.json',
        'bound-tools.json',
        'live-accounting.jsonl',
        'process.log',
      ].map((name) => [name, hashFile(path.join(root, name))]),
    ),
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exitCode = (
    expectedStatus === 'PASS'
      ? issues.length === 0
      : issues.length === 1 && issues[0].name === 'zeroRuntimeErrors'
  )
    ? 0
    : 1;
}

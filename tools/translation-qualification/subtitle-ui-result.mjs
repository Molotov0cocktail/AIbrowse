import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import C from './subtitle-ui-contract.cjs';

export const qualificationScope = C.qualificationScope;
const phases = Object.freeze([
  ['subtitleOriginalFirst', ['a1'], 1],
  ['subtitleOriginalFinal', ['a7'], 1],
  ['subtitleOriginalOverlap', ['a3', 'a4'], 1],
  ['subtitleOriginalHalfRate', ['a3', 'a4'], 0.5],
  ['subtitleOriginalDoubleRate', ['a3', 'a4'], 2],
]);
export const requiredChecks = Object.freeze([
  'ordinaryEntry',
  'providerConfigured',
  'originalInstalled',
  'prepareWithoutTranslation',
  'subtitleCapabilityExplicitSetup',
  'subtitleDefaultPausedNoRequests',
  'subtitleNativeDirectory',
  ...phases.flatMap(([phase]) => [phase, phase + 'SourceProjection']),
  'subtitlePauseStable',
  'subtitleFuturePrefetch',
  'subtitleNavigationCleanup',
  'subtitleTrustedMediaControls',
  'subtitleNativeMediaEvents',
  'subtitleSourceProjection',
  'noNativeExtension',
]);
export const SUBTITLE_UI_CHECKS = requiredChecks;
const normalize = (value) =>
  typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : null;
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const id = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/u.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const activeAt = (time) => C.cues.filter((cue) => time >= cue.start && time <= cue.end);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const exactCues = (value, nativeIds = false) =>
  Array.isArray(value) &&
  value.length === C.cues.length &&
  new Set(value.map((cue) => cue.id)).size === value.length &&
  value.every(
    (cue, index) =>
      id(cue.id) &&
      (!nativeIds || cue.id === C.cues[index].id) &&
      cue.start === C.cues[index].start &&
      cue.end === C.cues[index].end &&
      cue.text === C.cues[index].text,
  );

function validMedia(state) {
  const media = state?.media;
  if (
    state?.bounded !== true ||
    state.videoVisible !== true ||
    state.videoCount !== 1 ||
    state.baselineTitle !== C.baselineTitle ||
    state.baselineText !== C.baselineText ||
    !media ||
    !finite(media.currentTime) ||
    media.currentTime < 0 ||
    media.currentTime > 24 ||
    !finite(media.duration) ||
    Math.abs(media.duration - 24) > 1 / 15 ||
    media.videoWidth !== 320 ||
    media.videoHeight !== 180 ||
    !Number.isInteger(media.readyState) ||
    media.readyState < 2 ||
    media.readyState > 4 ||
    media.error !== null ||
    media.lastError !== null ||
    media.eventOverflow !== false ||
    !Array.isArray(media.tracks) ||
    media.tracks.length !== 3 ||
    media.tracks[0].kind !== 'subtitles' ||
    media.tracks[0].language !== 'en' ||
    media.tracks[0].mode !== 'hidden' ||
    !exactCues(media.tracks[0].cues, true) ||
    !media.tracks.slice(1).every((track) => track.mode === 'disabled') ||
    !positive(media.eventSequence)
  )
    return false;
  const url = new URL(state.url),
    source = new URL(media.currentSrc);
  return (
    url.protocol === 'http:' &&
    url.hostname === '127.0.0.1' &&
    url.port !== '' &&
    source.origin === url.origin &&
    source.pathname === '/subtitle-media/media-a.webm' &&
    media.tracks.reduce((sum, track) => sum + (track.cues?.length ?? 0), 0) <= 32 &&
    media.tracks.reduce(
      (sum, track) =>
        sum + (track.cues ?? []).reduce((count, cue) => count + Buffer.byteLength(cue.text), 0),
      0,
    ) <= 8192
  );
}

function captionMatches(state) {
  const active = activeAt(state.media.currentTime);
  const captions = state.captions;
  if (!active.length || !Array.isArray(captions) || captions.length !== 1) return false;
  const caption = captions[0];
  return (
    caption.connected === true &&
    caption.visible === true &&
    caption.sourceVisible === true &&
    caption.targetVisible === true &&
    finite(caption.rect?.x) &&
    finite(caption.rect?.y) &&
    finite(caption.rect?.width) &&
    caption.rect.width > 0 &&
    finite(caption.rect?.height) &&
    caption.rect.height > 0 &&
    normalize(caption.source) === normalize(active.map((cue) => cue.text).join(' ')) &&
    normalize(caption.target) ===
      normalize(active.map((cue) => C.targetPrefix + cue.text).join(' '))
  );
}

// This projection preserves the complete original error strings and never mutates raw evidence.
// Only original-UI protocol errors may be retained; pageErrors have a strict zero threshold.
export function classifySubtitleUiErrors(report) {
  const original = Array.isArray(report?.uiErrors) ? report.uiErrors : null;
  return {
    qualificationScope,
    observedOriginalUiErrorsCount: original?.length ?? null,
    retainedOriginalUiErrors:
      original?.filter((message) => C.retainedOriginalUiErrorMessages.includes(message)) ?? null,
    unknownOriginalUiErrors:
      original?.filter((message) => !C.retainedOriginalUiErrorMessages.includes(message)) ?? null,
    retainedOriginalUiErrorCounts:
      original === null
        ? null
        : C.retainedOriginalUiErrorMessages.map((message) => ({
            message,
            count: original.filter((value) => value === message).length,
          })),
  };
}

// Returns precise failed gates for offline audit. A missing observation is never synthesized.
export function subtitleUiIssues(report, execution, stable, accounting) {
  const issues = [];
  const expect = (condition, name) => {
    if (condition !== true) issues.push(name);
  };
  try {
    expect(execution?.exitCode === 0 && execution.forced === false, 'execution');
    expect(stable === true, 'sourceBinding');
    expect(
      report?.completed === true && report.willQuit === true && report.error === null,
      'lifecycle',
    );
    expect(
      requiredChecks.every((key) => report?.checks?.[key] === true) &&
        Object.values(report.checks).every((value) => value === true),
      'requiredChecks',
    );
    expect(report?.mode === 'FULL', 'mode');
    const subtitle = report?.subtitle;
    if (!subtitle) return [...issues, 'subtitleEvidence'];
    expect(subtitle.qualificationScope === qualificationScope, 'qualificationScope');
    expect(
      subtitle.capabilitySetup === 'synthetic-main-setup' &&
        subtitle.explicitCapabilitySetup === true &&
        subtitle.autoPreferenceUi === 'NOT RUN' &&
        subtitle.autoPreferenceStopUi === 'NOT RUN',
      'capabilityAndPreferenceSemantics',
    );
    expect(
      [
        'showingTracks',
        'richTextAndAllStyles',
        'heldLateResponse',
        'fullscreen',
        'mediaOrTrackSwitch',
        'realSitesAndWatchingPerformance',
        'physicalOsOperation',
      ].every((key) => subtitle.unsupported?.[key] === 'NOT RUN'),
      'scopeHonesty',
    );
    expect(
      same(subtitle.budget, {
        milliseconds: 120000,
        loopbackRequests: 100,
        fakeCalls: 20,
        realCalls: 0,
        media: 2,
        tracks: 3,
        cues: 32,
        sourceCharacters: 8192,
        physicalConcurrent: 2,
      }) &&
        finite(subtitle.elapsedMs) &&
        subtitle.elapsedMs > 0 &&
        subtitle.elapsedMs <= 120000,
      'scopeBudget',
    );
    expect(
      subtitle.settingsRead?.origin === 'atomic-state-v1' &&
        positive(subtitle.settingsRead.generation) &&
        Number.isSafeInteger(subtitle.settingsRead.revision) &&
        subtitle.settingsRead.revision >= 0 &&
        hash(subtitle.settingsRead.manifestSha256) &&
        hash(subtitle.settingsRead.blockSha256) &&
        subtitle.settingsRead.capabilityEnabled === true &&
        ['inherit', 'aibrowse-model'].includes(subtitle.settingsRead.subtitleService),
      'persistedCapability',
    );
    expect(
      subtitle.popupCleanup?.existed === true &&
        subtitle.popupCleanup.destroyed === true &&
        ((subtitle.popupCleanup.container === 'window' &&
          subtitle.popupCleanup.windowDestroyed === true) ||
          (subtitle.popupCleanup.container === 'view' &&
            typeof subtitle.popupCleanup.viewAttached === 'boolean' &&
            typeof subtitle.popupCleanup.viewVisible === 'boolean' &&
            (!subtitle.popupCleanup.viewAttached || !subtitle.popupCleanup.viewVisible))),
      'popupCleanup',
    );
    const fixture = subtitle.mediaFixture;
    expect(
      hash(fixture?.manifestSha256) &&
        fixture.contentReproducible === true &&
        fixture.crossEnvironmentByteReproducible === 'NOT CLAIMED' &&
        Array.isArray(fixture.assets) &&
        fixture.assets.length === 5 &&
        new Set(fixture.assets.map((asset) => asset.name)).size === 5 &&
        ['media-a.webm', 'media-b.webm', 'track-a.vtt', 'track-a-alt.vtt', 'track-b.vtt'].every(
          (name) =>
            fixture.assets.some(
              (asset) =>
                asset.name === name &&
                hash(asset.sha256) &&
                positive(asset.bytes) &&
                asset.bytes <= (name.endsWith('.webm') ? 4 * 1048576 : 8192) &&
                asset.route === '/subtitle-media/' + name,
            ),
        ),
      'mediaFixtureIdentity',
    );
    const initial = subtitle.initial;
    expect(
      validMedia(initial) &&
        initial.media.paused === true &&
        initial.media.currentTime === 0 &&
        initial.media.playbackRate === 1 &&
        initial.media.seeking === false &&
        initial.media.busy === false &&
        same(subtitle.initialCounts, { typed: 0, provider: 0, begins: 0 }),
      'defaultPaused',
    );
    expect(
      Array.isArray(subtitle.samples) &&
        subtitle.samples.length >= 7 &&
        subtitle.samples.every((sample) => validMedia(sample.value)),
      'mediaSamples',
    );
    for (const [phase, ids, rate] of phases) {
      const matching = subtitle.samples?.filter((sample) => sample.phase === phase) ?? [];
      const state = matching[0]?.value;
      expect(
        matching.length === 1 &&
          validMedia(state) &&
          state.media.paused === true &&
          state.media.seeking === false &&
          state.media.busy === false &&
          state.media.playbackRate === rate &&
          same(
            activeAt(state.media.currentTime).map((cue) => cue.id),
            ids,
          ) &&
          captionMatches(state),
        phase,
      );
      expect(
        report.captures?.some(
          (capture) =>
            capture.name === 'original-subtitle-' + phase &&
            typeof capture.file === 'string' &&
            capture.file.endsWith('.png') &&
            hash(capture.sha256),
        ),
        phase + 'PngEvidence',
      );
    }
    const pause = subtitle.pause;
    expect(
      validMedia(pause?.before) &&
        validMedia(pause?.after) &&
        pause.before.media.paused === true &&
        pause.after.media.paused === true &&
        pause.before.media.currentTime === pause.after.media.currentTime &&
        captionMatches(pause.before) &&
        captionMatches(pause.after) &&
        normalize(pause.before.captions[0].source) === normalize(pause.after.captions[0].source) &&
        normalize(pause.before.captions[0].target) === normalize(pause.after.captions[0].target),
      'pauseStable',
    );
    const snapshots = subtitle.sourceSnapshots;
    expect(
      Array.isArray(snapshots) &&
        snapshots.length === phases.length &&
        phases.every(([phase]) => snapshots.filter((item) => item.phase === phase).length === 1) &&
        snapshots.every(
          ({ snapshot }) =>
            typeof snapshot?.visibleText === 'string' &&
            snapshot.visibleText.includes(C.baselineTitle) &&
            snapshot.visibleText.includes(C.baselineText) &&
            !JSON.stringify(snapshot).includes('合成译文') &&
            !C.cues.some((cue) => JSON.stringify(snapshot).includes(cue.text.trim())),
        ),
      'sourceProjection',
    );
    const events = subtitle.nativeEvents;
    expect(
      Array.isArray(events) &&
        events.length > 0 &&
        events.length <= 256 &&
        events.every(
          (event, index) =>
            event.sequence === index + 1 &&
            event.trusted === true &&
            finite(event.at) &&
            finite(event.currentTime) &&
            event.currentTime >= 0 &&
            typeof event.paused === 'boolean' &&
            [0.5, 1, 2].includes(event.playbackRate) &&
            event.error === null,
        ) &&
        ['loadedmetadata', 'timeupdate', 'seeking', 'seeked', 'play', 'pause', 'ratechange'].every(
          (type) => events.some((event) => event.type === type),
        ),
      'nativeMediaEvents',
    );
    const controls = subtitle.controls;
    const expectedControls = [
      'subtitle-seek-first',
      'subtitle-tick',
      'subtitle-seek-final',
      'subtitle-tick',
      'subtitle-seek-overlap',
      'subtitle-tick',
      'subtitle-rate-half',
      'subtitle-tick',
      'subtitle-rate-double',
      'subtitle-tick',
    ];
    expect(
      Array.isArray(controls) &&
        same(
          controls.map((control) => control.id),
          expectedControls,
        ) &&
        controls.every(
          (control) =>
            control.trusted === true &&
            Number.isInteger(control.eventSequence) &&
            control.eventSequence >= 0 &&
            Number.isInteger(control.finishedSequence) &&
            control.finishedSequence >= control.eventSequence &&
            finite(control.before?.currentTime) &&
            finite(control.after?.currentTime) &&
            control.after.paused === true &&
            control.after.error === null &&
            control.after.lastError === null,
        ) &&
        controls
          .filter((control) => control.id === 'subtitle-tick')
          .every(
            (control) =>
              control.before.paused === true &&
              control.after.currentTime > control.before.currentTime &&
              control.after.currentTime - control.before.currentTime < 0.5 &&
              events.some(
                (event) =>
                  event.type === 'play' &&
                  event.sequence > control.eventSequence &&
                  event.sequence <= control.finishedSequence,
              ),
          ) &&
        [0.75, 18.5, 4.5].every(
          (time, index) =>
            Math.abs(controls[index * 2].after.currentTime - time) <= 1 / 15 &&
            events.some(
              (event) => event.type === 'seeked' && Math.abs(event.currentTime - time) <= 1 / 15,
            ),
        ) &&
        controls[6].after.playbackRate === 0.5 &&
        controls[8].after.playbackRate === 2,
      'trustedMediaControls',
    );
    expect(
      report.clicks?.length > 0 &&
        report.clicks.every(
          (click) => click.actual?.trusted === true && click.actual.expected === true,
        ) &&
        expectedControls.every((control) =>
          report.clicks.some(
            (click) => click.selector === '#' + control && click.actual?.trusted === true,
          ),
        ),
      'trustedClickLedger',
    );
    const begins = report.subtitleBegins;
    expect(
      Array.isArray(begins) &&
        begins.length >= 3 &&
        begins.length <= 8 &&
        begins.every((begin, index) => {
          const payload = begin.payload,
            grant = begin.grant;
          const previous = begins[index - 1];
          return (
            begin.returned === true &&
            id(payload?.operationId) &&
            id(payload.mediaId) &&
            id(payload.trackId) &&
            positive(payload.trackRevision) &&
            payload.sourceLanguage === 'en' &&
            payload.targetLanguage === C.target &&
            exactCues(payload.cues) &&
            grant?.operationId === payload.operationId &&
            positive(grant.generation) &&
            grant.targetLanguage === C.target &&
            grant.service === 'aibrowse-model' &&
            (!previous || grant.generation > previous.grant.generation)
          );
        }) &&
        new Set(begins.map((begin) => begin.grant.operationId)).size === begins.length,
      'typedSourceDirectories',
    );
    const calls = report.typedCalls;
    const registeredCall = (call) => {
      const token = call.subtitleOperation;
      const begin = begins.find(
        (entry) =>
          entry.grant.operationId === token?.operationId &&
          entry.grant.generation === token?.generation,
      );
      return (
        begin &&
        !call.inputOperation &&
        !call.hoverOperation &&
        !call.selectionOperation &&
        id(call.requestId) &&
        call.sourceLanguage === 'en' &&
        call.targetLanguage === C.target &&
        finite(call.mediaTime) &&
        call.mediaTime >= 0 &&
        call.mediaTime < 24 &&
        Array.isArray(call.paragraphs) &&
        call.paragraphs.length > 0 &&
        call.paragraphs.length <= 32 &&
        new Set(call.paragraphs.map((paragraph) => paragraph.id)).size === call.paragraphs.length &&
        call.paragraphs.every((paragraph) =>
          begin.payload.cues.some((cue) => paragraph.id === cue.id && paragraph.text === cue.text),
        )
      );
    };
    expect(
      Array.isArray(calls) &&
        calls.length > 0 &&
        calls.length <= 20 &&
        calls.every(registeredCall) &&
        new Set(calls.map((call) => call.requestId)).size === calls.length &&
        begins.every((begin) =>
          calls.some(
            (call) =>
              call.subtitleOperation?.operationId === begin.grant.operationId &&
              call.subtitleOperation.generation === begin.grant.generation,
          ),
        ),
      'typedSubtitleRequests',
    );
    expect(
      calls?.some((call) => {
        if (!registeredCall(call)) return false;
        const begin = begins.find(
          (entry) => entry.grant.operationId === call.subtitleOperation.operationId,
        );
        return call.paragraphs.some(
          (paragraph) =>
            call.mediaTime < begin.payload.cues.find((cue) => cue.id === paragraph.id).start,
        );
      }),
      'futurePrefetchClock',
    );
    const cancels = report.subtitleCancels;
    expect(
      Array.isArray(cancels) &&
        cancels.every(
          (cancel) =>
            id(cancel.payload?.operationId) &&
            cancel.returned === true &&
            typeof cancel.result === 'boolean',
        ) &&
        begins
          .slice(0, -1)
          .every((begin) =>
            cancels.some(
              (cancel) =>
                cancel.payload.operationId === begin.grant.operationId &&
                (cancel.payload.generation === undefined ||
                  cancel.payload.generation === begin.grant.generation) &&
                cancel.result === true,
            ),
          ),
      'seekOperationRetirement',
    );
    const cleanup = subtitle.cleanup;
    expect(
      cleanup?.mechanism === 'ordinary-navigation' &&
        cleanup.destination?.bounded === true &&
        cleanup.destination.videoCount === 0 &&
        cleanup.destination.media === null &&
        cleanup.destination.captions?.length === 0 &&
        cleanup.destination.url === new URL('/next', initial.url).href &&
        cleanup.before?.typed === cleanup.after?.typed &&
        cleanup.before?.provider === cleanup.after?.provider &&
        cleanup.after.typed === calls.length &&
        cleanup.after.provider === accounting?.providerCalls &&
        same(
          cleanup.oldOperationIds,
          begins.map((begin) => begin.grant.operationId),
        ),
      'navigationCleanup',
    );
    const admission = report.networkAdmission;
    expect(
      report.network?.denied === 0 &&
        Number.isSafeInteger(report.network.local) &&
        report.network.local > 0 &&
        admission?.version === 1 &&
        positive(admission.sessions) &&
        Number.isSafeInteger(admission.productionRegistrations) &&
        admission.productionRegistrations >= 0 &&
        admission.unsupportedRegistrations === 0 &&
        admission.productionDenials === 0 &&
        admission.callbackFailures === 0,
      'networkObservation',
    );
    const bodyKey = (batch) =>
      JSON.stringify([batch.sourceLanguage, batch.targetLanguage, batch.paragraphs]);
    expect(
      Number.isSafeInteger(accounting?.requests) &&
        accounting.requests > 0 &&
        accounting.requests <= 100 &&
        accounting.rejected === 0 &&
        accounting.realProviderCalls === 0 &&
        accounting.providerCalls === calls.length &&
        accounting.providerCalls <= 20 &&
        accounting.providerConcurrent === 0 &&
        positive(accounting.maxProviderConcurrent) &&
        accounting.maxProviderConcurrent <= 2 &&
        Array.isArray(accounting.batches) &&
        accounting.batches.length === calls.length &&
        same(accounting.batches.map(bodyKey).sort(), calls.map(bodyKey).sort()) &&
        Array.isArray(accounting.aborted) &&
        accounting.aborted.length === 0 &&
        Array.isArray(accounting.released) &&
        accounting.released.length === calls.length &&
        new Set(accounting.released).size === calls.length &&
        accounting.released.every(
          (index) => Number.isSafeInteger(index) && index >= 0 && index < calls.length,
        ),
      'providerBodyAndPhysicalAccounting',
    );
    expect(
      Array.isArray(report.uiErrors) &&
        report.uiErrorsOverflow === false &&
        report.pageErrorsOverflow === false &&
        classifySubtitleUiErrors(report).unknownOriginalUiErrors.length === 0 &&
        Array.isArray(report.pageErrors) &&
        report.pageErrors.length === 0 &&
        Array.isArray(report.pausedErrors) &&
        report.pausedErrors.length === 0,
      'runtimeErrors',
    );
  } catch {
    issues.push('malformedEvidence');
  }
  return issues;
}

export function evaluateSubtitleUi(report, execution, stable, accounting) {
  return subtitleUiIssues(report, execution, stable, accounting).length === 0;
}

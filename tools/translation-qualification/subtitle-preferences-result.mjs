import { URL } from 'node:url';
import C from './subtitle-preferences-contract.cjs';
export const qualificationScope = C.qualificationScope;
export const requiredChecks = Object.freeze([
  'ordinaryEntry',
  'providerConfigured',
  'originalInstalled',
  'prepareWithoutTranslation',
  'subtitlePreferencesScenarioCompleted',
  'noNativeExtension',
]);
export const SUBTITLE_PREFERENCES_CHECKS = requiredChecks;
// Compare JSON data, independent of object insertion order and VM object prototypes.
// Arrays retain their order; missing keys and non-JSON values never compare equal.
function same(a, b) {
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'string' || typeof a === 'boolean') return a === b;
  if (typeof a === 'number') return Number.isFinite(a) && Number.isFinite(b) && a === b;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      Object.keys(a).length === a.length &&
      Object.keys(b).length === b.length &&
      a.every((value, index) => Object.hasOwn(b, index) && same(value, b[index]))
    );
  if (
    Object.prototype.toString.call(a) !== '[object Object]' ||
    Object.prototype.toString.call(b) !== '[object Object]'
  )
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
  );
}
const bodyKey = (x) => JSON.stringify([x?.sourceLanguage, x?.targetLanguage, x?.paragraphs]);
const sourceText =
  'Subtitle qualification page Baseline page text stays readable. Seek first cueSeek final cueSeek overlap Rate 0.5Rate 2Play briefly then pausePause';
const buttonTexts = [
  'Seek first cue',
  'Seek final cue',
  'Seek overlap',
  'Rate 0.5',
  'Rate 2',
  'Play briefly then pause',
  'Pause',
];
const controlSequence = [
  'first',
  'tick',
  'first',
  'tick',
  'first',
  'tick',
  'tick',
  'first',
  'tick',
].map((k) => C.controls[k].slice(1));
const validAuthority = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 1024;
const validId = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/u.test(value);
const authorityKey = (authority, id) => JSON.stringify([authority, id]);
// Null is an observed denial/retirement result, never evidence of a successful grant.
// Causality is intentionally unattributed without an independent retirement observation.
export function classifySubtitlePreferenceBegins(begins) {
  if (!Array.isArray(begins)) return null;
  return begins.map((begin) => ({
    authority: begin?.authority ?? null,
    operationId: begin?.payload?.operationId ?? null,
    outcome:
      begin?.returned !== true
        ? 'incomplete-or-thrown'
        : begin.grant === null
          ? 'denied-or-retired-unattributed'
          : begin.grant && typeof begin.grant === 'object'
            ? 'grant-requires-validation'
            : 'missing-result',
  }));
}
const hash = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const normalize = (v) => (typeof v === 'string' ? v.replace(/\s+/gu, ' ').trim() : null);
const exactCues = (rows, native = false) =>
  Array.isArray(rows) &&
  rows.length === C.cues.length &&
  new Set(rows.map((x) => x.id)).size === rows.length &&
  rows.every(
    (row, i) =>
      typeof row.id === 'string' &&
      row.id.length > 0 &&
      (!native || row.id === C.cues[i].id) &&
      row.start === C.cues[i].start &&
      row.end === C.cues[i].end &&
      row.text === C.cues[i].text,
  );
const settingsValid = (s) =>
  s?.origin === 'atomic-state-v1' &&
  Number.isSafeInteger(s.generation) &&
  s.generation > 0 &&
  Number.isSafeInteger(s.settings?.revision) &&
  s.settings.revision >= 0 &&
  hash(s.manifestSha256) &&
  hash(s.blockSha256) &&
  !Object.hasOwn(s.settings.values.generalRule ?? {}, 'enableSubtitle') &&
  s.settings.values.subtitleTranslateService === 'aibrowse-model';
const controlValid = (x, key, checked) =>
  x?.id === C.ids[key] &&
  x.name === x.id &&
  x.checked === checked &&
  typeof x.text === 'string' &&
  x.text.trim().length > 0 &&
  typeof x.selector === 'string' &&
  x.selector.includes(JSON.stringify(x.id));
const visibleCaption = (s) => {
  const active = C.cues.filter(
      (c) => c.start <= s.media.currentTime && c.end >= s.media.currentTime,
    ),
    c = s.captions?.[0];
  return (
    active.length > 0 &&
    s.captions.length === 1 &&
    c.connected === true &&
    c.visible === true &&
    c.sourceVisible === true &&
    c.targetVisible === true &&
    normalize(c.source) === normalize(active.map((x) => x.text).join(' ')) &&
    normalize(c.target) === normalize(active.map((x) => C.targetPrefix + x.text).join(' '))
  );
};
const emptyCaption = (s) =>
  Array.isArray(s.captions) && s.captions.every((c) => !c.source?.trim() && !c.target?.trim());
const validMedia = (s) =>
  s?.bounded === true &&
  s.videoVisible === true &&
  s.videoCount === 1 &&
  s.baselineTitle === C.baselineTitle &&
  s.baselineText === C.baselineText &&
  s.media?.paused === true &&
  s.media.busy === false &&
  s.media.seeking === false &&
  s.media.error === null &&
  s.media.lastError === null &&
  s.media.eventOverflow === false &&
  Number.isSafeInteger(s.media.eventSequence) &&
  s.media.eventSequence > 0 &&
  Number.isFinite(s.media.currentTime) &&
  s.media.currentTime >= 0 &&
  s.media.currentTime < 24 &&
  Math.abs(s.media.duration - 24) <= 1 / 15 &&
  s.media.videoWidth === 320 &&
  s.media.videoHeight === 180 &&
  s.media.readyState >= 2 &&
  s.media.playbackRate === 1 &&
  s.media.tracks?.length === 3 &&
  s.media.tracks[0].mode === 'hidden' &&
  s.media.tracks[0].kind === 'subtitles' &&
  s.media.tracks[0].language === 'en' &&
  exactCues(s.media.tracks[0].cues, true) &&
  s.media.tracks.slice(1).every((t) => t.mode === 'disabled') &&
  new URL(s.url).protocol === 'http:' &&
  new URL(s.url).hostname === '127.0.0.1' &&
  new URL(s.url).port !== '' &&
  new URL(s.media.currentSrc).origin === new URL(s.url).origin &&
  new URL(s.media.currentSrc).pathname === '/subtitle-media/media-a.webm';

export function subtitlePreferencesIssues(report, execution, stable, accounting) {
  const issues = [],
    expect = (value, name) => {
      if (value !== true) issues.push(name);
    };
  try {
    expect(
      execution?.exitCode === 0 && execution.forced === false && stable === true,
      'executionAndBinding',
    );
    expect(
      report?.completed === true &&
        report.willQuit === true &&
        report.error === null &&
        report.mode === 'FULL',
      'lifecycle',
    );
    expect(
      requiredChecks.every((k) => report.checks?.[k] === true) &&
        Object.values(report.checks ?? {}).every((v) => v === true),
      'checks',
    );
    const p = report.subtitlePreferences;
    if (!p) return [...issues, 'preferencesEvidence'];
    expect(
      p.qualificationScope === qualificationScope &&
        p.explicitCapabilitySetup === false &&
        p.elapsedMs > 0 &&
        p.elapsedMs <= 180000,
      'scopeBudget',
    );
    expect(
      settingsValid(p.initialSettings) && settingsValid(p.finalSettings),
      'noLegacyCapability',
    );
    expect(
      controlValid(p.initialControls?.auto, 'auto', true) &&
        controlValid(p.initialControls?.disabled, 'disabled', false) &&
        controlValid(p.reopenedControls?.auto, 'auto', false) &&
        controlValid(p.reopenedControls?.disabled, 'disabled', false),
      'originalDefaultsAndReadback',
    );
    const changes = [
      ['auto', false],
      ['auto', true],
      ['disabled', true],
      ['disabled', false],
      ['auto', false],
    ];
    expect(Array.isArray(p.saves) && p.saves.length === 5, 'fiveOriginalTransitions');
    for (const [index, [key, desired]] of changes.entries()) {
      const row = p.saves?.[index],
        prior = index ? p.saves[index - 1]?.after : p.initialSettings;
      expect(
        row?.key === key &&
          row.desired === desired &&
          settingsValid(row.before) &&
          settingsValid(row.after) &&
          same(prior, row.before) &&
          row.after.generation === row.before.generation + 1 &&
          row.after.settings.revision === row.before.settings.revision + 1 &&
          row.before.manifestSha256 !== row.after.manifestSha256 &&
          row.before.blockSha256 !== row.after.blockSha256 &&
          row.after.settings.values.generalRule?.['subtitleRule.add']?.[
            key === 'auto' ? 'autoEnableSubtitle' : 'disabled'
          ] === desired,
        'cas-' + index,
      );
      const expectedValues = JSON.parse(JSON.stringify(row.before.settings.values));
      expectedValues.generalRule ??= {};
      expectedValues.generalRule['subtitleRule.add'] ??= {};
      expectedValues.generalRule['subtitleRule.add'][
        key === 'auto' ? 'autoEnableSubtitle' : 'disabled'
      ] = desired;
      expect(same(row.after.settings.values, expectedValues), 'casOnlyPreference-' + index);
      const click = report.clicks?.[row?.clickIndex];
      expect(
        controlValid(row?.target, key, !desired) &&
          controlValid(row?.readback, key, desired) &&
          click?.label === row.target.text &&
          click.selector === row.target.selector &&
          click.actual?.trusted === true &&
          ['mousedown', 'mouseup', 'click'].every((type) =>
            click.events?.some((e) => e.type === type && e.trusted === true),
          ) &&
          row.observation?.overflow === false &&
          same(row.observation.rows, [
            { id: C.ids[key], name: C.ids[key], checked: desired, trusted: true, type: 'change' },
          ]),
        'trustedPreferenceGesture-' + index,
      );
      expect(
        Number.isSafeInteger(row?.installBefore) &&
          row.installAfter === row.installBefore + 1 &&
          row.install?.phase === 'install' &&
          row.install.world === 2417 &&
          row.install.returned === true &&
          row.install.result === true &&
          hash(row.install.sourceSha256) &&
          report.nativeScripts?.some((x) => same(x, row.install)),
        'reinstall-' + index,
      );
      const installed = report.nativeScripts.filter(
        (x) =>
          x.pageId === row.install.pageId &&
          x.phase === 'install' &&
          x.returned === true &&
          x.result === true,
      );
      expect(
        row.installAfter <= installed.length &&
          same(installed[row.installAfter - 1], row.install) &&
          (index === 0 || row.installBefore === p.saves[index - 1].installAfter),
        'installChain-' + index,
      );
    }
    expect(same(p.finalSettings, p.saves?.at(-1)?.after), 'finalPersistence');
    const phases = [
      'initial',
      'off',
      'on',
      'pause-before',
      'pause-after',
      'disabled',
      'held',
      'cancelled',
      'late-release',
    ];
    expect(
      Array.isArray(p.samples) &&
        same(
          p.samples.map((x) => x.phase),
          phases,
        ) &&
        p.samples.every(
          (x) =>
            validMedia(x.value) &&
            ['typed', 'provider', 'begins'].every(
              (k) => Number.isSafeInteger(x.counts?.[k]) && x.counts[k] >= 0,
            ),
        ),
      'nativeMediaDirectoryAndClock',
    );
    const samples = Object.fromEntries(p.samples.map((x) => [x.phase, x]));
    expect(
      samples.initial.value.media.currentTime === 0 &&
        same(samples.initial.counts, { typed: 0, provider: 0, begins: 0 }) &&
        same(samples.off.counts, samples.initial.counts) &&
        emptyCaption(samples.off.value),
      'offNoRequests',
    );
    expect(
      samples.on.counts.typed > 0 &&
        samples.on.counts.provider > 0 &&
        visibleCaption(samples.on.value) &&
        visibleCaption(samples['pause-before'].value) &&
        visibleCaption(samples['pause-after'].value) &&
        samples['pause-before'].value.media.currentTime ===
          samples['pause-after'].value.media.currentTime &&
        same(samples['pause-before'].value.captions, samples['pause-after'].value.captions),
      'onAndPausedOriginalCaption',
    );
    expect(
      emptyCaption(samples.disabled.value) &&
        same(samples.disabled.counts, samples['pause-after'].counts),
      'disabledNoNewRequest',
    );
    expect(
      samples.held.counts.typed > samples.disabled.counts.typed &&
        samples.held.counts.provider > samples.disabled.counts.provider &&
        samples.held.counts.begins > samples.disabled.counts.begins &&
        same(samples.held.counts, samples.cancelled.counts) &&
        same(samples.cancelled.counts, samples['late-release'].counts) &&
        emptyCaption(samples.cancelled.value) &&
        emptyCaption(samples['late-release'].value),
      'heldCancellationNoLateDom',
    );
    expect(
      Number.isSafeInteger(p.held?.index) &&
        p.held.index >= 0 &&
        p.cancelObserved?.index === p.held.index &&
        p.cancelObserved.aborted?.includes(p.held.index) &&
        accounting?.aborted?.includes(p.held.index) &&
        accounting.released?.includes(p.held.index),
      'physicalAbortAndLateRelease',
    );
    const h = p.beforeAutoOff,
      start = p.heldIntervalStart,
      end = p.cancelObserved,
      release = p.releaseObserved;
    const heldIndex = p.held.index,
      beforeLive = h?.accounting;
    const currentAuthority = report.subtitleBegins
      .slice(start?.counts?.begins, samples.held.counts.begins)
      .filter((begin) => begin.returned === true && begin.grant)
      .at(-1)?.authority;
    const matching = report.typedCalls
      .map((call, index) => ({ call, index }))
      .filter(
        (x) =>
          x.index >= start?.counts?.typed &&
          x.call.authority === currentAuthority &&
          bodyKey(x.call) === bodyKey(beforeLive?.batches?.[heldIndex]),
      );
    const enableClick = report.clicks[p.saves[3].clickIndex],
      disableClick = report.clicks[p.saves[4].clickIndex];
    expect(
      same(start?.counts, samples.disabled.counts) &&
        start.accounting.providerCalls === start.counts.provider &&
        heldIndex >= start.counts.provider &&
        heldIndex < samples.held.counts.provider &&
        h.index === heldIndex &&
        h.clickIndex === p.saves[4].clickIndex &&
        beforeLive.providerCalls === samples.held.counts.provider &&
        beforeLive.providerConcurrent > 0 &&
        beforeLive.providerConcurrent <= 2 &&
        !beforeLive.aborted.includes(heldIndex) &&
        !beforeLive.released.includes(heldIndex) &&
        matching.length === 1 &&
        matching[0].index === h.callIndex &&
        same(matching[0].call, h.call) &&
        validAuthority(h.call.authority) &&
        h.authority === currentAuthority &&
        h.call.authority === currentAuthority &&
        bodyKey(beforeLive.batches[heldIndex]) === bodyKey(accounting.batches[heldIndex]) &&
        same(beforeLive.batches, end.accounting.batches) &&
        same(beforeLive.batches, release.accounting.batches) &&
        end.accounting.aborted.includes(heldIndex) &&
        !end.accounting.released.includes(heldIndex) &&
        release.accounting.aborted.includes(heldIndex) &&
        release.accounting.released.includes(heldIndex) &&
        h.observedAtMs >= enableClick.actual.receivedAtMs &&
        disableClick.actual.receivedAtMs >= h.observedAtMs &&
        disableClick.actual.receivedAtMs - enableClick.actual.receivedAtMs < 20000 &&
        end.observedAtMs >= disableClick.actual.receivedAtMs &&
        release.observedAtMs >= end.observedAtMs,
      'heldAutoOffCausality',
    );
    expect(
      p.sourceSnapshots?.length === 1 &&
        p.sourceSnapshots[0].phase === 'on' &&
        p.sourceSnapshots.every(
          ({ snapshot }) =>
            snapshot?.visibleText === sourceText &&
            snapshot.title === 'Subtitle qualification' &&
            snapshot.url === samples.initial.value.url &&
            same(snapshot.headings, [{ level: 1, text: C.baselineTitle }]) &&
            same(
              snapshot.buttons,
              buttonTexts.map((text, index) => ({ id: 'el-' + index, text })),
            ) &&
            same(snapshot.links, []) &&
            Number.isFinite(snapshot.meta?.capturedAt) &&
            snapshot.meta.capturedAt > 0 &&
            same(
              { ...snapshot.meta, capturedAt: 0 },
              {
                capturedAt: 0,
                documentId: 2,
                readyState: 'complete',
                degraded: 'none',
                mainDocument: 'complete',
                warnings: [],
              },
            ) &&
            snapshot.viewport?.scrollX === 0 &&
            snapshot.viewport.scrollY === 0 &&
            snapshot.viewport.width > 0 &&
            snapshot.viewport.height > 0,
        ),
      'completeSourceExclusion',
    );
    expect(
      Array.isArray(p.surfaces) &&
        p.surfaces.length >= 6 &&
        new Set(p.surfaces.map((x) => x.pageId)).size === p.surfaces.length &&
        p.surfaces.every((x) => Number.isSafeInteger(x.pageId) && x.destroyed === true),
      'surfaceRetirement',
    );
    expect(
      same(
        p.nativeLedger?.controls?.map((x) => x.id),
        controlSequence,
      ) &&
        p.nativeLedger.controls.every(
          (x) =>
            x.trusted === true &&
            Number.isInteger(x.eventSequence) &&
            x.eventSequence >= 0 &&
            Number.isInteger(x.finishedSequence) &&
            x.finishedSequence >= x.eventSequence &&
            Number.isFinite(x.before?.currentTime) &&
            Number.isFinite(x.after?.currentTime) &&
            x.before.paused === true &&
            x.after.paused === true &&
            x.after.error === null &&
            x.after.lastError === null &&
            (x.id === 'subtitle-tick'
              ? x.after.currentTime > x.before.currentTime &&
                x.after.currentTime - x.before.currentTime < 0.5 &&
                p.nativeLedger.events.some(
                  (e) =>
                    e.type === 'play' &&
                    e.sequence > x.eventSequence &&
                    e.sequence <= x.finishedSequence,
                )
              : Math.abs(x.after.currentTime - 0.75) < 1 / 15),
        ) &&
        p.nativeLedger.events.length > 0 &&
        p.nativeLedger.events.length <= 256 &&
        p.nativeLedger.events.every(
          (e, i) =>
            e.sequence === i + 1 &&
            e.trusted === true &&
            Number.isFinite(e.at) &&
            (i === 0 || e.at >= p.nativeLedger.events[i - 1].at) &&
            Number.isFinite(e.currentTime) &&
            typeof e.paused === 'boolean' &&
            e.playbackRate === 1 &&
            e.error === null &&
            e.lastError === null,
        ) &&
        ['loadedmetadata', 'seeking', 'seeked', 'play', 'pause', 'timeupdate'].every((type) =>
          p.nativeLedger.events?.some((e) => e.type === type && e.trusted === true),
        ),
      'trustedMediaLedger',
    );
    const mediaClicks = report.clicks.filter((x) => Object.values(C.controls).includes(x.selector));
    expect(
      same(
        mediaClicks.map((x) => x.selector.slice(1)),
        controlSequence,
      ) &&
        mediaClicks.every(
          (x) =>
            x.actual?.trusted === true &&
            x.actual.expected === true &&
            same(
              x.sends?.map((s) => s.type),
              ['mouseMove', 'mouseDown', 'mouseUp'],
            ) &&
            x.sends.every(
              (s) =>
                s.transport === 'electron' &&
                s.before?.ready === true &&
                s.after?.ready === true &&
                Number.isFinite(s.atMs) &&
                s.returnedAtMs >= s.atMs &&
                s.deliveredAtMs >= s.atMs,
            ),
        ),
      'nativeMediaDelivery',
    );
    const begins = report.subtitleBegins,
      calls = report.typedCalls;
    const granted = Array.isArray(begins)
      ? begins.filter(
          (b) => b?.returned === true && b.grant !== null && typeof b.grant === 'object',
        )
      : [];
    const previousGenerations = new Map();
    expect(
      Array.isArray(begins) &&
        begins.length >= 2 &&
        begins.length <= 1024 &&
        granted.length >= 2 &&
        new Set(begins.map((x) => authorityKey(x.authority, x.payload?.operationId))).size ===
          begins.length &&
        begins.every((b) => {
          if (!(
            validAuthority(b.authority) &&
            b.returned === true &&
            validId(b.payload?.operationId) &&
            exactCues(b.payload?.cues) &&
            b.payload.sourceLanguage === 'en' &&
            b.payload.targetLanguage === C.target
          ))
            return false;
          if (b.grant === null) return true;
          const previous = previousGenerations.get(b.authority) ?? 0;
          const valid =
            b.grant?.operationId === b.payload.operationId &&
            b.grant.service === 'aibrowse-model' &&
            b.grant.targetLanguage === C.target &&
            Number.isSafeInteger(b.grant.generation) &&
            b.grant.generation > previous;
          if (valid) previousGenerations.set(b.authority, b.grant.generation);
          return valid;
        }),
      'typedSourceDirectories',
    );
    expect(
      Array.isArray(calls) &&
        calls.length > 1 &&
        calls.length <= 20 &&
        new Set(calls.map((x) => authorityKey(x.authority, x.requestId))).size === calls.length &&
        calls.every((call) => {
          const begin = granted.find(
            (b) =>
              b.authority === call.authority &&
              b.grant.operationId === call.subtitleOperation?.operationId &&
              b.grant.generation === call.subtitleOperation.generation,
          );
          return (
            validAuthority(call.authority) &&
            validId(call.requestId) &&
            !!begin &&
            !call.inputOperation &&
            !call.hoverOperation &&
            !call.selectionOperation &&
            call.sourceLanguage === 'en' &&
            call.targetLanguage === C.target &&
            Number.isFinite(call.mediaTime) &&
            call.mediaTime >= 0 &&
            call.mediaTime < 24 &&
            call.paragraphs?.length > 0 &&
            call.paragraphs.length <= 32 &&
            call.paragraphs.every((p) =>
              begin.payload.cues.some((c) => c.id === p.id && c.text === p.text),
            )
          );
        }),
      'typedRequests',
    );
    expect(
      Array.isArray(report.subtitleCancels) &&
        report.subtitleCancels.every(
          (cancel) =>
            validAuthority(cancel.authority) &&
            cancel.returned === true &&
            typeof cancel.result === 'boolean' &&
            validId(cancel.payload?.operationId) &&
            (cancel.payload.generation === undefined ||
              (Number.isSafeInteger(cancel.payload.generation) &&
                cancel.payload.generation > 0 &&
                granted.some(
                  (begin) =>
                    begin.authority === cancel.authority &&
                    begin.grant.operationId === cancel.payload.operationId &&
                    begin.grant.generation === cancel.payload.generation,
                ))),
        ),
      'subtitleCancelReceipts',
    );
    const body = (x) => JSON.stringify([x.sourceLanguage, x.targetLanguage, x.paragraphs]);
    expect(
      accounting?.requests > 0 &&
        accounting.requests <= 100 &&
        accounting.rejected === 0 &&
        accounting.realProviderCalls === 0 &&
        accounting.providerCalls === calls.length &&
        accounting.providerConcurrent === 0 &&
        accounting.maxProviderConcurrent > 0 &&
        accounting.maxProviderConcurrent <= 2 &&
        Array.isArray(accounting.batches) &&
        same(accounting.batches.map(body).sort(), calls.map(body).sort()) &&
        Array.isArray(accounting.aborted) &&
        Array.isArray(accounting.released) &&
        accounting.released.length === calls.length &&
        new Set(accounting.released).size === calls.length &&
        accounting.released.every((i) => Number.isSafeInteger(i) && i >= 0 && i < calls.length) &&
        samples['late-release'].counts.typed === calls.length &&
        samples['late-release'].counts.provider === accounting.providerCalls,
      'accountingAndBudget',
    );
    expect(
      report.network?.denied === 0 &&
        report.network.local > 0 &&
        report.networkAdmission?.version === 1 &&
        report.networkAdmission.sessions > 0 &&
        report.networkAdmission.productionRegistrations >= 0 &&
        report.networkAdmission.unsupportedRegistrations === 0 &&
        report.networkAdmission.productionDenials === 0 &&
        report.networkAdmission.callbackFailures === 0,
      'networkAdmission',
    );
    expect(
      ['uiErrors', 'pageErrors', 'pausedErrors'].every(
        (k) => Array.isArray(report[k]) && report[k].length === 0,
      ) &&
        report.uiErrorsOverflow === false &&
        report.pageErrorsOverflow === false,
      'zeroErrors',
    );
  } catch {
    issues.push('malformedEvidence');
  }
  return issues;
}
export const evaluateSubtitlePreferences = (...args) =>
  subtitlePreferencesIssues(...args).length === 0;

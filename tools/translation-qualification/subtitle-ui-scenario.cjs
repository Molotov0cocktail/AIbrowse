/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const C = require('./subtitle-ui-contract.cjs');
const { readAtomicSettings } = require('./input-ui-diagnostic.cjs');
const normalize = (text) => text.replace(/\s+/gu, ' ').trim();
const activeAt = (time) => C.cues.filter((cue) => time >= cue.start && time <= cue.end);
const captionsMatch = (state) => {
  const active = activeAt(state.media?.currentTime);
  const caption = state.captions?.[0];
  return (
    active.length > 0 &&
    state.captions.length === 1 &&
    caption.connected === true &&
    caption.visible === true &&
    caption.sourceVisible === true &&
    caption.targetVisible === true &&
    normalize(caption.source) === normalize(active.map((cue) => cue.text).join(' ')) &&
    normalize(caption.target) ===
      normalize(active.map((cue) => C.targetPrefix + cue.text).join(' '))
  );
};

// Original autoEnableSubtitle is a preference, separate from the synthetic capability setup.
module.exports = async function runSubtitle({
  page,
  win,
  tab,
  popupView,
  report,
  check,
  until,
  delay,
  invoke,
  click,
  capture,
  persist,
  live,
  root,
  input,
}) {
  if (input.subtitleExplicitCapabilitySetup !== true)
    throw Error('首字幕可行性必须显式声明合成主进程能力设置');
  const started = performance.now();
  const subtitle = {
    qualificationScope: C.qualificationScope,
    capabilitySetup: 'synthetic-main-setup',
    explicitCapabilitySetup: input.subtitleExplicitCapabilitySetup,
    autoPreferenceUi: 'NOT RUN',
    autoPreferenceStopUi: 'NOT RUN',
    unsupported: {
      showingTracks: 'NOT RUN',
      richTextAndAllStyles: 'NOT RUN',
      heldLateResponse: 'NOT RUN',
      fullscreen: 'NOT RUN',
      mediaOrTrackSwitch: 'NOT RUN',
      realSitesAndWatchingPerformance: 'NOT RUN',
      physicalOsOperation: 'NOT RUN',
    },
    samples: [],
    sourceSnapshots: [],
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
  };
  report.subtitle = subtitle;
  const manifestBytes = fs.readFileSync(path.join(input.subtitleMediaRoot, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  subtitle.mediaFixture = {
    manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
    assets: manifest.assets,
    contentReproducible: true,
    crossEnvironmentByteReproducible: 'NOT CLAIMED',
  };
  const guardBudget = () => {
    if (performance.now() - started > 120000) throw Error('首字幕原生可行性超出120秒预算');
    const accounting = live();
    if (accounting.providerCalls > 20 || accounting.requests > 100)
      throw Error('首字幕可行性请求超预算');
  };
  const read = async () => {
    guardBudget();
    return page.executeJavaScript('(' + C.readPageState.toString() + ')()');
  };
  const remember = (phase, value) => {
    subtitle.samples.push({ phase, value });
    persist();
    return value;
  };
  const counts = () => ({
    typed: report.typedCalls.length,
    provider: live().providerCalls,
    begins: report.subtitleBegins?.length ?? 0,
  });
  const mediaReady = (state) =>
    state?.bounded === true &&
    state.videoVisible === true &&
    state.videoCount === 1 &&
    state.media?.readyState >= 2 &&
    state.media.duration !== null &&
    Math.abs(state.media.duration - 24) <= 1 / 15 &&
    state.media.videoWidth === 320 &&
    state.media.videoHeight === 180 &&
    state.media.error === null &&
    state.media.lastError === null &&
    state.media.eventOverflow === false &&
    state.media.tracks?.length === 3 &&
    state.media.tracks[0].mode === 'hidden' &&
    state.media.tracks.slice(1).every((track) => track.mode === 'disabled');
  const nativeCuesMatch = (state) =>
    JSON.stringify(state.media.tracks[0].cues) === JSON.stringify(C.cues);
  const settlePaused = async (phase) => {
    const state = await until(
      phase + '实际原生暂停完成',
      async () => {
        const value = await read();
        return mediaReady(value) &&
          value.media.paused === true &&
          value.media.busy === false &&
          value.media.seeking === false
          ? value
          : null;
      },
      5000,
    );
    remember(phase, state);
    return state;
  };
  const press = async (key) => {
    guardBudget();
    const selector = C.controls[key];
    if (typeof selector !== 'string') throw Error('字幕媒体控件选择器不在固定合同内');
    const label = await page.executeJavaScript(
      '(()=>{const nodes=document.querySelectorAll(' +
        JSON.stringify(selector) +
        ');if(nodes.length!==1)return null;const button=nodes[0];return button.tagName==="BUTTON"&&button.isConnected&&!button.disabled&&typeof button.textContent==="string"?button.textContent.trim():null})()',
    );
    if (typeof label !== 'string' || !label.length || label.length > 100)
      throw Error('字幕媒体控件必须是唯一已连接且有确切文字的原按钮');
    await click(page, label, selector);
  };
  const tick = async () => {
    await press('tick');
    await settlePaused('tick-' + subtitle.samples.length);
  };
  const translated = async (phase, requiredIds, rate = 1) => {
    const state = await until(
      phase + '原Ndt实际原文与译文',
      async () => {
        const value = await read();
        const ids = activeAt(value.media?.currentTime).map((cue) => cue.id);
        return mediaReady(value) &&
          value.media.paused === true &&
          value.media.busy === false &&
          value.media.seeking === false &&
          value.media.playbackRate === rate &&
          JSON.stringify(ids) === JSON.stringify(requiredIds) &&
          captionsMatch(value)
          ? value
          : null;
      },
      10000,
    );
    remember(phase, state);
    check(phase, true);
    await capture(page, 'original-subtitle-' + phase);
    const snapshot = await invoke('page', 'snapshot', tab.id);
    subtitle.sourceSnapshots.push({ phase, snapshot });
    const serialized = JSON.stringify(snapshot);
    check(
      phase + 'SourceProjection',
      snapshot?.visibleText?.includes(C.baselineTitle) === true &&
        snapshot.visibleText.includes(C.baselineText) &&
        !serialized.includes('合成译文') &&
        !C.cues.some((cue) => serialized.includes(cue.text.trim())),
    );
    persist();
    return state;
  };
  const seek = async (key, time) => {
    await press(key);
    await until(
      '原生seek到' + time + '且新原字幕组件装载',
      async () => {
        const value = await read();
        return mediaReady(value) &&
          value.media.paused &&
          !value.media.seeking &&
          Math.abs(value.media.currentTime - time) <= 1 / 15 &&
          value.captions.length === 1 &&
          value.captions[0].connected === true
          ? value
          : null;
      },
      8000,
    );
    // Original Ndt always renders the container; only its inner cue text is conditional.
    // Original native eCe subscribes to timeupdate after mounting. Real playback supplies it.
    await tick();
  };
  const settings = readAtomicSettings(path.join(root, 'profile', 'translation'));
  subtitle.settingsRead = {
    origin: settings.origin,
    generation: settings.generation,
    revision: settings.settings.revision,
    manifestSha256: settings.manifestSha256,
    blockSha256: settings.blockSha256,
    capabilityEnabled: settings.settings.values.generalRule?.enableSubtitle === true,
    subtitleService: settings.settings.values.subtitleTranslateService ?? 'inherit',
  };
  check(
    'subtitleCapabilityExplicitSetup',
    subtitle.settingsRead.capabilityEnabled && input.subtitleExplicitCapabilitySetup === true,
  );
  // Closing the harness-opened panel is setup cleanup, not preference UI qualification.
  if (popupView.isDestroyed()) throw Error('首字幕准备面板意外提前销毁');
  const { BrowserWindow } = require('electron');
  const popupWindow = BrowserWindow.fromWebContents(popupView);
  const popupChild = win.contentView.children.find((child) => child.webContents === popupView);
  if (popupWindow && popupWindow !== win) {
    subtitle.popupCleanup = {
      existed: true,
      destroyed: false,
      container: 'window',
      windowId: popupWindow.id,
      visibleBefore: popupWindow.isVisible(),
      windowDestroyed: false,
      mechanism: 'harness-owned-window-destroy',
    };
    // This synthetic setup window has no user document. Destroy its actual native surface.
    popupWindow.destroy();
    await until(
      '字幕准备独立窗口与WC实际销毁',
      () => popupWindow.isDestroyed() && popupView.isDestroyed(),
      3000,
    );
    subtitle.popupCleanup.windowDestroyed = popupWindow.isDestroyed();
  } else {
    if (!popupChild) throw Error('首字幕准备面板原生容器身份不明');
    subtitle.popupCleanup = {
      existed: true,
      destroyed: false,
      container: 'view',
      viewAttached: true,
      viewVisible: popupChild.getVisible(),
      mechanism: 'contents-close-and-product-view-retirement',
    };
    popupView.close({ waitForBeforeUnload: false });
    await until(
      '字幕准备view的WC销毁且表面撤销',
      () =>
        popupView.isDestroyed() &&
        (!win.contentView.children.includes(popupChild) || !popupChild.getVisible()),
      3000,
    );
    subtitle.popupCleanup.viewAttached = win.contentView.children.includes(popupChild);
    subtitle.popupCleanup.viewVisible = subtitle.popupCleanup.viewAttached
      ? popupChild.getVisible()
      : false;
  }
  subtitle.popupCleanup.destroyed = popupView.isDestroyed();
  win.focus();
  page.focus();
  await until(
    '字幕实际用户页焦点',
    async () =>
      win.isFocused() && page.isFocused() && (await page.executeJavaScript('document.hasFocus()')),
    3000,
  );
  const initial = await until(
    '真实录播和首hidden原生轨道已加载',
    async () => {
      const value = await read();
      return mediaReady(value) && Array.isArray(value.media.tracks[0].cues) ? value : null;
    },
    10000,
  );
  subtitle.initial = initial;
  subtitle.initialCounts = counts();
  check(
    'subtitleDefaultPausedNoRequests',
    initial.media.paused &&
      initial.media.currentTime === 0 &&
      subtitle.initialCounts.typed === 0 &&
      subtitle.initialCounts.provider === 0 &&
      subtitle.initialCounts.begins === 0,
  );
  check('subtitleNativeDirectory', nativeCuesMatch(initial));
  persist();
  await seek('first', 0.75);
  const first = await translated('subtitleOriginalFirst', ['a1']);
  const pauseBefore = await settlePaused('pause-before');
  await delay(350);
  const pauseAfter = remember('pause-after', await read());
  subtitle.pause = { before: pauseBefore, after: pauseAfter };
  check(
    'subtitlePauseStable',
    pauseBefore.media.paused &&
      pauseAfter.media.paused &&
      pauseBefore.media.currentTime === pauseAfter.media.currentTime &&
      captionsMatch(pauseAfter) &&
      normalize(pauseBefore.captions[0].source) === normalize(pauseAfter.captions[0].source) &&
      normalize(pauseBefore.captions[0].target) === normalize(pauseAfter.captions[0].target),
  );
  const futurePrefetch = () =>
    report.typedCalls.some(
      (call) =>
        call.subtitleOperation &&
        Number.isFinite(call.mediaTime) &&
        call.paragraphs?.some((paragraph) => {
          const cue = C.cues.find((item) => item.text === paragraph.text);
          return cue && call.mediaTime < cue.start;
        }),
    );
  await until('实际媒体时钟之前的未来cue请求', futurePrefetch, 5000);
  check('subtitleFuturePrefetch', futurePrefetch());
  await seek('final', 18.5);
  await translated('subtitleOriginalFinal', ['a7']);
  await seek('overlap', 4.5);
  await translated('subtitleOriginalOverlap', ['a3', 'a4']);
  await press('half');
  await tick();
  await translated('subtitleOriginalHalfRate', ['a3', 'a4'], 0.5);
  await press('double');
  await tick();
  await translated('subtitleOriginalDoubleRate', ['a3', 'a4'], 2);
  const ledger = await page.executeJavaScript(
    '({events:window.__subtitleQualification.events(),controls:window.__subtitleQualification.controls()})',
  );
  subtitle.nativeEvents = ledger.events;
  subtitle.controls = ledger.controls;
  subtitle.firstClock = first.media.currentTime;
  const before = counts();
  const oldOperationIds = (report.subtitleBegins ?? [])
    .map((entry) => entry.grant?.operationId)
    .filter(Boolean);
  await invoke('nav', 'navigate', tab.id, input.base + '/next');
  await until(
    '普通导航字幕文档撤销',
    async () => page.getURL() === input.base + '/next' && !page.isLoading(),
    8000,
  );
  await delay(650);
  const after = counts();
  const destination = await read();
  subtitle.cleanup = {
    mechanism: 'ordinary-navigation',
    before,
    after,
    oldOperationIds,
    destination,
  };
  check(
    'subtitleNavigationCleanup',
    destination.url === input.base + '/next' &&
      destination.videoCount === 0 &&
      destination.captions.length === 0 &&
      before.typed === after.typed &&
      before.provider === after.provider,
  );
  check(
    'subtitleTrustedMediaControls',
    subtitle.controls.length >= 10 &&
      subtitle.controls.every((control) => control.trusted === true && control.after),
  );
  check(
    'subtitleNativeMediaEvents',
    ['seeking', 'seeked', 'play', 'pause', 'timeupdate', 'ratechange'].every((type) =>
      subtitle.nativeEvents.some((event) => event.type === type && event.trusted === true),
    ),
  );
  check(
    'subtitleSourceProjection',
    subtitle.sourceSnapshots.length === 5 &&
      subtitle.sourceSnapshots.every(
        ({ snapshot }) =>
          snapshot?.visibleText?.includes(C.baselineTitle) &&
          snapshot.visibleText.includes(C.baselineText) &&
          !JSON.stringify(snapshot).includes('合成译文') &&
          !C.cues.some((cue) => JSON.stringify(snapshot).includes(cue.text.trim())),
      ),
  );
  check('noNativeExtension', page.session.extensions.getAllExtensions().length === 0);
  subtitle.elapsedMs = performance.now() - started;
  guardBudget();
  persist();
};

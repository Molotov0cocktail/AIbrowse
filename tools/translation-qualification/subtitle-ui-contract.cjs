/* global module, document, window, getComputedStyle, setTimeout, performance */
// Synthetic media inputs only. This code never creates or edits translated captions.
const cues = Object.freeze(
  [
    { id: 'a1', start: 0.5, end: 1.2, text: 'Ada counted ' },
    { id: 'a2', start: 1.2, end: 2, text: '17 bright stars.' },
    { id: 'a3', start: 3, end: 6, text: 'A: The blue light is steady.' },
    { id: 'a4', start: 4, end: 5.5, text: 'B: I can see it too.' },
    { id: 'a5', start: 8, end: 10, text: '[wind] The screen remains clear.' },
    { id: 'a6', start: 12, end: 14, text: 'Do not remove {0}.' },
    { id: 'a7', start: 18, end: 21, text: 'The final signal arrives.' },
  ].map(Object.freeze),
);
// Exact unresolved original-UI background messages retained only in this subtitle scope.
// They are not fixed, and an identical message emitted by the user page remains an error.
const retainedOriginalUiErrorMessages = Object.freeze([
  'Immersive Translate ERROR: getAdvanceConditionInfo error Error: 原版控件暂不支持此操作：unsupported',
  'Immersive Translate ERROR: sync dynamic-i18n error Error: 原版控件暂不支持此操作：unsupported',
  'Uncaught (in promise) Error: 原版控件暂不支持此操作：unsupported',
  'Uncaught (in promise) Error: 原版控件暂不支持此操作：device-settings',
]);

function installFixture() {
  const video = document.getElementById('subtitle-video');
  const rows = [],
    controls = [];
  let sequence = 0,
    overflow = false,
    busy = false,
    lastError = null;
  const media = () => ({
    currentTime: video.currentTime,
    duration: Number.isFinite(video.duration) ? video.duration : null,
    paused: video.paused,
    playbackRate: video.playbackRate,
    seeking: video.seeking,
    readyState: video.readyState,
    currentSrc: video.currentSrc,
    videoWidth: video.videoWidth,
    videoHeight: video.videoHeight,
    busy,
    lastError,
    error: video.error ? { code: video.error.code, message: video.error.message } : null,
  });
  for (const type of [
    'loadedmetadata',
    'loadeddata',
    'timeupdate',
    'play',
    'playing',
    'pause',
    'seeking',
    'seeked',
    'ratechange',
    'ended',
    'emptied',
    'error',
  ])
    video.addEventListener(type, (event) => {
      if (rows.length >= 256) {
        overflow = true;
        return;
      }
      rows.push({
        sequence: ++sequence,
        type,
        trusted: event.isTrusted,
        at: performance.now(),
        ...media(),
      });
    });
  const track = video.textTracks[0];
  // This is fixture initialization, before translation activation. Product code must not change it.
  track.mode = 'hidden';
  const actions = {
    'subtitle-seek-first': () => {
      video.currentTime = 0.75;
    },
    'subtitle-seek-final': () => {
      video.currentTime = 18.5;
    },
    'subtitle-seek-overlap': () => {
      video.currentTime = 4.5;
    },
    'subtitle-rate-half': () => {
      video.playbackRate = 0.5;
    },
    'subtitle-rate-double': () => {
      video.playbackRate = 2;
    },
    'subtitle-pause': () => {
      video.pause();
    },
    'subtitle-tick': async () => {
      busy = true;
      try {
        await video.play();
        await new Promise((resolve) => setTimeout(resolve, 110));
        video.pause();
      } catch (error) {
        lastError = String(error);
      } finally {
        busy = false;
      }
    },
  };
  for (const [id, action] of Object.entries(actions))
    document.getElementById(id).addEventListener('click', async (event) => {
      if (!event.isTrusted || busy || controls.length >= 32) return;
      const row = { id, trusted: event.isTrusted, before: media(), eventSequence: sequence };
      controls.push(row);
      try {
        await action();
      } catch (error) {
        lastError = String(error);
      }
      row.after = media();
      row.finishedSequence = sequence;
    });
  Object.defineProperty(window, '__subtitleQualification', {
    configurable: false,
    value: Object.freeze({
      state: () => ({
        ...media(),
        eventSequence: sequence,
        eventOverflow: overflow,
        tracks: Array.from(video.textTracks, (item) => ({
          kind: item.kind,
          label: item.label,
          language: item.language,
          mode: item.mode,
          cues:
            item.cues === null
              ? null
              : Array.from(item.cues, (cue) => ({
                  id: cue.id,
                  start: cue.startTime,
                  end: cue.endTime,
                  text: cue.text,
                })),
        })),
      }),
      events: () => rows.map((row) => ({ ...row })),
      controls: () => controls.map((row) => ({ ...row })),
    }),
  });
}

// Serialized into the controlled page. All observations are read-only.
function readPageState() {
  const fixture = window.__subtitleQualification;
  const visible = (element) => {
    if (!element?.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    let cursor = element;
    for (let depth = 0; cursor && depth < 24; depth++) {
      const style = getComputedStyle(cursor);
      if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0)
        return false;
      cursor = cursor.parentElement ?? cursor.getRootNode()?.host;
    }
    return true;
  };
  const roots = [document],
    hosts = [];
  let visited = 0,
    bounded = true;
  for (let index = 0; index < roots.length; index++) {
    for (const element of roots[index].querySelectorAll('*')) {
      if (++visited > 8192 || roots.length > 32) {
        bounded = false;
        break;
      }
      if (!element.shadowRoot) continue;
      roots.push(element.shadowRoot);
      const container = element.shadowRoot.querySelector('.imt-caption-container');
      if (!container) continue;
      const source = container.querySelector('.source-cue'),
        target = container.querySelector('.target-cue');
      const rect = container.getBoundingClientRect();
      hosts.push({
        id: element.id,
        connected: element.isConnected,
        visible: visible(container),
        source: source?.innerText ?? '',
        target: target?.innerText ?? '',
        sourceVisible: visible(source),
        targetVisible: visible(target),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      });
    }
    if (!bounded) break;
  }
  const video = document.getElementById('subtitle-video');
  return {
    url: window.location.href,
    media: fixture?.state() ?? null,
    videoVisible: visible(video),
    videoCount: document.querySelectorAll('video').length,
    captions: hosts,
    bounded,
    baselineTitle: document.getElementById('subtitle-baseline-title')?.textContent ?? null,
    baselineText: document.getElementById('subtitle-baseline')?.textContent ?? null,
  };
}

const controls = Object.freeze({
  first: '#subtitle-seek-first',
  final: '#subtitle-seek-final',
  overlap: '#subtitle-seek-overlap',
  half: '#subtitle-rate-half',
  double: '#subtitle-rate-double',
  tick: '#subtitle-tick',
  pause: '#subtitle-pause',
});
const baselineTitle = 'Subtitle qualification page';
const baselineText = 'Baseline page text stays readable.';
const fixture =
  '<!doctype html><meta charset="utf-8"><title>Subtitle qualification</title><link rel="icon" href="data:,">' +
  '<style>body{font:16px/1.4 sans-serif;margin:20px;background:#fafafa;color:#111}' +
  '#subtitle-player{position:relative;width:320px;height:180px;background:#111}' +
  'video{display:block;width:320px;height:180px}button{font:14px sans-serif;margin:8px 4px 0 0;padding:8px}' +
  '</style><h1 id="subtitle-baseline-title">' +
  baselineTitle +
  '</h1>' +
  '<p id="subtitle-baseline">' +
  baselineText +
  '</p>' +
  '<div id="subtitle-player"><video id="subtitle-video" width="320" height="180" controls muted preload="auto" src="/subtitle-media/media-a.webm">' +
  '<track kind="subtitles" srclang="en" label="Synthetic A" src="/subtitle-media/track-a.vtt">' +
  '<track kind="subtitles" srclang="en" label="Synthetic A alternate" src="/subtitle-media/track-a-alt.vtt">' +
  '<track kind="subtitles" srclang="en" label="Synthetic B" src="/subtitle-media/track-b.vtt">' +
  '</video></div><div aria-label="Synthetic media controls">' +
  '<button id="subtitle-seek-first">Seek first cue</button>' +
  '<button id="subtitle-seek-final">Seek final cue</button>' +
  '<button id="subtitle-seek-overlap">Seek overlap</button><br>' +
  '<button id="subtitle-rate-half">Rate 0.5</button><button id="subtitle-rate-double">Rate 2</button>' +
  '<button id="subtitle-tick">Play briefly then pause</button><button id="subtitle-pause">Pause</button>' +
  '</div><script>(' +
  installFixture.toString() +
  ')()</script>';

module.exports = Object.freeze({
  fixture,
  nextFixture:
    '<!doctype html><title>Subtitle next document</title><link rel="icon" href="data:,"><p>Subtitle navigation cleanup destination.</p>',
  cues,
  allowedTexts: Object.freeze(cues.map((cue) => cue.text)),
  target: 'zh-CN',
  qualificationScope: 'native-loaded-hidden-plain-original-subtitle-feasibility',
  retainedOriginalUiErrorMessages,
  targetPrefix: '合成译文 zh-CN ',
  videoId: 'subtitle-video',
  baselineTitle,
  baselineText,
  controls,
  readPageState,
});

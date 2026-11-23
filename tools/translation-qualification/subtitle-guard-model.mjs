// Explicit offline DOM model: observers see only their actual targets, never across shadow hosts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import { build } from 'esbuild';
const { Event, EventTarget } = globalThis;
const bundled = await build({
  stdin: {
    contents: `export {createClientSubtitleGuard} from './src/main/translation/client-subtitle-guard'; export {createTranslationSubtitleProtocol} from './src/shared/types/translation-subtitle'; export {createSubtitleMarkupProjector} from './src/main/translation/subtitle-markup'; export {createClientSubtitleSettingsPolicy} from './src/main/translation/client-subtitle-settings';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('module', 'exports', bundled.outputFiles[0].text)(module, module.exports);
const factory = module.exports.createClientSubtitleGuard;
const observations = new Set();
const timers = new Map();
let timerSerial = 0;
class Observer {
  constructor(callback) {
    this.callback = callback;
    this.targets = new Map();
    this.records = [];
    observations.add(this);
  }
  observe(node, options) {
    if (node.reject) throw Error('observe failure');
    this.targets.set(node, options);
  }
  takeRecords() {
    return this.records.splice(0);
  }
  disconnect() {
    this.targets.clear();
  }
}
function mutation(target, addedNodes = [], removedNodes = []) {
  for (const observer of observations) {
    let observed = observer.targets.has(target);
    for (let node = target.nativeParent; node && !observed; node = node.nativeParent)
      observed = observer.targets.get(node)?.subtree === true;
    if (observed) observer.records.push({ target, addedNodes, removedNodes });
  }
}
function attributeMutation(target, name) {
  for (const observer of observations) {
    const options = observer.targets.get(target);
    if (options?.attributes && (!options.attributeFilter || options.attributeFilter.includes(name)))
      observer.records.push({ target, addedNodes: [], removedNodes: [], attributeName: name });
  }
}
class NativeNode extends EventTarget {
  constructor() {
    super();
    this.nativeChildren = [];
    this.nativeParent = null;
    this.live = true;
  }
  get isConnected() {
    return this.live;
  }
  get parentNode() {
    return this.nativeParent;
  }
  get childNodes() {
    return this.nativeChildren;
  }
  append(node) {
    this.nativeChildren.push(node);
    node.nativeParent = this;
    mutation(this, [node]);
  }
  detach(node) {
    this.nativeChildren.splice(this.nativeChildren.indexOf(node), 1);
    node.nativeParent = null;
    mutation(this, [], [node]);
  }
}
class NativeElement extends NativeNode {
  get shadowRoot() {
    return this.open ?? null;
  }
  getBoundingClientRect() {
    return { width: 640, height: 360 };
  }
}
class NativeMedia extends NativeElement {
  get seeking() {
    return this.nativeSeeking ?? false;
  }
  get readyState() {
    return this.nativeReadyState ?? 4;
  }
  get currentSrc() {
    return this.src;
  }
  get textTracks() {
    return this.tracks;
  }
}
class NativeVideo extends NativeMedia {}
class NativeTrackElement extends NativeElement {
  constructor() {
    super();
    this.nativeSource = 'local-vtt';
    this.nativeLanguage = 'en';
    this.nativeKind = 'subtitles';
  }
  get track() {
    return this.nativeTrack;
  }
  get src() {
    return this.nativeSource;
  }
  get srclang() {
    return this.nativeLanguage;
  }
  get kind() {
    return this.nativeKind;
  }
}
class NativeTrack extends EventTarget {
  constructor() {
    super();
    this.nativeMode = 'hidden';
    this.nativeCues = [];
  }
  get mode() {
    return this.nativeMode;
  }
  get cues() {
    return this.nativeCues;
  }
  get kind() {
    return 'subtitles';
  }
  get language() {
    return 'en';
  }
}
class NativeCue {
  constructor(text, start = 0) {
    this.nativeText = text;
    this.start = start;
  }
  get startTime() {
    return this.start;
  }
  get endTime() {
    return this.start + 2;
  }
}
class NativeVTT extends NativeCue {
  get text() {
    return this.nativeText;
  }
}
class NativeDocument extends NativeNode {
  querySelectorAll() {
    return this.videos;
  }
}
const globals = {
  Node: NativeNode,
  Element: NativeElement,
  HTMLMediaElement: NativeMedia,
  HTMLVideoElement: NativeVideo,
  HTMLTrackElement: NativeTrackElement,
  TextTrack: NativeTrack,
  TextTrackCue: NativeCue,
  VTTCue: NativeVTT,
  Document: NativeDocument,
  MutationObserver: Observer,
  EventTarget,
  setInterval(callback) {
    const key = ++timerSerial;
    timers.set(key, callback);
    return key;
  },
  clearInterval(key) {
    timers.delete(key);
  },
  Reflect,
  Object,
  Array,
  WeakMap,
  WeakSet,
  Map,
  Set,
  JSON,
  Error,
  Promise,
};
const serialized = new Function(...Object.keys(globals), 'return (' + factory.toString() + ')')(
  ...Object.values(globals),
);
let cases = 0;
function fixture(extra = {}) {
  const document = new NativeDocument(),
    container = new NativeElement(),
    video = new NativeVideo(),
    track = new NativeTrack();
  container.append(video);
  video.src = 'local-media';
  video.tracks = Object.assign(new EventTarget(), {
    0: track,
    length: 1,
    [Symbol.iterator]: function* () {
      yield track;
    },
  });
  track.nativeCues = [new NativeVTT('Same', 0), new NativeVTT('Same', 3)];
  document.videos = [video];
  const ctx = {
    targetLanguage: 'zh-CN',
    subtitleTranslateService: 'custom1',
    rule: { enableSubtitle: true, subtitleRule: { autoEnableSubtitle: true, disabled: false } },
    config: {},
    state: {},
  };
  const registered = new Set(),
    calls = [],
    cancellations = [];
  let props,
    bound,
    host,
    revoked = 0,
    removed = 0;
  const options = {
    document,
    life: { isActive: () => true },
    protocol: module.exports.createTranslationSubtitleProtocol(),
    formatter: module.exports.createSubtitleMarkupProjector(),
    settingsPolicy: module.exports.createClientSubtitleSettingsPolicy(),
    readContext: () => ctx,
    transport: {
      begin: async (input) => {
        calls.push(input);
        return {
          operationId: input.operationId,
          generation: 1,
          targetLanguage: 'zh-CN',
          service: 'aibrowse-model',
        };
      },
      cancel: async (input) => {
        cancellations.push(input);
        return true;
      },
      fetch: async (input) => {
        calls.push(input);
        return { ok: true };
      },
    },
    mount(input) {
      props = input;
      bound = guard.componentFor(input, (value) => value);
      host = new NativeElement();
      host.open = new NativeNode();
      guard.onRoot(bound, host, host.open);
      bound({ ...input, video, videoContainer: container });
    },
    remove() {
      removed++;
    },
    registerGenerated: (node) => registered.add(node),
    revokeProjection() {
      revoked++;
    },
    ...extra,
  };
  const guard = serialized(options);
  return {
    guard,
    options,
    video,
    track,
    ctx,
    registered,
    calls,
    cancellations,
    document,
    get props() {
      return props;
    },
    get host() {
      return host;
    },
    get bound() {
      return bound;
    },
    get revoked() {
      return revoked;
    },
    get removed() {
      return removed;
    },
  };
}
{
  const f = fixture();
  f.guard.start();
  assert.ok(f.props);
  assert.equal(f.guard.current(f.props), true);
  assert.throws(() => f.guard.request({ ...f.props }, f.props.subtitleItems));
  const req = f.guard.request(f.props, f.props.subtitleItems);
  assert.equal(f.guard.currentRequest(req), true);
  assert.throws(() => f.guard.request(f.props, [{ ...f.props.subtitleItems[0] }]));
  assert.notEqual(req.ids[0], req.ids[1]);
  f.guard.dispose();
  cases += 4;
}
{
  const f = fixture();
  Object.defineProperty(f.video, 'currentSrc', { value: 'forged' });
  Object.defineProperty(f.track.nativeCues[0], 'text', { value: 'forged' });
  f.guard.start();
  assert.equal(f.props.subtitleItems[0].text, 'Same');
  assert.equal(f.guard.current(f.props), true);
  f.guard.dispose();
  cases++;
}
for (const change of ['loadstart', 'emptied', 'seeking']) {
  const f = fixture();
  f.guard.start();
  const req = f.guard.request(f.props, f.props.subtitleItems);
  f.video.dispatchEvent(new Event(change));
  assert.equal(f.guard.currentRequest(req), false);
  assert.equal(f.removed, 1);
  f.guard.dispose();
  assert.equal(f.removed, 1);
  cases++;
}
for (const change of [
  (f) => (f.video.nativeSeeking = true),
  (f) => (f.video.nativeReadyState = 0),
  (f) => {
    const p = f.video.nativeParent;
    p.detach(f.video);
    p.append(f.video);
  },
  (f) => (f.track.nativeCues[0].nativeText = 'changed'),
  (f) => (f.track.nativeCues[0] = new NativeVTT('Same')),
  (f) => (f.video.src = 'new'),
  (f) => (f.ctx.targetLanguage = 'de'),
  (f) => (f.track.nativeMode = 'showing'),
]) {
  const f = fixture();
  f.guard.start();
  const req = f.guard.request(f.props, f.props.subtitleItems);
  change(f);
  assert.equal(f.guard.currentRequest(req), false);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  const inner = new NativeElement();
  f.host.open.append(inner);
  f.guard.flushGenerated();
  assert.ok(f.registered.has(inner));
  f.host.open.detach(inner);
  f.guard.flushGenerated();
  const later = new NativeNode();
  inner.append(later);
  f.guard.flushGenerated();
  assert.ok(f.registered.has(later));
  inner.open = new NativeNode();
  f.guard.flushGenerated();
  assert.equal(f.revoked, 1);
  assert.equal(f.removed, 1);
  f.guard.flushGenerated();
  assert.equal(f.revoked, 1);
  f.guard.dispose();
  cases += 3;
}
{
  const f = fixture();
  f.guard.start();
  const bad = new NativeNode();
  bad.reject = true;
  f.host.open.append(bad);
  f.guard.flushGenerated();
  assert.equal(f.revoked, 1);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  const root = new NativeNode();
  root.nativeChildren = Array.from({ length: 20001 }, () => new NativeNode());
  f.host.open.append(root);
  f.guard.flushGenerated();
  assert.equal(f.revoked, 1);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  const req = f.guard.request(f.props, f.props.subtitleItems);
  let finish,
    callback,
    writes = 0;
  const work = f.guard.callVz(
    req,
    async (_ctx, _texts, _lang, _live, cb) => {
      callback = cb;
      await new Promise((resolve) => (finish = resolve));
      cb();
      return 'late';
    },
    f.ctx,
    ['Same', 'Same'],
    'en',
    false,
    () => writes++,
  );
  f.video.dispatchEvent(new Event('seeking'));
  callback();
  finish();
  await assert.rejects(work);
  assert.equal(writes, 0);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  const req = f.guard.request(f.props, f.props.subtitleItems);
  await f.guard.callVz(
    req,
    async (ctx) => {
      assert.throws(() => f.guard.bindSentences(ctx, [{ id: 0, text: 'Same' }]));
      assert.throws(() =>
        f.guard.bindSentences(ctx, [
          { id: 1, text: 'Same' },
          { id: 0, text: 'Same' },
        ]),
      );
      f.guard.bindSentences(ctx, [
        { id: 0, text: 'Same' },
        { id: 1, text: 'Same' },
      ]);
      await f.guard.prepare(ctx, 'zh-CN');
    },
    f.ctx,
  );
  assert.equal(f.calls.length, 1);
  f.guard.dispose();
  cases++;
}
for (const mutate of [
  (f) => (f.track.nativeMode = 'showing'),
  (f) => f.document.videos.push(new NativeVideo()),
  (f) => (f.ctx.rule.enableSubtitle = false),
]) {
  const f = fixture();
  mutate(f);
  f.guard.start();
  assert.equal(f.props, undefined);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  let finish;
  f.options.transport.begin = (input) =>
    new Promise((resolve) => {
      finish = () =>
        resolve({
          operationId: input.operationId,
          generation: 1,
          service: 'aibrowse-model',
          targetLanguage: 'zh-CN',
        });
    });
  const req = f.guard.request(f.props, f.props.subtitleItems);
  const work = f.guard.callVz(
    req,
    async (ctx) => {
      const preparing = f.guard.prepare(ctx, 'zh-CN');
      f.video.dispatchEvent(new Event('seeking'));
      finish();
      await preparing;
    },
    f.ctx,
  );
  await assert.rejects(work);
  assert.equal(f.cancellations.length, 1);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  let finish, entered;
  const waiting = new Promise((resolve) => (entered = resolve));
  f.options.transport.fetch = () =>
    new Promise((resolve) => {
      finish = () => resolve('late');
      entered();
    });
  const req = f.guard.request(f.props, f.props.subtitleItems);
  const work = f.guard.callVz(
    req,
    async (ctx) => {
      const sentences = [
        { id: 0, text: 'Same' },
        { id: 1, text: 'Same' },
      ];
      f.guard.bindSentences(ctx, sentences);
      await f.guard.prepare(ctx, 'zh-CN');
      const translator = {
        multipleTranslate() {
          return f.guard.fetch(this, {});
        },
      };
      return f.guard.multipleTranslate(ctx, translator, { sentences });
    },
    f.ctx,
  );
  await waiting;
  f.video.dispatchEvent(new Event('emptied'));
  finish();
  await assert.rejects(work);
  f.guard.dispose();
  cases++;
}
const startupFailures = [];
for (const scenario of ['disabled', 'missing', 'unavailable', 'later-unavailable']) {
  const f = fixture();
  try {
    if (scenario === 'disabled') f.ctx.rule.enableSubtitle = false;
    if (scenario === 'missing') delete f.ctx.rule.enableSubtitle;
    if (scenario === 'unavailable')
      f.options.readContext = () => {
        throw Error('context unavailable');
      };
    assert.doesNotThrow(() => f.guard.start());
    if (scenario === 'later-unavailable') {
      f.options.readContext = () => {
        throw Error('context unavailable');
      };
      for (const callback of [...timers.values()]) assert.doesNotThrow(callback);
    }
    assert.equal(timers.size, 0, scenario + ': no retained timer');
    assert.equal(f.revoked, 0, scenario + ': context availability is not provenance failure');
  } catch (error) {
    startupFailures.push({ scenario, message: error.message });
  } finally {
    f.guard.dispose();
  }
  cases++;
}
assert.deepEqual(startupFailures, []);
{
  const f = fixture();
  f.guard.start();
  f.guard.start();
  assert.equal(timers.size, 1);
  assert.equal(f.guard.current(f.props), true);
  f.guard.dispose();
  assert.equal(timers.size, 0);
  cases++;
}
{
  const f = fixture({
    registerGenerated() {
      throw Error('initial registration failure');
    },
  });
  assert.doesNotThrow(() => f.guard.start());
  assert.equal(f.revoked, 1);
  assert.equal(timers.size, 0);
  f.guard.dispose();
  cases++;
}
for (const change of [
  (ctx) => {
    ctx.rule.subtitleRule.autoEnableSubtitle = false;
  },
  (ctx) => {
    ctx.rule.subtitleRule.disabled = true;
  },
]) {
  const f = fixture();
  change(f.ctx);
  f.guard.start();
  assert.equal(f.props, undefined, '原自动关闭/禁用后不得挂载');
  assert.equal(f.calls.length, 0, '原自动关闭/禁用后不得发请求');
  assert.equal(timers.size, 0, '原自动关闭/禁用后不得保留扫描timer');
  f.guard.dispose();
  cases++;
}
for (const change of [
  (ctx) => {
    ctx.rule.subtitleRule.autoEnableSubtitle = false;
  },
  (ctx) => {
    ctx.rule.subtitleRule.disabled = true;
  },
]) {
  const f = fixture();
  f.guard.start();
  const props = f.props,
    request = f.guard.request(props, props.subtitleItems);
  let release,
    callbackCalls = 0;
  f.options.transport.begin = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = f.guard.callVz(
    request,
    async (ctx) => {
      await f.guard.prepare(ctx, 'zh-CN');
    },
    f.ctx,
    [],
    'en',
    false,
    () => callbackCalls++,
  );
  const rejected = assert.rejects(pending);
  change(f.ctx);
  release({ operationId: 'old', generation: 1, targetLanguage: 'zh-CN', service: 'bing' });
  await rejected;
  assert.equal(f.guard.current(props), false);
  assert.equal(callbackCalls, 0);
  assert.equal(f.calls.length, 0);
  f.guard.dispose();
  cases++;
}
for (const attribute of ['src', 'srclang', 'kind']) {
  const f = fixture(),
    element = new NativeTrackElement();
  element.nativeTrack = f.track;
  f.video.append(element);
  f.guard.start();
  const props = f.props;
  assert.ok(props);
  attributeMutation(element, attribute);
  attributeMutation(element, attribute);
  assert.equal(f.guard.current(props), false, attribute + ' observable ABA must retire');
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  const nested = new NativeElement(),
    late = new NativeNode(),
    outside = new NativeElement();
  f.host.open.append(nested);
  nested.append(late);
  nested.detach(late);
  outside.append(late);
  f.guard.flushGenerated();
  assert.ok(f.registered.has(late) || f.revoked === 1);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  const before = JSON.stringify(f.ctx),
    originalRule = f.ctx.rule.subtitleRule;
  f.guard.start();
  assert.deepEqual(f.props.ctx.rule.subtitleRule, { ...originalRule, attachRule: {} });
  assert.notEqual(f.props.ctx.rule.subtitleRule, originalRule);
  assert.equal(f.props.ctx.rule.attachRule, undefined);
  assert.equal(JSON.stringify(f.ctx), before);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  let calls = 0;
  assert.equal(
    f.guard.prepareRoot(
      () => {},
      () => {
        calls++;
        return 'original fallback';
      },
    ),
    'original fallback',
  );
  assert.equal(calls, 1);
  assert.equal(f.removed, 0);
  f.guard.dispose();
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  let calls = 0;
  f.guard.prepareRoot(f.bound, () => {
    calls++;
  });
  assert.equal(calls, 0);
  assert.equal(f.removed, 1);
  const next = new NativeElement();
  next.open = new NativeNode();
  f.guard.onRoot(f.bound, next, next.open);
  f.guard.dispose();
  assert.equal(f.removed, 2);
  cases++;
}
{
  const f = fixture();
  f.guard.start();
  const component = f.bound;
  f.video.dispatchEvent(new Event('emptied'));
  let calls = 0;
  assert.throws(() =>
    f.guard.prepareRoot(component, () => {
      calls++;
    }),
  );
  assert.equal(calls, 0);
  assert.equal(f.removed, 1);
  f.guard.dispose();
  cases++;
}
const report = { ok: true, cases, kind: 'offline-model-not-native', serializedFactory: true };
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));

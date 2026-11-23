// Evaluate only pinned subtitle functions, never the extension bootstrap or user data.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import process from 'node:process';
import { createHash } from 'node:crypto';
import ts from 'typescript';
const { AbortController } = globalThis;

export const CONTENT_SHA256 = '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e';
export const FUNCTION_NAMES = Object.freeze([
  'a4',
  'qg',
  'ma',
  'lr',
  'pdt',
  'mz',
  'FSe',
  's4',
  'YSe',
  'QSe',
  'wdt',
  'Adt',
  'KSe',
  'ZSe',
  'eCe',
  'Ndt',
  'aCe',
  'oCe',
  'sCe',
  'L8',
  'Edt',
  'vz',
  'dCe',
  'Fdt',
  'Udt',
  'jdt',
  'zdt',
  'Wdt',
  'Mz',
  'Hdt',
  'Ez',
  'Vdt',
  'Gdt',
  'cCe',
  'qdt',
  'Pdt',
  'wu',
  'pCe',
  'mCe',
]);
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export function defaultProgramPath() {
  if (!process.env.LOCALAPPDATA) throw new Error('缺少本机固定程序位置');
  return path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions',
    'bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
  );
}
export function readPinnedFunctions(programPath = defaultProgramPath()) {
  const bytes = fs.readFileSync(programPath);
  if (sha256(bytes) !== CONTENT_SHA256) throw new Error('固定字幕程序摘要不符');
  const source = bytes.toString('utf8');
  const ast = ts.createSourceFile(
    'original.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const pieces = Object.create(null),
    identities = Object.create(null);
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name && FUNCTION_NAMES.includes(node.name.text)) {
      const name = node.name.text;
      if (pieces[name]) throw new Error('固定字幕函数不唯一');
      pieces[name] = node.getText(ast);
      identities[name] = { start: node.getStart(ast), end: node.end, sha256: sha256(pieces[name]) };
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (Object.keys(pieces).length !== FUNCTION_NAMES.length) throw new Error('固定字幕函数缺失');
  return Object.freeze({ sha256: CONTENT_SHA256, bytes: bytes.length, pieces, identities });
}
export function evaluatePureFunctions(original, extra = {}) {
  const names = FUNCTION_NAMES.filter((name) => !['eCe', 'Ndt', 'wu', 'vz'].includes(name));
  const context = vm.createContext({
    Sdt: [1, 3, 5],
    Cdt: 12,
    Sd: (mode) => mode ?? 'recommended',
    M1: () => false,
    I: { debug() {}, error() {} },
    ...extra,
  });
  vm.runInContext(names.map((name) => original.pieces[name]).join('\n'), context, {
    timeout: 1000,
  });
  return context;
}
export function uniqueReplace(source, before, after) {
  const position = source.indexOf(before);
  if (position < 0 || source.indexOf(before, position + before.length) >= 0)
    throw new Error('字幕局部接点不唯一');
  return source.slice(0, position) + after + source.slice(position + before.length);
}

/** A tools-only prototype. Product authority must supply these private seam methods. */
export function patchSubtitleSeamPrototype(original) {
  let timeline = original.pieces.eCe;
  timeline = uniqueReplace(
    timeline,
    'C=we(()=>{S(),wA(e.ctx,i.current,e.lang,e.pageUrl)},[S,e])',
    'C=we(()=>{if(!__subtitle.current(e))return;S(),wA(e.ctx,i.current,e.lang,e.pageUrl)},[S,e])',
  );
  const merges = 'ZSe(i.current,';
  if (timeline.split(merges).length !== 3) throw new Error('字幕缓存接点数量改变');
  timeline = timeline.replaceAll(merges, '__subtitle.merge(e,i.current,');
  timeline = uniqueReplace(
    timeline,
    'return globalThis.addEventListener(D8,k),()=>{globalThis.removeEventListener(D8,k)}',
    'return __subtitle.subscribe(e,k)',
  );
  timeline = uniqueReplace(
    timeline,
    '()=>{B=!1,v.current===Me',
    '()=>{B=!1,r?.removeEventListener("timeupdate",pe),v.current===Me',
  );
  timeline = uniqueReplace(
    timeline,
    'async function E(k){let R=',
    'async function E(k){if(!__subtitle.current(e))return;let R=',
  );
  if (timeline.split('vz(').length !== 4 || timeline.split('L8(R,').length !== 4)
    throw new Error('字幕异步回调接点数量改变');
  timeline = timeline.replaceAll('vz(', '__subtitle.translate(e,');
  timeline = timeline.replaceAll('L8(R,', '__subtitle.current(e)&&L8(R,');
  let render = original.pieces.Ndt;
  render = uniqueReplace(
    render,
    'dangerouslySetInnerHTML:{__html:S}',
    'children:__subtitle.safeText(S)',
  );
  render = uniqueReplace(
    render,
    'dangerouslySetInnerHTML:{__html:C||""}',
    'children:__subtitle.safeText(C||"")',
  );
  return Object.freeze({ eCe: timeline, Ndt: render });
}

/** Execute original hook callbacks in a bounded deterministic model, not a native renderer. */
export function createTimelineModel(original, { patched = false, cues, mode = 'normal' } = {}) {
  const native = new Map(),
    publicEvents = new Map(),
    privateEvents = new Map();
  const effects = [],
    states = [],
    writes = [],
    requests = [],
    settlements = [];
  let current = true,
    stateIndex = 0,
    clock = 1;
  const video = {
    currentTime: clock,
    shouldRemoveListeners: [],
    addEventListener(type, callback) {
      if (!native.has(type)) native.set(type, new Set());
      native.get(type).add(callback);
    },
    removeEventListener(type, callback) {
      native.get(type)?.delete(callback);
    },
  };
  const ctx = {
    rule: { subtitleRule: { type: 'generic', velocityGroup: [1, 3, 5] } },
    targetLanguage: 'zh-CN',
    subtitleTranslateService: 'google',
    config: {},
  };
  const props = {
    video,
    videoSelector: 'video',
    subtitleItems: cues ?? [
      { start: 0.5, end: 1.5, text: 'Ada counted 17 stars.' },
      { start: 3, end: 5, text: 'The next sentence.' },
    ],
    ctx,
    lang: 'en',
    pageUrl: 'https://fixture.invalid/video',
    isLive: false,
  };
  const language = () => ({ t: (value) => value });
  const request = (...args) => {
    const callback = args[4];
    let finish, reject;
    const promise = new Promise((resolve, fail) => {
      finish = resolve;
      reject = fail;
    });
    requests.push({ args, callback });
    settlements.push((values, { callbacks = true, fail = false } = {}) => {
      if (fail) {
        reject(new Error('synthetic-subtitle-failure'));
        return;
      }
      if (callbacks)
        for (let index = 0; index < values.length; index++)
          callback(null, { text: values[index] }, { id: index });
      finish(values);
    });
    return promise;
  };
  const owner = new WeakMap([
    [props, Object.freeze({ media: 'private-media-a', track: 'private-track-a', revision: 1 })],
  ]);
  const seam = {
    current(value) {
      return current && owner.has(value);
    },
    merge(value, oldItems, newItems) {
      if (!this.current(value)) return [];
      // The prototype has no cross-owner state cache; product cache keys require registered cue IDs.
      return newItems.map((cue) => ({ ...cue }));
    },
    subscribe(value, callback) {
      if (this.current(value)) privateEvents.set(value, callback);
      return () => privateEvents.delete(value);
    },
    translate(value, ...args) {
      if (!this.current(value)) return Promise.resolve([]);
      const callback = args[4];
      args[4] = (...items) => {
        if (this.current(value)) callback(...items);
      };
      return request(...args);
    },
  };
  const env = {
    xe: language,
    ie: (value) => ({ current: value }),
    H(value) {
      const index = stateIndex++;
      states[index] = value;
      return [
        value,
        (next) => {
          states[index] = typeof next === 'function' ? next(states[index]) : next;
          writes.push({ kind: 'state', index, current });
        },
      ];
    },
    K: (effect) => effects.push(effect),
    kt: (effect) => effects.push(effect),
    ke: (value) => value(),
    we: (value) => value,
    tCe: () => ({ translationPosition: 'bottom' }),
    I8: () => false,
    Mdt: () => false,
    C8: () => mode,
    Qc: () => false,
    qT: () => writes.push({ kind: 'native-output', current }),
    wA: () => writes.push({ kind: 'output', current }),
    D8: 'public-subtitle-update',
    qSe: () => ({ resolve: (value) => value }),
    Ldt: () => 0,
    $Se: (_rule, value) => value,
    Sz: () => 'google',
    E1: () => 'none',
    d4: undefined,
    vz: request,
    l4: () => 'fixed-error',
    P8: 0,
    AbortController,
    __subtitle: seam,
    addEventListener(type, callback) {
      publicEvents.set(type, callback);
    },
    removeEventListener(type, callback) {
      if (publicEvents.get(type) === callback) publicEvents.delete(type);
    },
  };
  const context = evaluatePureFunctions(original, env);
  const source = patched ? patchSubtitleSeamPrototype(original).eCe : original.pieces.eCe;
  vm.runInContext(source, context, { timeout: 1000 });
  const output = context.eCe(props),
    cleanups = [];
  for (const effect of effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
  }
  return {
    props,
    video,
    output,
    requests,
    states,
    writes,
    native,
    publicEvents,
    privateEvents,
    async tick(time) {
      clock = time;
      video.currentTime = time;
      for (const callback of [...(native.get('timeupdate') ?? [])])
        await callback({ target: video });
      await Promise.resolve();
    },
    async settle(index, values, options) {
      settlements[index](values, options);
      for (let n = 0; n < 8; n++) await Promise.resolve();
    },
    sendPublic(subtitleItems) {
      publicEvents.get('public-subtitle-update')?.({ detail: { subtitleItems } });
    },
    retire() {
      current = false;
    },
    dispose() {
      current = false;
      for (const cleanup of cleanups.toReversed()) cleanup();
    },
  };
}

export function createRenderModel(
  original,
  cues,
  { patched = false, hidden = false, markupProjection } = {},
) {
  const style = {
    sourceFontSize: 16,
    translationFontSize: 16,
    sourceTextColor: '#fff',
    translationTextColor: '#fff',
    backgroundColor: '#000',
    translationPosition: 'bottom',
    textShadowStyle: '',
    sourceFontFamily: '',
    translationFontFamily: '',
    sourceFontWeight: 400,
    translationFontWeight: 400,
  };
  const env = {
    xe: () => ({ t: (value) => value }),
    eCe: () => ({ activeCues: cues, isHiddenSourceSubtitle: hidden }),
    ie: (value) => ({ current: value }),
    nCe: () => style,
    iCe() {},
    H: (value) => [value, () => {}],
    K() {},
    kt() {},
    SC() {},
    vA: () => 'Synthetic service',
    Sz: () => 'google',
    yn: () => false,
    d: (type, props) => ({ type, props }),
    Rdt: 1.2,
    __subtitle: { safeText: (value) => String(value), safeMarkup: markupProjection },
  };
  const context = evaluatePureFunctions(original, env);
  const render = markupProjection
    ? original.pieces.Ndt.replace(
        'dangerouslySetInnerHTML:{__html:S}',
        'dangerouslySetInnerHTML:{__html:__subtitle.safeMarkup(S)}',
      ).replace(
        'dangerouslySetInnerHTML:{__html:C||""}',
        'dangerouslySetInnerHTML:{__html:__subtitle.safeMarkup(C||"")}',
      )
    : patched
      ? patchSubtitleSeamPrototype(original).Ndt
      : original.pieces.Ndt;
  vm.runInContext(render, context, { timeout: 1000 });
  return context.Ndt({
    ctx: {
      rule: { subtitleRule: { attachRule: {} } },
      targetLanguage: 'zh-CN',
      config: { rtlLanguages: [] },
      isPro: false,
    },
    lang: 'en',
    isLive: false,
  });
}

export function walkRenderTree(value, visitor) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const child of value) walkRenderTree(child, visitor);
    return;
  }
  if (value.type) visitor(value);
  if (value.props) walkRenderTree(value.props.children, visitor);
}

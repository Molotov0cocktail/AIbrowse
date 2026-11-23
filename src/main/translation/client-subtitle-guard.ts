import type {
  createTranslationSubtitleProtocol,
  TranslationSubtitleGrant,
} from '../../shared/types/translation-subtitle';
import type { createClientSubtitleTransport } from './client-subtitle-transport';
import type { createSubtitleMarkupProjector } from './subtitle-markup';
import type { createClientSubtitleSettingsPolicy } from './client-subtitle-settings';

/** Serialized private-world adapter. DOM attributes and page events never grant ownership. */
export function createClientSubtitleGuard(options: {
  document: Document;
  life: { isActive(): boolean; own?(dispose: () => void): void };
  transport: ReturnType<typeof createClientSubtitleTransport>;
  protocol: ReturnType<typeof createTranslationSubtitleProtocol>;
  formatter: ReturnType<typeof createSubtitleMarkupProjector>;
  settingsPolicy: ReturnType<typeof createClientSubtitleSettingsPolicy>;
  readContext(): unknown;
  mount(props: Record<string, unknown>, container: Element): unknown;
  remove(host: Node): void;
  registerGenerated(node: Node): void;
  revokeProjection(): void;
}) {
  type Bag = Record<string, unknown>;
  type Fn = (...args: unknown[]) => unknown;
  type Cue = { id: string; start: number; end: number; text: string };
  type Mount = {
    id: string;
    video: HTMLVideoElement;
    track: TextTrack;
    trackLanguage: unknown;
    trackKind: unknown;
    trackElement?: HTMLTrackElement;
    trackElementSource?: unknown;
    trackElementLanguage?: unknown;
    trackElementKind?: unknown;
    src: unknown;
    trackId: string;
    mediaId: string;
    revision: number;
    cues: readonly Cue[];
    nativeCues: TextTrackCue[];
    items: Bag[];
    ctx: Bag;
    context: unknown;
    props: Bag;
    host?: Node;
    stale: boolean;
    grant?: TranslationSubtitleGrant;
    ready?: Promise<void>;
    listeners: (() => void)[];
    mediaObserver?: MutationObserver;
    path: Set<Node>;
  };
  type Request = {
    mount: Mount;
    items: Bag[];
    ids: string[];
    texts: string[];
    sent: boolean;
    bound?: object[];
  };
  const owners = new WeakMap<object, Request>(),
    mounts = new WeakMap<object, Mount>(),
    components = new WeakMap<object, Mount>(),
    itemIds = new WeakMap<object, string>(),
    identities = new WeakMap<object, string>();
  const generated = new Map<Node, ShadowRoot | null>();
  let serial = 0,
    mountCount = 0,
    currentMount: Mount | undefined,
    running = false,
    disposed = false,
    revoked = false,
    timer: ReturnType<typeof setInterval> | undefined;
  const apply = Reflect.apply;
  const fail = (): never => {
    throw Error('字幕媒体、来源或操作已失效');
  };
  const bag = (value: unknown): Bag =>
    value && typeof value === 'object' ? (value as Bag) : fail();
  const data = (value: unknown, key: string): unknown => {
    if (!value || typeof value !== 'object') return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  };
  const getter = (prototype: object, key: string) => {
    for (
      let cursor: object | null = prototype;
      cursor;
      cursor = Object.getPrototypeOf(cursor) as object | null
    ) {
      const get = Object.getOwnPropertyDescriptor(cursor, key)?.get;
      if (get) return (object: object): unknown => apply(get, object, []);
    }
    return fail();
  };
  const connected = getter(Node.prototype, 'isConnected'),
    parent = getter(Node.prototype, 'parentNode'),
    children = getter(Node.prototype, 'childNodes'),
    shadow = getter(Element.prototype, 'shadowRoot'),
    currentSrc = getter(HTMLMediaElement.prototype, 'currentSrc'),
    seeking = getter(HTMLMediaElement.prototype, 'seeking'),
    readyState = getter(HTMLMediaElement.prototype, 'readyState'),
    tracks = getter(HTMLMediaElement.prototype, 'textTracks'),
    mode = getter(TextTrack.prototype, 'mode'),
    cues = getter(TextTrack.prototype, 'cues'),
    language = getter(TextTrack.prototype, 'language'),
    kind = getter(TextTrack.prototype, 'kind'),
    elementTrack = getter(HTMLTrackElement.prototype, 'track'),
    elementSource = getter(HTMLTrackElement.prototype, 'src'),
    elementLanguage = getter(HTMLTrackElement.prototype, 'srclang'),
    elementKind = getter(HTMLTrackElement.prototype, 'kind'),
    startTime = getter(TextTrackCue.prototype, 'startTime'),
    endTime = getter(TextTrackCue.prototype, 'endTime'),
    cueText = getter(VTTCue.prototype, 'text');
  const query = Document.prototype.querySelectorAll,
    rect = Element.prototype.getBoundingClientRect,
    add = EventTarget.prototype.addEventListener,
    remove = EventTarget.prototype.removeEventListener;
  const id = (object: object, prefix: string) => {
    let value = identities.get(object);
    if (!value) {
      value = prefix + ++serial;
      identities.set(object, value);
    }
    return value;
  };
  const contextSignature = (value: unknown) => {
    return options.settingsPolicy.signature(value);
  };
  const shadowOf = (node: Node) =>
    node instanceof Element ? (shadow(node) as ShadowRoot | null) : null;
  const observer = new MutationObserver((records) => consume(records));
  function retire() {
    const record = currentMount;
    currentMount = undefined;
    if (!record || record.stale) return;
    record.stale = true;
    for (const clean of record.listeners.splice(0)) clean();
    void options.transport.cancel({ operationId: record.id }).catch(() => false);
    if (record.host) {
      const host = record.host;
      record.host = undefined;
      options.remove(host);
    }
  }
  function revoke() {
    if (revoked) return;
    revoked = true;
    try {
      options.revokeProjection();
    } finally {
      stop();
    }
  }
  function register(root: Node) {
    const queue = [root];
    for (let index = 0; index < queue.length; index++) {
      if (queue.length > 20000) return fail();
      const node = queue[index],
        open = shadowOf(node);
      if (generated.has(node)) {
        if (generated.get(node) !== open) return fail();
        continue;
      }
      if (generated.size >= 20000) return fail();
      options.registerGenerated(node);
      observer.observe(node, { childList: true, characterData: true, subtree: true });
      generated.set(node, open);
      queue.push(...Array.from(children(node) as NodeList), ...(open ? [open] : []));
    }
  }
  function consume(records: MutationRecord[]) {
    try {
      for (const record of records)
        for (const node of [...record.addedNodes, ...record.removedNodes]) register(node);
      for (const [node, open] of generated) if (shadowOf(node) !== open) fail();
    } catch {
      revoke();
    }
  }
  function flushGenerated() {
    consume(observer.takeRecords());
  }
  function valid(record: Mount): boolean {
    if (
      disposed ||
      revoked ||
      !running ||
      !options.life.isActive() ||
      record.stale ||
      record !== currentMount
    )
      return false;
    try {
      if (mediaChanged(record, record.mediaObserver?.takeRecords() ?? [])) return false;
      flushGenerated();
      if (
        revoked ||
        connected(record.video) !== true ||
        currentSrc(record.video) !== record.src ||
        seeking(record.video) === true ||
        readyState(record.video) === 0 ||
        mode(record.track) !== 'hidden' ||
        language(record.track) !== record.trackLanguage ||
        kind(record.track) !== record.trackKind ||
        contextSignature(options.readContext()) !== record.context
      )
        return false;
      if (
        record.trackElement &&
        (parent(record.trackElement) !== record.video ||
          elementTrack(record.trackElement) !== record.track ||
          elementSource(record.trackElement) !== record.trackElementSource ||
          elementLanguage(record.trackElement) !== record.trackElementLanguage ||
          elementKind(record.trackElement) !== record.trackElementKind)
      )
        return false;
      const list = tracks(record.video) as TextTrackList;
      if (!Array.from(list).includes(record.track)) return false;
      const native = cues(record.track) as TextTrackCueList | null;
      if (!native || native.length !== record.cues.length) return false;
      for (let index = 0; index < native.length; index++) {
        const cue = native[index],
          saved = record.cues[index];
        if (
          cue !== record.nativeCues[index] ||
          startTime(cue) !== saved.start ||
          endTime(cue) !== saved.end ||
          cueText(cue) !== saved.text
        )
          return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  function mediaChanged(record: Mount, records: MutationRecord[]) {
    return records.some(
      (change) =>
        change.target === record.video ||
        change.target === record.trackElement ||
        [...change.addedNodes, ...change.removedNodes].some((node) => record.path.has(node)),
    );
  }
  function checked(record: Mount) {
    if (!valid(record)) {
      if (record === currentMount) retire();
      return fail();
    }
    return record;
  }
  function requestCurrent(value: unknown): value is Request {
    return (
      !!value && typeof value === 'object' && requests.has(value) && valid((value as Request).mount)
    );
  }
  const requests = new WeakSet<object>();
  function requireOwner(value: unknown) {
    const request = value && typeof value === 'object' ? owners.get(value) : undefined;
    if (!request || !requestCurrent(request)) return fail();
    return request;
  }
  function mounted(value: unknown) {
    const record = value && typeof value === 'object' ? mounts.get(value) : undefined;
    return record ? checked(record) : fail();
  }
  function listen(record: Mount, target: EventTarget, name: string) {
    const callback = () => retire();
    apply(add, target, [name, callback]);
    record.listeners.push(() => apply(remove, target, [name, callback]));
  }
  function scan() {
    if (!running || disposed || revoked || !options.life.isActive()) return stop();
    if (currentMount && valid(currentMount)) return;
    retire();
    const original = bag(options.readContext()),
      rule = bag(original.rule);
    if (!options.settingsPolicy.allowsContext(original)) return stop();
    const selector = typeof rule.videoSelector === 'string' ? rule.videoSelector : 'video';
    const videos = Array.from(apply(query, options.document, [selector]) as NodeListOf<Element>);
    if (videos.length > 64) return;
    const visible = videos.filter((video) => {
      if (!(video instanceof HTMLVideoElement) || connected(video) !== true) return false;
      const box = apply(rect, video, []) as DOMRect;
      return box.width > 0 && box.height > 0;
    });
    if (visible.length !== 1) return;
    const video = visible[0] as HTMLVideoElement,
      list = tracks(video) as TextTrackList;
    if (seeking(video) === true || readyState(video) === 0) return;
    if (list.length > 64) return;
    const candidates = Array.from(list).filter(
      (track) =>
        mode(track) === 'hidden' && ['subtitles', 'captions'].includes(String(kind(track))),
    );
    if (candidates.length !== 1) return;
    const track = candidates[0],
      native = cues(track) as TextTrackCueList | null;
    if (!native || !native.length || native.length > 4096 || !currentSrc(video)) return;
    const nativeCues = Array.from(native);
    const directChildren = Array.from(children(video) as NodeList);
    if (directChildren.length > 64) return;
    const trackElements = directChildren.filter(
      (node): node is HTMLTrackElement =>
        node instanceof HTMLTrackElement && elementTrack(node) === track,
    );
    if (trackElements.length > 1) return;
    const trackElement = trackElements[0],
      trackLanguage = language(track),
      trackKind = kind(track);
    const source = nativeCues.map((cue) => ({
      id: id(cue, 'cue'),
      start: startTime(cue),
      end: endTime(cue),
      text: cueText(cue),
    }));
    const parsed = options.protocol.parseSourceCues(source);
    if (!parsed) return;
    const container = parent(video);
    if (!(container instanceof Element)) return;
    if (++mountCount > 512) {
      stop();
      return;
    }
    const ctx = {
        ...original,
        rule: { ...rule, subtitleRule: { ...bag(rule.subtitleRule), attachRule: {} } },
      },
      items = parsed.map((cue) => ({ start: cue.start, end: cue.end, text: cue.text }));
    items.forEach((item, index) => itemIds.set(item, parsed[index].id));
    const props = {
      videoSelector: selector,
      subtitleItems: items,
      ctx,
      lang: trackLanguage || 'auto',
      isAiSubtitle: false,
      pageUrl: '',
      isLive: false,
    };
    const record: Mount = {
      id: 'subtitle' + ++serial,
      mediaId: id(video, 'media'),
      trackId: id(track, 'track'),
      revision: ++serial,
      video,
      track,
      trackLanguage,
      trackKind,
      ...(trackElement
        ? {
            trackElement,
            trackElementSource: elementSource(trackElement),
            trackElementLanguage: elementLanguage(trackElement),
            trackElementKind: elementKind(trackElement),
          }
        : {}),
      src: currentSrc(video),
      cues: parsed,
      nativeCues,
      items,
      ctx,
      context: contextSignature(original),
      props,
      stale: false,
      listeners: [],
      path: new Set<Node>(),
    };
    currentMount = record;
    mounts.set(props, record);
    mounts.set(ctx, record);
    for (let node: Node | null = video; node; node = parent(node) as Node | null) {
      if (record.path.size >= 160) {
        retire();
        return;
      }
      record.path.add(node);
    }
    record.mediaObserver = new MutationObserver((records) => {
      if (mediaChanged(record, records)) retire();
    });
    record.listeners.push(() => record.mediaObserver?.disconnect());
    try {
      for (const node of record.path)
        record.mediaObserver.observe(node, {
          childList: true,
          ...(node === video ? { attributes: true, attributeFilter: ['src'] } : {}),
        });
      if (trackElement)
        record.mediaObserver.observe(trackElement, {
          attributes: true,
          attributeFilter: ['src', 'srclang', 'kind'],
        });
    } catch {
      revoke();
      return;
    }
    for (const name of ['loadstart', 'emptied', 'seeking']) listen(record, video, name);
    for (const name of ['change', 'addtrack', 'removetrack']) listen(record, list, name);
    try {
      options.mount(props, container);
      checked(record);
    } catch {
      retire();
    }
  }
  function stop() {
    running = false;
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    retire();
  }
  const api = {
    start() {
      if (disposed || revoked) return;
      running = true;
      try {
        scan();
      } catch {
        stop();
      }
      if (running && timer === undefined)
        timer = setInterval(() => {
          try {
            scan();
          } catch {
            stop();
          }
        }, 500);
    },
    stop,
    flushGenerated,
    dispose() {
      if (disposed) return;
      stop();
      disposed = true;
      observer.disconnect();
      generated.clear();
    },
    current(value: unknown) {
      const record = value && typeof value === 'object' ? mounts.get(value) : undefined;
      return !!record && valid(record);
    },
    componentFor(props: unknown, component: Fn) {
      const record = mounted(props);
      const bound = (value: unknown) => {
        checked(record);
        const p = bag(value);
        if (p.video !== record.video || p.ctx !== record.ctx || p.subtitleItems !== record.items)
          return fail();
        mounts.set(p, record);
        return component(p);
      };
      components.set(bound, record);
      return bound;
    },
    onRoot(component: object, host: Node, open: ShadowRoot) {
      const record = components.get(component);
      if (!record) return;
      checked(record);
      try {
        if (record.host || shadowOf(host) !== open) fail();
        record.host = host;
        register(host);
      } catch {
        revoke();
        fail();
      }
    },
    prepareRoot(component: object, fallback: () => unknown) {
      const record = components.get(component);
      if (!record) return fallback();
      checked(record);
      // The queried DOM id is never evidence that a node belongs to this mount.
      if (record.host) {
        const previous = record.host;
        record.host = undefined;
        options.remove(previous);
      }
    },
    prepareParent(props: unknown, _container: unknown, _fallback: () => unknown) {
      void _container;
      void _fallback;
      mounted(props);
    },
    selectVideo(props: unknown, _container: unknown, _fallback: () => unknown) {
      void _container;
      void _fallback;
      return mounted(props).video;
    },
    subscribe(props: unknown, _callback: unknown) {
      void _callback;
      mounted(props);
      return () => {};
    },
    merge(props: unknown, _previous: unknown, items: unknown) {
      const record = mounted(props);
      if (items !== record.items) return fail();
      return record.items;
    },
    markup(props: unknown, value: unknown) {
      mounted(props);
      const result = options.formatter.project(value);
      if (!result.ok) return fail();
      return result.markup;
    },
    request(props: unknown, value: unknown) {
      const record = mounted(props);
      if (!Array.isArray(value) || !value.length || value.length > 32) return fail();
      const items = value as Bag[],
        ids: string[] = [],
        texts: string[] = [];
      for (const item of items) {
        const cueId = itemIds.get(item),
          cue = record.cues.find((cue) => cue.id === cueId);
        if (
          !cueId ||
          !cue ||
          !record.items.includes(item) ||
          ids.includes(cueId) ||
          item.text !== cue.text
        )
          return fail();
        ids.push(cueId);
        texts.push(cue.text);
      }
      const request: Request = { mount: record, items: [...items], ids, texts, sent: false };
      requests.add(request);
      return request;
    },
    currentRequest: requestCurrent,
    async callVz(value: unknown, raw: Fn, context: unknown, ...args: unknown[]) {
      if (!requestCurrent(value)) return fail();
      const request = value,
        ctx = { ...bag(context) };
      owners.set(ctx, request);
      if (typeof args[3] === 'function') {
        const callback = args[3] as Fn;
        args[3] = (...values: unknown[]) => {
          if (!requestCurrent(request)) return;
          return callback(...values);
        };
      }
      try {
        const result = await raw(ctx, ...args);
        if (!requestCurrent(request)) return fail();
        return result;
      } catch (error) {
        if (!requestCurrent(request)) return fail();
        throw error;
      }
    },
    inherit(context: unknown, clone: unknown) {
      if (context && typeof context === 'object' && owners.has(context))
        owners.set(bag(clone), requireOwner(context));
      return clone;
    },
    hasOwner(value: unknown) {
      return !!value && typeof value === 'object' && owners.has(value);
    },
    currentOwner(value: unknown) {
      return !!value && typeof value === 'object' && requestCurrent(owners.get(value));
    },
    require: requireOwner,
    bindSentences(context: unknown, value: unknown) {
      const request = requireOwner(context);
      if (!Array.isArray(value) || value.length !== request.ids.length) return fail();
      value.forEach((item: unknown, index: number) => {
        if (
          data(item, 'id') !== index ||
          data(item, 'text') !== request.texts[index] ||
          data(item, 'onlyPlaceholder') === true
        )
          fail();
        const variables = data(item, 'variables');
        if (variables && Object.keys(bag(variables)).length) fail();
      });
      request.bound = [...value] as object[];
    },
    async prepare(context: unknown, target: unknown) {
      const request = requireOwner(context),
        record = request.mount;
      if (target !== record.ctx.targetLanguage) return fail();
      record.ready ??= options.transport
        .begin({
          operationId: record.id,
          mediaId: record.mediaId,
          trackId: record.trackId,
          trackRevision: record.revision,
          sourceLanguage: record.props.lang,
          targetLanguage: target,
          cues: record.cues,
        })
        .then((grant) => {
          checked(record);
          record.grant = grant;
        });
      await record.ready;
      checked(record);
    },
    async multipleTranslate(context: unknown, translator: unknown, ...args: unknown[]) {
      const request = requireOwner(context),
        value = data(args[0], 'sentences');
      if (
        !request.bound ||
        !Array.isArray(value) ||
        value.length !== request.bound.length ||
        value.some((item, index) => item !== request.bound?.[index])
      )
        return fail();
      api.bindSentences(context, value);
      owners.set(bag(translator), request);
      if (typeof args[2] === 'function') {
        const callback = args[2] as Fn;
        args[2] = (...values: unknown[]) =>
          requestCurrent(request) ? callback(...values) : undefined;
      }
      const fn = bag(translator).multipleTranslate;
      if (typeof fn !== 'function') return fail();
      const result = await apply(fn, translator, args);
      if (!requestCurrent(request)) return fail();
      return result;
    },
    async fetch(instance: unknown, request: unknown) {
      const owner = requireOwner(instance),
        record = owner.mount;
      if (!record.grant || !owner.bound || owner.sent) return fail();
      owner.sent = true;
      const result = await options.transport.fetch({
        operationId: record.id,
        generation: record.grant.generation,
        sourceCueIds: owner.ids,
        request,
      });
      if (!requestCurrent(owner)) return fail();
      return result;
    },
  };
  options.life.own?.(api.dispose);
  return Object.freeze(api);
}

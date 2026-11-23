/** Own only the qualified client's browser callbacks; never patch page prototypes. */
export function createClientLifecycle() {
  let active = true;
  const disposers = new Set<() => void>();
  const methods = new WeakMap<object, Map<string, unknown>>();
  const ownedResources = new WeakMap<object, () => void>();
  const resourceGroups = new WeakMap<object, Set<() => void>>();
  function registerGroup(
    group: { register(node: object): unknown; release(node: object): unknown },
    node: object,
  ) {
    const result = group.register(node);
    let releases = resourceGroups.get(node);
    if (!releases) {
      releases = new Set();
      resourceGroups.set(node, releases);
    }
    const remove = group.release.bind(group, node);
    if (!active) remove();
    else releases.add(remove);
    return result;
  }
  function releaseResource(target: object | null | undefined) {
    if (target) ownedResources.get(target)?.();
  }
  function acquire<T>(value: T, kind: string): T {
    if (value == null) return value;
    const target = value as object;
    if (kind === 'databaseRequest') {
      const request = value as unknown as IDBOpenDBRequest;
      // Native completion remains observable even after client handlers are retired.
      const done = () => {
        request.removeEventListener('success', success);
        request.removeEventListener('error', done);
      };
      const success = () => {
        done();
        acquire(request.result, 'database');
      };
      request.addEventListener('success', success, { once: true });
      request.addEventListener('error', done, { once: true });
      return value;
    }
    if (ownedResources.has(target)) return value;
    const key =
      kind === 'database'
        ? 'close'
        : kind === 'reader'
          ? 'releaseLock'
          : kind === 'abort'
            ? 'abort'
            : 'remove';
    const native = Reflect.get(target, key) as (...args: unknown[]) => unknown;
    let released = false;
    const release = (...args: unknown[]) => {
      if (released) return;
      released = true;
      disposers.delete(release);
      ownedResources.delete(target);
      for (const remove of resourceGroups.get(target) ?? []) {
        try {
          remove();
        } catch {
          /* Continue releasing the physical resource. */
        }
      }
      resourceGroups.delete(target);
      if (kind === 'node') {
        const node = value as unknown as Node;
        node.parentNode?.removeChild(node);
      } else {
        Reflect.apply(native, target, args);
      }
    };
    ownedResources.set(target, release);
    Object.defineProperty(target, key, { value: release, configurable: true });
    try {
      own(release);
    } catch (error) {
      release();
      throw error;
    }
    return value;
  }
  const listeners: {
    target: EventTarget;
    type: string;
    callback: EventListenerOrEventListenerObject;
    capture: boolean;
    wrapped: EventListener;
    release: () => void;
  }[] = [];
  const own = (release: () => void) => {
    if (!active) {
      release();
      return;
    }
    if (disposers.size >= 10000) throw Error('翻译回调资源预算耗尽');
    disposers.add(release);
  };
  function listen(
    target: EventTarget,
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (!active || !callback) return;
    const capture = typeof options === 'boolean' ? options : !!options?.capture;
    if (
      listeners.some(
        (x) =>
          x.target === target &&
          x.type === type &&
          x.callback === callback &&
          x.capture === capture,
      )
    )
      return;
    const signal = typeof options === 'object' ? options.signal : undefined;
    if (signal?.aborted) return;
    const once = typeof options === 'object' && options.once;
    const wrapped: EventListener = function (this: EventTarget, event) {
      if (once) release();
      if (!active) return;
      if (typeof callback === 'function') Reflect.apply(callback, this, [event]);
      else callback.handleEvent(event);
    };
    const release = () => {
      target.removeEventListener(type, wrapped, capture);
      signal?.removeEventListener('abort', release);
      disposers.delete(release);
      const index = listeners.findIndex((x) => x.wrapped === wrapped);
      if (index >= 0) listeners.splice(index, 1);
    };
    own(release);
    listeners.push({ target, type, callback, capture, wrapped, release });
    target.addEventListener(type, wrapped, options);
    signal?.addEventListener('abort', release, { once: true });
  }
  function unlisten(
    target: EventTarget,
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) {
    const capture = typeof options === 'boolean' ? options : !!options?.capture;
    const entry = listeners.find(
      (x) =>
        x.target === target && x.type === type && x.callback === callback && x.capture === capture,
    );
    if (entry) entry.release();
    else target.removeEventListener(type, callback, options);
  }
  type TimerDomain = 'timer' | 'animation' | 'idle';
  const timerOwners = new WeakMap<object, Map<TimerDomain, Map<unknown, () => void>>>();
  const handlerOwners = new WeakMap<object, Map<string, () => void>>();
  const assign = (target: object, key: string, callback: unknown): unknown => {
    let owned = handlerOwners.get(target);
    if (!owned) {
      owned = new Map();
      handlerOwners.set(target, owned);
    }
    owned.get(key)?.();
    if (!active) return callback;
    if (typeof callback !== 'function') {
      Reflect.set(target, key, callback);
      return callback;
    }
    const wrapped = function (this: unknown, ...args: unknown[]) {
      if (active) return Reflect.apply(callback, this, args);
      return undefined;
    };
    const release = () => {
      disposers.delete(release);
      owned.delete(key);
      if (Reflect.get(target, key) === wrapped) Reflect.set(target, key, null);
    };
    own(release);
    owned.set(key, release);
    Reflect.set(target, key, wrapped);
    return callback;
  };
  const wait = <T>(value: T | PromiseLike<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      Promise.resolve(value).then(
        (result) => {
          if (active) resolve(result);
        },
        (error) => {
          if (active) reject(error);
        },
      );
    });
  const resource = (target: object | null | undefined, key: string): unknown => {
    if (target == null) return undefined;
    const timerMap = (method: string) => {
      const domain: TimerDomain = method.includes('AnimationFrame')
        ? 'animation'
        : method.includes('IdleCallback')
          ? 'idle'
          : 'timer';
      let domains = timerOwners.get(target);
      if (!domains) timerOwners.set(target, (domains = new Map()));
      let handles = domains.get(domain);
      if (!handles) domains.set(domain, (handles = new Map()));
      return handles;
    };
    let cache = methods.get(target);
    if (!cache) {
      cache = new Map();
      methods.set(target, cache);
    }
    if (cache.has(key)) return cache.get(key);
    const native = Reflect.get(target, key) as unknown;
    if (typeof native !== 'function') return native;
    let result: unknown;
    if (key === 'addEventListener') result = listen.bind(undefined, target as EventTarget);
    else if (key === 'removeEventListener')
      result = unlisten.bind(undefined, target as EventTarget);
    else if (
      key === 'clearTimeout' ||
      key === 'clearInterval' ||
      key === 'cancelAnimationFrame' ||
      key === 'cancelIdleCallback'
    ) {
      result = (id: unknown) => {
        const release = timerMap(key).get(id);
        if (release) release();
        else Reflect.apply(native, target, [id]);
      };
    } else if (
      key === 'setTimeout' ||
      key === 'setInterval' ||
      key === 'requestAnimationFrame' ||
      key === 'requestIdleCallback' ||
      key === 'queueMicrotask'
    ) {
      result = (callback: (...args: unknown[]) => unknown, ...args: unknown[]) => {
        if (!active) return 0;
        if (typeof callback !== 'function') throw Error('翻译回调类型无效');
        // HTML timeout/interval handles share a namespace; RAF and idle do not.
        const handles = key === 'queueMicrotask' ? undefined : timerMap(key);
        let pending = true;
        let id: unknown;
        const cancel =
          key === 'setInterval'
            ? 'clearInterval'
            : key === 'requestAnimationFrame'
              ? 'cancelAnimationFrame'
              : key === 'requestIdleCallback'
                ? 'cancelIdleCallback'
                : 'clearTimeout';
        const release = () => {
          if (!pending) return;
          pending = false;
          disposers.delete(release);
          if (handles?.get(id) === release) {
            handles.delete(id);
            Reflect.apply(Reflect.get(target, cancel) as (...a: unknown[]) => unknown, target, [
              id,
            ]);
          }
        };
        own(release);
        try {
          id = Reflect.apply(native, target, [
            function (this: unknown, ...values: unknown[]) {
              if (!pending || !active || (handles && handles.get(id) !== release)) return;
              if (key !== 'setInterval') {
                pending = false;
                disposers.delete(release);
                if (handles?.get(id) === release) handles.delete(id);
              }
              if (active) return Reflect.apply(callback, this, values);
              return undefined;
            },
            ...args,
          ]);
        } catch (error) {
          pending = false;
          disposers.delete(release);
          throw error;
        }
        handles?.set(id, release);
        return id;
      };
    } else if (key === 'then' || key === 'catch' || key === 'finally') {
      result = (...callbacks: unknown[]) =>
        Reflect.apply(
          native,
          target,
          callbacks.map((callback) =>
            typeof callback !== 'function'
              ? callback
              : function (this: unknown, ...values: unknown[]) {
                  if (active) return Reflect.apply(callback, this, values);
                  return new Promise(() => {});
                },
          ),
        );
    } else if (
      key === 'MutationObserver' ||
      key === 'ResizeObserver' ||
      key === 'IntersectionObserver'
    ) {
      result = function (callback: (...args: unknown[]) => unknown, ...args: unknown[]) {
        const observer = Reflect.construct(native, [
          function (this: unknown, ...values: unknown[]) {
            if (active) return Reflect.apply(callback, this, values);
            return undefined;
          },
          ...args,
        ]) as { disconnect(): void; observe?: (...values: unknown[]) => void };
        const disconnect = observer.disconnect.bind(observer);
        const release = () => {
          disposers.delete(release);
          disconnect();
        };
        Object.defineProperty(observer, 'disconnect', { value: release, configurable: true });
        if (typeof observer.observe === 'function') {
          const observe = observer.observe.bind(observer);
          Object.defineProperty(observer, 'observe', {
            value: (...values: unknown[]) => {
              if (!active) return;
              own(release);
              observe(...values);
            },
            configurable: true,
          });
        }
        own(release);
        return observer;
      };
    } else throw Error('未批准的翻译回调资源');
    cache.set(key, result);
    return result;
  };
  return Object.freeze({
    isActive: () => active,
    resume<T>(value: T): T {
      if (!active) throw Error('翻译实例已退役');
      return value;
    },
    wait,
    resource,
    assign,
    acquire,
    owned<T extends object>(target: T | null): T | null {
      return target && ownedResources.has(target) ? target : null;
    },
    registerGroup,
    releaseResource,
    dispose() {
      if (!active) return;
      active = false;
      for (const release of Array.from(disposers)) {
        try {
          release();
        } catch {
          /* Continue retiring independent resources. */
        }
      }
      disposers.clear();
      listeners.length = 0;
    },
  });
}

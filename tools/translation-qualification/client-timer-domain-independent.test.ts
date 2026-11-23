import { describe, expect, it, vi } from 'vitest';
import { createClientLifecycle } from '../../src/main/translation/client-lifecycle';

type Callback = (this: unknown, ...args: unknown[]) => unknown;
const pairs = [
  ['setTimeout', 'clearTimeout', 'timer'],
  ['setInterval', 'clearInterval', 'timer'],
  ['requestAnimationFrame', 'cancelAnimationFrame', 'animation'],
  ['requestIdleCallback', 'cancelIdleCallback', 'idle'],
] as const;
type Start = (typeof pairs)[number][0] | 'queueMicrotask';
type Stop = (typeof pairs)[number][1];

function nativeFixture() {
  const callbacks = new Map<Start, Callback[]>();
  const cancellations: [Stop, unknown][] = [];
  const pending = new Map<string, Set<unknown>>();
  const target: Record<string, unknown> = {};
  for (const [start, stop, domain] of pairs) {
    target[start] = vi.fn((callback: Callback) => {
      const entries = callbacks.get(start) ?? [];
      entries.push(callback);
      callbacks.set(start, entries);
      let ids = pending.get(domain);
      if (!ids) pending.set(domain, (ids = new Set()));
      ids.add(17);
      return 17;
    });
    target[stop] = vi.fn((id: unknown) => {
      cancellations.push([stop, id]);
      pending.get(domain)?.delete(id);
    });
  }
  target.queueMicrotask = vi.fn((callback: Callback) => {
    const entries = callbacks.get('queueMicrotask') ?? [];
    entries.push(callback);
    callbacks.set('queueMicrotask', entries);
    return undefined;
  });
  const raw = (start: Start, index = 0) => {
    const callback = callbacks.get(start)?.[index];
    if (!callback) throw Error('独立夹具缺少回调');
    return callback;
  };
  return { target, raw, pending, cancellations };
}

function fixture() {
  const native = nativeFixture();
  const life = createClientLifecycle();
  const start = (key: Start, callback: Callback, ...args: unknown[]) =>
    (life.resource(native.target, key) as (fn: Callback, ...args: unknown[]) => unknown)(
      callback,
      ...args,
    );
  const stop = (key: Stop, id: unknown = 17) =>
    (life.resource(native.target, key) as (id: unknown) => void)(id);
  return { ...native, life, start, stop };
}

describe('独立审核：原客户端计时器域与回调所有权', () => {
  for (const [start, nativeStop, domain] of pairs) {
    for (const [, requestedStop, requestedDomain] of pairs) {
      it(`${start}与${requestedStop}按真实域决定是否取消`, () => {
        const f = fixture();
        const callback = vi.fn();
        expect(f.start(start, callback)).toBe(17);
        f.stop(requestedStop);
        f.raw(start)();
        const sameDomain = domain === requestedDomain;
        expect(callback).toHaveBeenCalledTimes(sameDomain ? 0 : 1);
        expect(f.cancellations).toEqual([[sameDomain ? nativeStop : requestedStop, 17]]);
        f.life.dispose();
      });
    }
  }

  it.each(pairs)('%s不与其它window的相同句柄共享所有权', (start, stop) => {
    const f = fixture();
    const other = nativeFixture();
    const old = vi.fn();
    const current = vi.fn();
    f.start(start, old);
    (f.life.resource(other.target, start) as (fn: Callback) => unknown)(current);
    f.stop(stop);
    f.raw(start)();
    other.raw(start)();
    expect(old).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledOnce();
    expect(other.cancellations).toEqual([]);
    f.life.dispose();
  });

  it.each(pairs.filter(([start]) => start !== 'setInterval'))(
    '%s自然完成先退役旧owner，回调重入产生的新owner仍可取消',
    (start, stop) => {
      const f = fixture();
      const next = vi.fn();
      const first = vi.fn(() => {
        f.start(start, next);
      });
      f.start(start, first);
      f.raw(start)();
      f.raw(start)();
      expect(first).toHaveBeenCalledOnce();
      f.stop(stop);
      f.raw(start, 1)();
      expect(next).not.toHaveBeenCalled();
      expect(f.cancellations).toEqual([[stop, 17]]);
      f.life.dispose();
      expect(f.cancellations).toHaveLength(1);
    },
  );

  it('周期回调重入取消自身并创建同号timeout，旧周期不得再次执行或删除新owner', () => {
    const f = fixture();
    const next = vi.fn();
    const first = vi.fn(() => {
      f.stop('clearTimeout');
      f.start('setTimeout', next);
    });
    f.start('setInterval', first);
    f.raw('setInterval')();
    f.raw('setInterval')();
    expect(first).toHaveBeenCalledOnce();
    f.stop('clearInterval');
    f.raw('setTimeout')();
    expect(next).not.toHaveBeenCalled();
    expect(f.cancellations).toEqual([
      ['clearInterval', 17],
      ['clearTimeout', 17],
    ]);
    f.life.dispose();
    expect(f.cancellations).toHaveLength(2);
  });

  it('native取消同步重入新注册，旧release不得删除替代owner', () => {
    const f = fixture();
    const old = vi.fn();
    const current = vi.fn();
    let reentered = false;
    f.target.cancelAnimationFrame = vi.fn(() => {
      if (!reentered) {
        reentered = true;
        f.start('requestAnimationFrame', current);
      }
    });
    f.start('requestAnimationFrame', old);
    f.stop('cancelAnimationFrame');
    f.raw('requestAnimationFrame')();
    f.stop('cancelAnimationFrame');
    f.raw('requestAnimationFrame', 1)();
    expect(old).not.toHaveBeenCalled();
    expect(current).not.toHaveBeenCalled();
    expect(f.target.cancelAnimationFrame).toHaveBeenCalledTimes(2);
    f.life.dispose();
  });

  it('三个域同时存在相同ID时自然完成RAF不影响dispose清理HTML与idle', () => {
    const f = fixture();
    const timer = vi.fn();
    const frame = vi.fn();
    const idle = vi.fn();
    f.start('setTimeout', timer);
    f.start('requestAnimationFrame', frame);
    f.start('requestIdleCallback', idle);
    f.raw('requestAnimationFrame')();
    f.life.dispose();
    f.life.dispose();
    f.raw('setTimeout')();
    f.raw('requestAnimationFrame')();
    f.raw('requestIdleCallback')();
    expect(frame).toHaveBeenCalledOnce();
    expect(timer).not.toHaveBeenCalled();
    expect(idle).not.toHaveBeenCalled();
    expect(f.cancellations).toEqual([
      ['clearTimeout', 17],
      ['cancelIdleCallback', 17],
    ]);
  });

  it('多microtask无返回句柄且各自至多一次，退役后晚microtask无效', () => {
    const f = fixture();
    const first = vi.fn();
    const second = vi.fn();
    const third = vi.fn();
    expect(f.start('queueMicrotask', first)).toBeUndefined();
    expect(f.start('queueMicrotask', second)).toBeUndefined();
    f.start('queueMicrotask', third);
    f.raw('queueMicrotask')();
    f.raw('queueMicrotask', 1)();
    f.raw('queueMicrotask')();
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    f.life.dispose();
    f.raw('queueMicrotask', 2)();
    expect(third).not.toHaveBeenCalled();
    expect(f.cancellations).toEqual([]);
  });

  it.each(pairs)('%s保留native的this和参数传递', (start) => {
    const f = fixture();
    const receiver = {};
    const args = [{}, 21];
    const callback = vi.fn(function (this: unknown, ...values: unknown[]) {
      expect(this).toBe(receiver);
      expect(values).toEqual(args);
    });
    f.start(start, callback, 300, '参数');
    expect(f.target[start]).toHaveBeenCalledWith(expect.any(Function), 300, '参数');
    f.raw(start).apply(receiver, args);
    expect(callback).toHaveBeenCalledOnce();
    f.life.dispose();
  });

  it('dispose先失效实例，native取消时重入不能注册任何新域或执行旧回调', () => {
    const f = fixture();
    const callback = vi.fn();
    const attempted = vi.fn();
    f.target.clearTimeout = vi.fn(() => {
      expect(f.life.isActive()).toBe(false);
      f.raw('setTimeout')();
      for (const [start] of pairs) expect(f.start(start, attempted)).toBe(0);
      expect(f.start('queueMicrotask', attempted)).toBe(0);
    });
    f.start('setTimeout', callback);
    f.life.dispose();
    f.life.dispose();
    expect(f.target.clearTimeout).toHaveBeenCalledOnce();
    expect(f.target.setTimeout).toHaveBeenCalledOnce();
    expect(f.target.setInterval).not.toHaveBeenCalled();
    expect(f.target.requestAnimationFrame).not.toHaveBeenCalled();
    expect(f.target.requestIdleCallback).not.toHaveBeenCalled();
    expect(f.target.queueMicrotask).not.toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
    expect(attempted).not.toHaveBeenCalled();
  });

  it('单域cancel抛错仍失效旧callback且dispose继续释放其他域', () => {
    const f = fixture();
    const callback = vi.fn();
    f.target.clearTimeout = vi.fn(() => {
      throw Error('独立取消失败');
    });
    f.start('setTimeout', callback);
    f.start('requestAnimationFrame', callback);
    f.start('requestIdleCallback', callback);
    expect(() => f.life.dispose()).not.toThrow();
    f.raw('setTimeout')();
    f.raw('requestAnimationFrame')();
    f.raw('requestIdleCallback')();
    expect(callback).not.toHaveBeenCalled();
    expect(f.target.clearTimeout).toHaveBeenCalledOnce();
    expect(f.cancellations).toEqual([
      ['cancelAnimationFrame', 17],
      ['cancelIdleCallback', 17],
    ]);
  });

  it('native注册抛错不会耗尽资源预算，也不会留下dispose取消对象', () => {
    const f = fixture();
    f.target.setTimeout = vi.fn(() => {
      throw Error('独立注册失败');
    });
    for (let i = 0; i < 10001; i++) {
      expect(() => f.start('setTimeout', vi.fn())).toThrow('独立注册失败');
    }
    const callback = vi.fn();
    f.start('requestAnimationFrame', callback);
    f.raw('requestAnimationFrame')();
    expect(callback).toHaveBeenCalledOnce();
    f.life.dispose();
    expect(f.cancellations).toEqual([]);
  });

  it('单次回调抛错仍自然完成，周期回调抛错仍持有可清理资源', () => {
    const f = fixture();
    const callback = vi.fn(() => {
      throw Error('独立业务失败');
    });
    f.start('setTimeout', callback);
    expect(() => f.raw('setTimeout')()).toThrow('独立业务失败');
    expect(() => f.raw('setTimeout')()).not.toThrow();
    f.start('setInterval', callback);
    expect(() => f.raw('setInterval')()).toThrow('独立业务失败');
    expect(() => f.raw('setInterval')()).toThrow('独立业务失败');
    expect(callback).toHaveBeenCalledTimes(3);
    f.life.dispose();
    f.raw('setInterval')();
    expect(callback).toHaveBeenCalledTimes(3);
    expect(f.cancellations).toEqual([['clearInterval', 17]]);
  });
});

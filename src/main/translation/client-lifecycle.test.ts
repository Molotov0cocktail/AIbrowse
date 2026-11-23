import { describe, expect, it, vi } from 'vitest';
import { createClientLifecycle } from './client-lifecycle';

describe('原客户端永久生命周期', () => {
  function timerFixture() {
    const queued = new Map<string, Array<() => void>>();
    const schedule = (kind: string) =>
      vi.fn((callback: () => void) => {
        const callbacks = queued.get(kind) ?? [];
        callbacks.push(callback);
        queued.set(kind, callbacks);
        return 1;
      });
    const target = {
      setTimeout: schedule('timer'),
      setInterval: schedule('interval'),
      requestAnimationFrame: schedule('animation'),
      requestIdleCallback: schedule('idle'),
      queueMicrotask: schedule('microtask'),
      clearTimeout: vi.fn(),
      clearInterval: vi.fn(),
      cancelAnimationFrame: vi.fn(),
      cancelIdleCallback: vi.fn(),
    };
    const life = createClientLifecycle();
    const start = (key: string, callback = vi.fn()) => {
      (life.resource(target, key) as (fn: () => void) => unknown)(callback);
      return callback;
    };
    const cancel = (key: string) => (life.resource(target, key) as (id: number) => void)(1);
    const fire = (kind: string, index = 0) => queued.get(kind)![index]();
    return { target, life, start, cancel, fire };
  }

  it('RAF、Idle和HTML timer相同句柄取消只作用于本域', () => {
    const f = timerFixture();
    const animation = f.start('requestAnimationFrame');
    const timer = f.start('setTimeout');
    const idle = f.start('requestIdleCallback');
    f.cancel('cancelAnimationFrame');
    expect(f.target.clearTimeout).not.toHaveBeenCalled();
    expect(f.target.cancelIdleCallback).not.toHaveBeenCalled();
    f.fire('animation');
    f.fire('timer');
    f.fire('idle');
    expect(animation).not.toHaveBeenCalled();
    expect(timer).toHaveBeenCalledOnce();
    expect(idle).toHaveBeenCalledOnce();
    f.life.dispose();
    f.life.dispose();
    expect(f.target.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(f.target.clearTimeout).not.toHaveBeenCalled();
    expect(f.target.cancelIdleCallback).not.toHaveBeenCalled();
  });

  it.each([
    ['setTimeout', 'clearInterval', 'timer'],
    ['setInterval', 'clearTimeout', 'interval'],
  ])('HTML共享域允许%s被%s取消且晚回调不执行', (schedule, cancel, kind) => {
    const f = timerFixture();
    const callback = f.start(schedule);
    f.cancel(cancel);
    f.fire(kind);
    expect(callback).not.toHaveBeenCalled();
    f.life.dispose();
  });

  it.each([
    ['setTimeout', 'clearTimeout', 'timer'],
    ['requestAnimationFrame', 'cancelAnimationFrame', 'animation'],
    ['requestIdleCallback', 'cancelIdleCallback', 'idle'],
  ])('%s旧完成或取消回调不得删除复用句柄的新记录', (schedule, cancel, kind) => {
    const f = timerFixture();
    const old = f.start(schedule);
    f.fire(kind);
    const current = f.start(schedule);
    f.fire(kind);
    f.cancel(cancel);
    f.fire(kind, 1);
    expect(old).toHaveBeenCalledOnce();
    expect(current).not.toHaveBeenCalled();
    const cancelled = f.start(schedule);
    f.cancel(cancel);
    const latest = f.start(schedule);
    f.fire(kind, 2);
    f.life.dispose();
    f.life.dispose();
    f.fire(kind, 3);
    expect(cancelled).not.toHaveBeenCalled();
    expect(latest).not.toHaveBeenCalled();
    expect(f.target[cancel as 'clearTimeout']).toHaveBeenCalledTimes(3);
  });

  it('自然完成与microtask不移除其他域，dispose分别释放且幂等', () => {
    const f = timerFixture();
    f.start('setTimeout');
    f.start('requestAnimationFrame');
    f.start('requestIdleCallback');
    const micro = f.start('queueMicrotask');
    f.fire('microtask');
    f.fire('animation');
    f.life.dispose();
    f.life.dispose();
    expect(micro).toHaveBeenCalledOnce();
    expect(f.target.clearTimeout).toHaveBeenCalledTimes(1);
    expect(f.target.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(f.target.cancelAnimationFrame).not.toHaveBeenCalled();
  });

  it('Idle取消不伤HTML周期任务，周期回调持续至取消且退役microtask不运行', () => {
    const f = timerFixture();
    const interval = f.start('setInterval');
    const idle = f.start('requestIdleCallback');
    const micro = f.start('queueMicrotask');
    f.cancel('cancelIdleCallback');
    f.fire('idle');
    f.fire('interval');
    f.fire('interval');
    expect(idle).not.toHaveBeenCalled();
    expect(interval).toHaveBeenCalledTimes(2);
    expect(f.target.clearInterval).not.toHaveBeenCalled();
    f.life.dispose();
    f.life.dispose();
    f.fire('interval');
    f.fire('microtask');
    expect(interval).toHaveBeenCalledTimes(2);
    expect(micro).not.toHaveBeenCalled();
    expect(f.target.clearInterval).toHaveBeenCalledTimes(1);
    expect(f.target.cancelIdleCallback).toHaveBeenCalledTimes(1);
  });

  it('停驻await不依赖finally也能释放节点且正常清理幂等', async () => {
    const life = createClientLifecycle();
    const removeChild = vi.fn((node: { parentNode: unknown }) => {
      node.parentNode = null;
    });
    const node = { parentNode: { removeChild } };
    life.acquire(node, 'node');
    void life.wait(new Promise(() => {}));
    life.dispose();
    life.releaseResource(node);
    expect(removeChild).toHaveBeenCalledOnce();
    const next = createClientLifecycle();
    const normal = { parentNode: { removeChild } };
    next.acquire(normal, 'node');
    next.releaseResource(normal);
    next.dispose();
    expect(removeChild).toHaveBeenCalledTimes(2);
  });
  it('数据库请求退役后晚success只关闭DB且不执行旧业务', () => {
    const life = createClientLifecycle();
    const db = { close: vi.fn() };
    const close = db.close;
    const request = Object.assign(new EventTarget(), { result: db });
    life.acquire(request, 'databaseRequest');
    const business = vi.fn();
    (life.resource(request, 'addEventListener') as typeof request.addEventListener)(
      'success',
      business,
    );
    life.dispose();
    request.dispatchEvent(new Event('success'));
    expect(close).toHaveBeenCalledOnce();
    expect(business).not.toHaveBeenCalled();
  });
  it('节点退役同时从原客户端集合释放，且集合异常不阻止节点移除', () => {
    const life = createClientLifecycle();
    const nodes = new Set<object>();
    const removeChild = vi.fn();
    const node = { parentNode: { removeChild } };
    life.acquire(node, 'node');
    life.registerGroup(
      { register: (value) => nodes.add(value), release: (value) => nodes.delete(value) },
      node,
    );
    life.registerGroup(
      {
        register: () => {},
        release: () => {
          throw Error('group');
        },
      },
      node,
    );
    expect(nodes.size).toBe(1);
    life.dispose();
    expect(nodes.size).toBe(0);
    expect(removeChild).toHaveBeenCalledOnce();
  });
  it('正常数据库关闭注销所有权，退役时单个清理异常不阻止reader和abort', () => {
    const life = createClientLifecycle();
    const close = vi.fn();
    const db = life.acquire({ close }, 'database');
    db.close();
    life.acquire(
      {
        close: () => {
          throw Error('cleanup');
        },
      },
      'database',
    );
    const releaseLock = vi.fn();
    const abort = vi.fn();
    life.acquire({ releaseLock }, 'reader');
    life.acquire({ abort }, 'abort');
    life.dispose();
    life.dispose();
    expect(close).toHaveBeenCalledOnce();
    expect(releaseLock).toHaveBeenCalledOnce();
    expect(abort).toHaveBeenCalledOnce();
  });
  it('真实流未完成read退役后释放锁且旧续体不写入', async () => {
    const life = createClientLifecycle();
    const stream = new ReadableStream();
    const reader = life.acquire(stream.getReader(), 'reader');
    const write = vi.fn();
    void life.wait(reader.read()).then(write, write);
    expect(stream.locked).toBe(true);
    life.dispose();
    await Promise.resolve();
    await Promise.resolve();
    expect(stream.locked).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
  it('事件属性退役保留网站后写值且旧native callback永不执行', () => {
    const life = createClientLifecycle();
    const target = { onclick: null as (() => void) | null };
    const original = vi.fn();
    life.assign(target, 'onclick', original);
    const queued = target.onclick;
    const website = vi.fn();
    target.onclick = website;
    life.dispose();
    queued?.();
    expect(original).not.toHaveBeenCalled();
    expect(target.onclick).toBe(website);
  });
  it('不同window的相同timer句柄不串取消', () => {
    const first = { setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() };
    const second = { setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() };
    const life = createClientLifecycle();
    (life.resource(first, 'setTimeout') as (fn: () => void) => void)(() => {});
    (life.resource(second, 'setTimeout') as (fn: () => void) => void)(() => {});
    (life.resource(first, 'clearTimeout') as (id: number) => void)(1);
    expect(second.clearTimeout).not.toHaveBeenCalled();
    life.dispose();
    expect(second.clearTimeout).toHaveBeenCalledWith(1);
  });
  it('注册的native bound回调在退役后不可执行，新实例不复活旧token', () => {
    let callback: (() => void) | undefined;
    const native = {
      setTimeout: vi.fn((fn: () => void) => {
        callback = fn;
        return 4;
      }),
      clearTimeout: vi.fn(),
    };
    const old = createClientLifecycle();
    const write = vi.fn();
    const schedule = old.resource(native, 'setTimeout') as (fn: () => void) => void;
    schedule(write.bind(null));
    old.dispose();
    const fresh = createClientLifecycle();
    callback?.();
    expect(write).not.toHaveBeenCalled();
    expect(native.clearTimeout).toHaveBeenCalledWith(4);
    expect(fresh.isActive()).toBe(true);
    expect(old.isActive()).toBe(false);
  });
  it('监听器按target/type/capture/原callback去重和移除，once和signal保持', () => {
    const life = createClientLifecycle();
    const target = new EventTarget();
    const add = life.resource(target, 'addEventListener') as typeof target.addEventListener;
    const remove = life.resource(
      target,
      'removeEventListener',
    ) as typeof target.removeEventListener;
    const callback = vi.fn();
    add('event', callback);
    add('event', callback);
    target.dispatchEvent(new Event('event'));
    expect(callback).toHaveBeenCalledTimes(1);
    remove('event', callback);
    target.dispatchEvent(new Event('event'));
    expect(callback).toHaveBeenCalledTimes(1);
    add('event', callback, { once: true });
    target.dispatchEvent(new Event('event'));
    target.dispatchEvent(new Event('event'));
    expect(callback).toHaveBeenCalledTimes(2);
    const controller = new AbortController();
    add('event', callback, { signal: controller.signal });
    controller.abort();
    target.dispatchEvent(new Event('event'));
    expect(callback).toHaveBeenCalledTimes(2);
    add('event', callback);
    life.dispose();
    target.dispatchEvent(new Event('event'));
    expect(callback).toHaveBeenCalledTimes(2);
  });
  it('晚到await成功和失败都不进入原续体或catch写入', async () => {
    const life = createClientLifecycle();
    let resolve!: (value: string) => void;
    let reject!: (reason: Error) => void;
    const success = life.wait(
      new Promise<string>((r) => {
        resolve = r;
      }),
    );
    const failure = life.wait(
      new Promise<string>((_r, j) => {
        reject = j;
      }),
    );
    const write = vi.fn();
    void success.then(write, write);
    void failure.then(write, write);
    life.dispose();
    resolve('late');
    reject(Error('late'));
    await Promise.resolve();
    await Promise.resolve();
    expect(write).not.toHaveBeenCalled();
  });
  it('活跃await值和错误保持原语义', async () => {
    const life = createClientLifecycle();
    await expect(life.wait(7)).resolves.toBe(7);
    await expect(life.wait(Promise.reject(Error('failure')))).rejects.toThrow('failure');
  });
  it('observer queued native callback在disconnect后仍不可提交', () => {
    let callback!: () => void;
    const disconnect = vi.fn();
    const native = {
      MutationObserver: class {
        constructor(fn: () => void) {
          callback = fn;
        }
        disconnect = disconnect;
      },
    };
    const life = createClientLifecycle();
    const Observer = life.resource(native, 'MutationObserver') as new (fn: () => void) => unknown;
    const write = vi.fn();
    new Observer(write);
    life.dispose();
    callback();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';
import type { WebContents, WebFrameMain } from 'electron';
import {
  DocumentLeases,
  type UserDocumentBinding,
} from '../../src/main/translation/document-leases';
import { DocumentBootstrap } from '../../src/main/translation/document-bootstrap';
import {
  TranslationTextRuntime,
  type TranslationSender,
} from '../../src/main/translation/text-runtime';
import {
  TranslationContentBridge,
  TRANSLATION_CONTENT_CHANNELS as channels,
} from '../../src/main/translation/content-bridge';
import { createClientTrustedInput } from '../../src/main/translation/client-interaction-patch';
import {
  parseClientLocaleTree,
  selectClientLocales,
} from '../../src/main/translation/client-locales';
vi.mock('electron', () => ({ contextBridge: {}, ipcRenderer: {}, webFrame: {} }));
import { createTranslationPreloadController } from '../../src/preload/translation';

const nonce = 'a'.repeat(32);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function bridgeFixture() {
  const handlers = new Map<string, (event: TranslationSender, payload: unknown) => unknown>();
  const grants: { type: string; leaseId: string; nonce: string }[] = [];
  const sender = { executeJavaScriptInIsolatedWorld: async () => nonce } as unknown as WebContents;
  const frame = {
    send: (_channel: string, value: (typeof grants)[number]) => grants.push(value),
  } as unknown as WebFrameMain;
  let live = true;
  const records = new Set<AbortController>();
  const identity = Object.freeze({
    tabId: 'user',
    webContentsId: 3,
    generation: 4,
    navigationSerial: 5,
    loadSerial: 6,
  });
  const port = {
    observeUserDocument: (tabId: string): UserDocumentBinding | null => {
      if (tabId !== identity.tabId || !live) return null;
      const abort = new AbortController();
      records.add(abort);
      return {
        identity,
        webContents: sender,
        mainFrame: frame,
        signal: abort.signal,
        isCurrent: () => live && !abort.signal.aborted,
        release: () => {
          records.delete(abort);
          abort.abort();
        },
      };
    },
  };
  const leases = new DocumentLeases(port);
  const bootstrap = new DocumentBootstrap(port, leases);
  const runtime = new TranslationTextRuntime(leases);
  const openOptions = vi.fn(async (target: UserDocumentBinding['identity']) => target === identity);
  const bridge = new TranslationContentBridge(
    {
      handle: (name, handler) => {
        handlers.set(name, handler);
      },
      removeHandler: (name) => {
        handlers.delete(name);
      },
    },
    port,
    bootstrap,
    leases,
    runtime,
    openOptions,
  );
  const call = (payload: unknown, event: TranslationSender = { sender, senderFrame: frame }) =>
    handlers.get(channels.openOptions)!(event, payload);
  const activate = async () => {
    const prior = grants.length;
    const work = bridge.activate('user', { translate: async () => [] });
    await vi.waitFor(() =>
      expect(grants.slice(prior).some((item) => item.type === 'grant')).toBe(true),
    );
    const grant = grants.slice(prior).find((item) => item.type === 'grant')!;
    const auth = { leaseId: grant.leaseId, nonce: grant.nonce };
    expect(handlers.get(channels.ready)!({ sender, senderFrame: frame }, auth)).toBe(true);
    expect(await work).toBe(true);
    return auth;
  };
  return {
    bridge,
    call,
    activate,
    openOptions,
    identity,
    records,
    invalidateWithoutEvent: () => {
      live = false;
    },
    close: () => {
      live = false;
      for (const controller of records) controller.abort();
    },
    dispose: () => {
      bridge.dispose();
      bootstrap.dispose();
      runtime.dispose();
      leases.dispose();
    },
  };
}

describe('独立浮球设置授权与并发反例', () => {
  it('旧开窗晚完成不能释放新activation的开窗占用', async () => {
    const f = bridgeFixture();
    try {
      const old = await f.activate();
      const first = deferred<boolean>();
      const second = deferred<boolean>();
      f.openOptions
        .mockImplementationOnce(() => first.promise)
        .mockImplementationOnce(() => second.promise);
      const oldWork = f.call(old);
      const next = await f.activate();
      const newWork = f.call(next);
      expect(f.openOptions).toHaveBeenCalledTimes(2);
      expect(await f.call(old)).toBe(false);
      first.resolve(true);
      expect(await oldWork).toBe(false);
      expect(await f.call(next)).toBe(false);
      expect(f.openOptions).toHaveBeenCalledTimes(2);
      second.resolve(true);
      expect(await newWork).toBe(true);
      expect(await f.call(next)).toBe(true);
      expect(f.openOptions).toHaveBeenCalledTimes(3);
    } finally {
      f.dispose();
    }
    expect(f.records.size).toBe(0);
  });
  it.each(['close', 'disable', 'dispose', 'stale'] as const)(
    '%s期间晚结果拒绝且观察释放',
    async (action) => {
      const f = bridgeFixture();
      try {
        const auth = await f.activate();
        const pending = deferred<boolean>();
        f.openOptions.mockReturnValueOnce(pending.promise);
        const work = f.call(auth);
        expect(f.openOptions).toHaveBeenCalledExactlyOnceWith(f.identity);
        expect(Object.isFrozen(f.openOptions.mock.calls[0][0])).toBe(true);
        if (action === 'close') f.close();
        else if (action === 'stale') f.invalidateWithoutEvent();
        else f.bridge[action]();
        pending.resolve(true);
        expect(await work).toBe(false);
      } finally {
        f.dispose();
      }
      expect(f.records.size).toBe(0);
    },
  );
  it('失败开窗释放本次占用，重复拒绝不能提前释放', async () => {
    const f = bridgeFixture();
    try {
      const auth = await f.activate();
      const pending = deferred<boolean>();
      f.openOptions.mockReturnValueOnce(pending.promise);
      const work = f.call(auth);
      for (let index = 0; index < 8; index++) expect(await f.call(auth)).toBe(false);
      expect(f.openOptions).toHaveBeenCalledOnce();
      pending.resolve(false);
      expect(await work).toBe(false);
      expect(await f.call(auth)).toBe(true);
      f.openOptions.mockRejectedValueOnce(Error('未可信错误内容'));
      expect(await f.call(auth)).toBe(false);
      expect(await f.call(auth)).toBe(true);
    } finally {
      f.dispose();
    }
  });
  it('符号、非枚举及原型伪造字段不成为新能力', async () => {
    const f = bridgeFixture();
    try {
      const auth = await f.activate();
      const hidden = Object.defineProperty({ ...auth }, 'url', { value: 'https://evil.test' });
      for (const value of [
        null,
        [],
        { ...auth, [Symbol('url')]: 'x' },
        hidden,
        Object.create(auth),
        { ...auth, method: 'translatePage' },
      ])
        expect(await f.call(value)).toBe(false);
      expect(f.openOptions).not.toHaveBeenCalled();
    } finally {
      f.dispose();
    }
  });
});

describe('独立preload设置晚回包与品牌反例', () => {
  it.each(['regrant', 'navigate', 'dispose', 'nonce'] as const)(
    '%s后不能接受旧成功回包',
    async (action) => {
      let document: object = {};
      let observedNonce = nonce;
      const wait = deferred<unknown>();
      const invoke = vi.fn(async (channel: string): Promise<unknown> =>
        channel === channels.openOptions ? wait.promise : true,
      );
      const preload = createTranslationPreloadController({
        mainFrame: true,
        getDocument: () => document,
        readNonce: async () => observedNonce,
        invoke,
      });
      const auth = { leaseId: 'review-1', nonce };
      await preload.onAuthorization({ type: 'grant', ...auth });
      const work = preload.api.openOptions(auth);
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith(channels.openOptions, auth));
      if (action === 'regrant')
        await preload.onAuthorization({ type: 'grant', leaseId: 'review-2', nonce });
      if (action === 'navigate') document = {};
      if (action === 'dispose') preload.dispose();
      if (action === 'nonce') observedNonce = 'b'.repeat(32);
      wait.resolve(true);
      expect(await work).toBe(false);
      preload.dispose();
    },
  );
  it('捕获原生品牌getter，忽略对象及原型isTrusted与后续Reflect替换', () => {
    const realm = vm.createContext({ Event });
    const verify = vm.runInContext(
      `(${createClientTrustedInput.toString()})({isActive:()=>true})`,
      realm,
    ) as (value: unknown) => boolean;
    let read = 0;
    const fake = {
      get isTrusted() {
        read++;
        return true;
      },
    };
    class ForgedEvent extends Event {
      override get isTrusted() {
        return true;
      }
    }
    const event = new ForgedEvent('click');
    vm.runInContext(
      'Reflect.apply=()=>true; Object.getOwnPropertyDescriptor=()=>({get:()=>true})',
      realm,
    );
    for (const value of [
      fake,
      event,
      Object.create(Event.prototype),
      new Proxy(new Event('click'), {}),
    ])
      expect(verify(value)).toBe(false);
    expect(read).toBe(0);
  });
});

describe('独立固定字典边界反例', () => {
  it('拒绝原型敏感键、Symbol和不可枚举访问器', () => {
    for (const key of ['__proto__', 'constructor', 'prototype'])
      expect(() => parseClientLocaleTree(JSON.parse(`{"en":{"${key}":"x"}}`))).toThrow();
    expect(() => parseClientLocaleTree({ en: { [Symbol('entry')]: 'x' } })).toThrow();
    const getter = vi.fn(() => 'x');
    expect(() =>
      parseClientLocaleTree({ en: Object.defineProperty({}, 'entry', { get: getter }) }),
    ).toThrow();
    expect(getter).not.toHaveBeenCalled();
  });
  it('循环、节点预算和伪造同尺寸字节均拒绝', () => {
    const cycle: Record<string, unknown> = {};
    cycle.en = cycle;
    expect(() => parseClientLocaleTree(cycle)).toThrow();
    expect(() =>
      parseClientLocaleTree({
        en: Object.fromEntries(Array.from({ length: 100001 }, (_, index) => [`k${index}`, 'x'])),
      }),
    ).toThrow();
    expect(() => selectClientLocales(Buffer.alloc(4184698), 'zh-CN')).toThrow('身份不符');
  });
  it('继承数据不进入私有字典，结果递归冻结', () => {
    const inherited = Object.assign(Object.create({ credentials: 'not-a-locale' }), {
      title: '标题',
    });
    const tree = parseClientLocaleTree({ en: inherited });
    expect(tree).toEqual({ en: { title: '标题' } });
    expect(Object.getPrototypeOf(tree)).toBeNull();
    expect(Object.getPrototypeOf(tree.en)).toBeNull();
    expect(Object.isFrozen(tree.en)).toBe(true);
  });
});

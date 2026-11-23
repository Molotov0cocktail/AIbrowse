import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import {
  DocumentBootstrap,
  DOCUMENT_BOOTSTRAP_SCRIPT,
  TRANSLATION_WORLD_ID,
} from './document-bootstrap';
import { DocumentLeases, type UserDocumentBinding, type UserDocumentPort } from './document-leases';

const nonce = '1234567890abcdef1234567890abcdef';
function setup() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const execute = vi.fn(
    () =>
      new Promise<unknown>((yes, no) => {
        resolve = yes;
        reject = no;
      }),
  );
  const wc = { executeJavaScriptInIsolatedWorld: execute } as unknown as WebContents;
  const frame = {} as WebFrameMain;
  const controller = new AbortController();
  const identity = {
    tabId: 'user',
    webContentsId: 1,
    generation: 1,
    navigationSerial: 1,
    loadSerial: 1,
  };
  const bindings: UserDocumentBinding[] = [];
  const port: UserDocumentPort = {
    observeUserDocument: () => {
      const binding = {
        identity: { ...identity },
        webContents: wc,
        mainFrame: frame,
        signal: controller.signal,
        isCurrent: vi.fn(() => true),
        release: vi.fn(),
      };
      bindings.push(binding);
      return binding;
    },
  };
  const leases = new DocumentLeases(port);
  const bootstrap = new DocumentBootstrap(port, leases);
  return {
    bootstrap,
    leases,
    bindings,
    controller,
    execute,
    identity,
    port,
    resolve: (value: unknown) => resolve(value),
    reject: () => reject(new Error('private page body')),
  };
}
afterEach(() => vi.useRealTimers());
describe('可信文档bootstrap', () => {
  it('固定world脚本且同文档重新授权不重用challenge', async () => {
    const f = setup();
    const first = f.bootstrap.bootstrap('user');
    f.resolve(nonce);
    const one = await first;
    expect(one?.nonce).toBe(nonce);
    expect(f.execute).toHaveBeenCalledWith(TRANSLATION_WORLD_ID, [
      { code: DOCUMENT_BOOTSTRAP_SCRIPT },
    ]);
    const second = f.bootstrap.bootstrap('user');
    f.resolve(nonce);
    expect((await second)?.lease.id).not.toBe(one?.lease.id);
    expect(f.bindings[1].release).toHaveBeenCalledTimes(1);
    f.leases.dispose();
    f.bootstrap.dispose();
  });
  it('导航abort立即返回，晚结果不得取得租约', async () => {
    const f = setup();
    const acquire = vi.spyOn(f.leases, 'acquire');
    const pending = f.bootstrap.bootstrap('user');
    f.controller.abort();
    expect(await pending).toBeNull();
    f.resolve(nonce);
    await Promise.resolve();
    expect(acquire).not.toHaveBeenCalled();
    f.bootstrap.dispose();
  });
  it('执行后身份改变拒绝', async () => {
    const f = setup();
    const pending = f.bootstrap.bootstrap('user');
    Object.assign(f.bindings[1].identity, { generation: 2 });
    f.resolve(nonce);
    expect(await pending).toBeNull();
    f.bootstrap.dispose();
  });
  it('真实frame变化拒绝', async () => {
    const f = setup();
    const pending = f.bootstrap.bootstrap('user');
    Object.assign(f.bindings[1], { mainFrame: {} });
    f.resolve(nonce);
    expect(await pending).toBeNull();
    f.bootstrap.dispose();
  });
  it('前后观察身份不一致时不执行', async () => {
    const f = setup();
    const observe = f.port.observeUserDocument;
    let count = 0;
    f.port.observeUserDocument = (tab) => {
      const value = observe(tab);
      if (++count === 2 && value) Object.assign(value.identity, { loadSerial: 9 });
      return value;
    };
    expect(await f.bootstrap.bootstrap('user')).toBeNull();
    expect(f.execute).not.toHaveBeenCalled();
    f.bootstrap.dispose();
  });
  it('超时挂起计数跨实例保留直到平台settle', async () => {
    vi.useFakeTimers();
    const fixtures = Array.from({ length: 9 }, () => setup());
    const requests = fixtures.slice(0, 8).map((f) => f.bootstrap.bootstrap('user'));
    await vi.advanceTimersByTimeAsync(10000);
    expect(await Promise.all(requests)).toEqual(Array(8).fill(null));
    expect(await fixtures[8].bootstrap.bootstrap('user')).toBeNull();
    expect(fixtures[8].execute).not.toHaveBeenCalled();
    fixtures[0].resolve(nonce);
    await Promise.resolve();
    const allowed = fixtures[8].bootstrap.bootstrap('user');
    fixtures[8].resolve(nonce);
    expect(await allowed).not.toBeNull();
    for (const f of fixtures) {
      f.resolve(nonce);
      f.bootstrap.dispose();
      f.leases.dispose();
    }
    await Promise.resolve();
  });
  it('dispose释放观察但仍消费晚拒绝', async () => {
    const f = setup();
    const pending = f.bootstrap.bootstrap('user');
    f.bootstrap.dispose();
    expect(await pending).toBeNull();
    f.reject();
    await Promise.resolve();
    for (const binding of f.bindings) expect(binding.release).toHaveBeenCalledTimes(1);
    expect(await f.bootstrap.bootstrap('user')).toBeNull();
  });
  it('停用challenge取消未完成注入', async () => {
    const f = setup();
    const pending = f.bootstrap.bootstrap('user');
    f.leases.disable();
    expect(await pending).toBeNull();
    f.resolve(nonce);
    await Promise.resolve();
    f.bootstrap.dispose();
  });
  it('错误nonce和平台错误均不回显正文', async () => {
    const f = setup();
    const invalid = f.bootstrap.bootstrap('user');
    f.resolve('private page body');
    expect(await invalid).toBeNull();
    const failure = f.bootstrap.bootstrap('user');
    f.reject();
    expect(await failure).toBeNull();
    f.bootstrap.dispose();
  });
});

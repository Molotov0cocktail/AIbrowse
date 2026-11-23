import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { PageReader } from './page-reader';
vi.mock('../logger', () => ({ logDebug: vi.fn(), logWarn: vi.fn() }));
const nonce = 'a'.repeat(32);
const raw = {
  token: 'b'.repeat(32),
  snapshot: {
    ok: true,
    url: 'https://example.test/',
    title: '原题',
    readyState: 'complete',
    selection: '',
    visibleText: '原文',
    headings: [],
    links: [],
    buttons: [],
    inputs: [],
    tables: [],
    iframes: { total: 0, crossOrigin: 0 },
    truncated: [],
  },
};
class Contents extends EventEmitter {
  destroyed = false;
  isDestroyed = () => this.destroyed;
  isCrashed = () => false;
  isLoadingMainFrame = () => false;
  getURL = () => 'https://example.test/';
  getTitle = () => '不可信译文标题';
  close = () => {
    this.destroyed = true;
    this.emit('destroyed');
  };
  executeJavaScriptInIsolatedWorld = vi
    .fn<(world: number, scripts: { code: string }[]) => Promise<unknown>>()
    .mockResolvedValueOnce('epoch:1')
    .mockResolvedValueOnce({ nonce, entries: [] })
    .mockResolvedValue(raw);
  get wc() {
    return this as unknown as WebContents;
  }
}
describe('PageReader 翻译保护和生命周期', () => {
  it('旧世代不能移除新文档保护', async () => {
    const contents = new Contents();
    const reader = new PageReader();
    reader.registerTranslationProjection(contents.wc, {
      documentId: 2,
      nonce,
      isCurrent: () => true,
    });
    const stale = await reader.snapshot(contents.wc, 1);
    expect(stale.snapshot).toMatchObject({ title: '', meta: { degraded: 'main-process-only' } });
    expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
    expect(await reader.snapshot(contents.wc, 2)).toMatchObject({
      snapshot: { visibleText: '原文' },
    });
  });
  it('普通采集等待期间登记后，旧结果被废弃且不泄漏译文标题', async () => {
    const contents = new Contents();
    const reader = new PageReader();
    let resolve!: (value: unknown) => void;
    contents.executeJavaScriptInIsolatedWorld.mockReset().mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = reader.snapshot(contents.wc, 1);
    await vi.waitFor(() =>
      expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1),
    );
    reader.registerTranslationProjection(contents.wc, {
      documentId: 1,
      nonce,
      isCurrent: () => true,
    });
    resolve(raw);
    expect((await pending).snapshot).toMatchObject({
      title: '',
      meta: { degraded: 'main-process-only' },
    });
  });
  it('末段返回前撤销，丢弃已采集值并保留保护', async () => {
    const contents = new Contents();
    const reader = new PageReader();
    let resolve!: (value: unknown) => void;
    contents.executeJavaScriptInIsolatedWorld
      .mockReset()
      .mockResolvedValueOnce('epoch:1')
      .mockResolvedValueOnce({ nonce, entries: [] })
      .mockImplementation(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
    const cancel = reader.registerTranslationProjection(contents.wc, {
      documentId: 1,
      nonce,
      isCurrent: () => true,
    });
    const pending = reader.snapshot(contents.wc, 1);
    await vi.waitFor(() =>
      expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(3),
    );
    cancel();
    resolve(raw);
    expect((await pending).snapshot).toMatchObject({
      title: '',
      meta: { degraded: 'main-process-only' },
    });
    await reader.snapshot(contents.wc, 1);
    expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(3);
  });
  it('只执行固定三段world管线并采集原文', async () => {
    const contents = new Contents();
    const reader = new PageReader();
    reader.registerTranslationProjection(contents.wc, {
      documentId: 1,
      nonce,
      isCurrent: () => true,
    });
    expect(await reader.snapshot(contents.wc, 1)).toMatchObject({
      snapshot: { title: '原题', visibleText: '原文' },
    });
    expect(contents.executeJavaScriptInIsolatedWorld.mock.calls.map((call) => call[0])).toEqual([
      1001, 2417, 1001,
    ]);
  });
  it.each([
    null,
    { nonce: 'old', entries: [] },
    { nonce, entries: [{ path: [0], text: '原', mode: 'replacement' }] },
  ])('缺失或不可验证投影只返回URL', async (projection) => {
    const contents = new Contents();
    const reader = new PageReader();
    contents.executeJavaScriptInIsolatedWorld
      .mockReset()
      .mockResolvedValueOnce('epoch:1')
      .mockResolvedValueOnce(projection);
    reader.registerTranslationProjection(contents.wc, {
      documentId: 1,
      nonce,
      isCurrent: () => true,
    });
    const result = await reader.snapshot(contents.wc, 1);
    expect(result).toMatchObject({
      snapshot: { title: '', meta: { degraded: 'main-process-only' } },
      token: null,
    });
    expect(result.snapshot).not.toHaveProperty('visibleText');
    expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
  });
  it('取消保留保护，不重新采集译文；跨文档恢复正常管线', async () => {
    const contents = new Contents();
    const reader = new PageReader();
    const cancel = reader.registerTranslationProjection(contents.wc, {
      documentId: 1,
      nonce,
      isCurrent: () => true,
    });
    cancel();
    expect(await reader.snapshot(contents.wc, 1)).toMatchObject({
      snapshot: { title: '' },
    });
    expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
    contents.executeJavaScriptInIsolatedWorld.mockReset().mockResolvedValue(raw);
    await reader.snapshot(contents.wc, 2);
    expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1);
  });
  it('原生projection请求不settle仍由现有退出所有权安全回收', async () => {
    const contents = new Contents();
    const reader = new PageReader();
    contents.executeJavaScriptInIsolatedWorld
      .mockReset()
      .mockResolvedValueOnce('epoch:1')
      .mockImplementation(() => new Promise(() => {}));
    reader.registerTranslationProjection(contents.wc, {
      documentId: 1,
      nonce,
      isCurrent: () => true,
    });
    const pending = reader.snapshot(contents.wc, 1);
    await vi.waitFor(() =>
      expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2),
    );
    reader.beginSnapshotShutdown();
    await reader.stopSnapshotsForShutdown();
    expect(await pending).toMatchObject({ status: 'cancelled' });
    expect(contents.destroyed).toBe(true);
  });
});

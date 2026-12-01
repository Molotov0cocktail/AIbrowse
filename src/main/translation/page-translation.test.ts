import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { UserDocumentBinding } from './document-leases';
import { PageTranslation } from './page-translation';

const tabId = '00000000-0000-4000-8000-000000000001';
const address = 'https://example.com/article';
const paragraphs = [{ id: '1', text: 'Sample' }];

function fixture() {
  const document = new AbortController();
  const execute = vi.fn(async (code: string) => {
    if (code.includes('"kind":"capture"')) return { paragraphs, remaining: false };
    if (code.includes('"kind":"apply"')) return 1;
    if (code.includes('"kind":')) return 0;
    if (code.startsWith('(') && code.includes(' && (')) return true;
    return 'a'.repeat(32);
  });
  const contents = Object.assign(new EventEmitter(), {
    getURL: vi.fn(() => address),
    executeJavaScriptInIsolatedWorld: (_world: number, [{ code }]: [{ code: string }]) =>
      execute(code),
  });
  const binding = {
    identity: { tabId, webContentsId: 1, generation: 1, navigationSerial: 1, loadSerial: 1 },
    webContents: contents,
    signal: document.signal,
    isCurrent: () => !document.signal.aborted,
    release: () => document.abort(),
  } as unknown as UserDocumentBinding;
  const observeActiveUserDocument = vi.fn<() => UserDocumentBinding | null>(() => binding);
  const registerTranslationProjection = vi.fn(() => () => undefined);
  const translate = vi.fn(async () => [{ id: '1', text: '样本' }]);
  const confirm = vi.fn(async () => true);
  const resolve = vi.fn(async () => ({ translate }));
  const page = new PageTranslation({
    browser: {
      observeActiveUserDocument,
      registerTranslationProjection,
      getActiveUserWebContentsId: () => 1,
    },
    target: () => ({
      target: 'https://model.example/v1',
      model: 'model',
      isCurrent: () => true,
      resolve,
    }),
    confirm,
  });
  const run = () => page.run({ tabId, action: 'page' }, () => true);
  return {
    page,
    run,
    resolve,
    translate,
    confirm,
    observeActiveUserDocument,
    document,
    contents,
    registerTranslationProjection,
    execute,
  };
}

describe('普通页翻译权限与文档生命周期', () => {
  it('明确拒绝确认时不解析凭据或调用适配器', async () => {
    const f = fixture();
    f.confirm.mockResolvedValue(false);
    expect(await f.run()).toEqual({ status: 'cancelled' });
    expect(f.confirm).toHaveBeenCalledWith({
      origin: 'https://example.com',
      target: 'https://model.example/v1',
      model: 'model',
      selection: false,
      count: 1,
      characters: 6,
      remaining: false,
    });
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.registerTranslationProjection).not.toHaveBeenCalled();
  });

  it('非活动普通文档无法注入脚本或请求服务', async () => {
    const f = fixture();
    f.observeActiveUserDocument.mockReturnValue(null);
    expect(await f.run()).toEqual({ status: 'unavailable' });
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  });

  it('跨文档切换期间到达的服务结果无法提交', async () => {
    const f = fixture();
    let finish!: (value: { id: string; text: string }[]) => void;
    const response = new Promise<{ id: string; text: string }[]>((resolve) => {
      finish = resolve;
    });
    f.translate.mockReturnValueOnce(response);
    const result = f.run();
    await vi.waitFor(() => expect(f.translate).toHaveBeenCalledOnce());
    f.document.abort();
    finish([{ id: '1', text: '样本' }]);
    expect(await result).toEqual({ status: 'cancelled' });
    expect(f.registerTranslationProjection).not.toHaveBeenCalled();
  });

  it('原文投影先于 DOM 译文提交', async () => {
    const f = fixture();
    expect(await f.run()).toEqual({ status: 'ok', count: 1, remaining: false });
    const apply = f.execute.mock.calls.findIndex(([code]) => code.includes('"kind":"apply"'));
    expect(apply).toBeGreaterThan(-1);
    expect(f.registerTranslationProjection.mock.invocationCallOrder[0]).toBeLessThan(
      f.execute.mock.invocationCallOrder[apply],
    );
  });

  it('主界面退役仅中止请求，重建界面后仍可还原及翻译同页', async () => {
    const f = fixture();
    expect(await f.run()).toMatchObject({ status: 'ok' });
    f.page.interruptUiRequests();
    expect(f.document.signal.aborted).toBe(false);
    expect(await f.page.run({ tabId, action: 'restore' }, () => true)).toMatchObject({
      status: 'ok',
    });
    expect(await f.run()).toMatchObject({ status: 'ok' });
    expect(f.registerTranslationProjection).toHaveBeenCalledOnce();
  });
});

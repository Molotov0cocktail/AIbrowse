import { expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({ fromWebContents: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: native }));
import { TranslationUiAuthority, TranslationUiHost, type UiWindowRecord } from './ui-host';
import { BYOK_ROUTE } from './ui-byok';
function fixture() {
  const window = { isDestroyed: vi.fn(() => false), hide: vi.fn(), show: vi.fn(), focus: vi.fn() };
  native.fromWebContents.mockReturnValue(window);
  const open = vi.fn();
  const host = new TranslationUiHost(
    { handle: vi.fn(), removeHandler: vi.fn() },
    new Map(),
    '',
    { read: vi.fn(), save: vi.fn() },
    undefined,
    undefined,
    undefined,
    { hasKey: async () => true, open },
  );
  const windows = Reflect.get(host, 'windows') as Set<typeof window>;
  windows.add(window);
  const authority = Reflect.get(host, 'authority') as TranslationUiAuthority;
  const frame = { url: BYOK_ROUTE },
    wc = { id: 72, mainFrame: frame };
  const controller = new AbortController();
  authority.add({
    kind: 'options',
    webContents: wc,
    binding: { signal: controller.signal, isCurrent: () => true },
  } as unknown as UiWindowRecord);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  return {
    host,
    authority,
    window,
    frame,
    controller,
    open,
    invoke: () => authority.handle(event, { method: 'byokOpen', data: {} }),
  };
}
it('隐藏原窗口、打开第一方并只恢复一次有效原窗口', async () => {
  const f = fixture();
  await f.invoke();
  expect(f.window.hide).toHaveBeenCalledOnce();
  expect(f.open).toHaveBeenCalledOnce();
  expect(f.host.returnFromByok()).toBe(true);
  expect(f.host.returnFromByok()).toBe(false);
  expect(f.window.show).toHaveBeenCalledOnce();
});
it.each(['closed', 'route', 'abort', 'epoch', 'remove'] as const)(
  '返回不得复活失效窗口：%s',
  async (mode) => {
    const f = fixture();
    await f.invoke();
    if (mode === 'closed') f.window.isDestroyed.mockReturnValue(true);
    if (mode === 'route') f.frame.url += '/other';
    if (mode === 'abort') f.controller.abort();
    if (mode === 'epoch') f.authority.invalidate(72);
    if (mode === 'remove') f.authority.remove(72);
    expect(f.host.returnFromByok()).toBe(false);
    expect(f.window.show).not.toHaveBeenCalled();
  },
);
it('第一方启动抛异常恢复有效原窗口，不假报打开成功', async () => {
  const f = fixture();
  f.open.mockImplementation(() => {
    throw Error('fixture');
  });
  await expect(f.invoke()).rejects.toThrow();
  expect(f.window.show).toHaveBeenCalledOnce();
  expect(f.host.returnFromByok()).toBe(false);
});

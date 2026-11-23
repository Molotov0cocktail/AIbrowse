import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({}));
import { TranslationUiAuthority, type UiWindowRecord } from './ui-host';
import { BYOK_ROUTE } from './ui-byok';
import { createTranslationUiFacade } from './ui-facade';
it('原world没有打开凭据入口的方法，公共gesture不能绕过', async () => {
  const command = vi.fn();
  const facade = createTranslationUiFacade({
    kind: 'options',
    read: vi.fn(),
    save: vi.fn(),
    command,
    hasGesture: () => true,
    report: vi.fn(),
  });
  await expect(
    facade.browser.runtime.sendMessage({ payload: { method: 'byokOpen', data: {} } }),
  ).rejects.toThrow();
  expect(command).not.toHaveBeenCalled();
});
function fixture() {
  const frame = { url: BYOK_ROUTE },
    wc = { id: 71, mainFrame: frame };
  const abort = new AbortController();
  const record = {
    kind: 'options',
    webContents: wc,
    binding: { signal: abort.signal, isCurrent: () => true },
  } as unknown as UiWindowRecord;
  const host = { hasKey: vi.fn(async () => true), open: vi.fn(), openRecord: vi.fn(() => true) };
  const authority = new TranslationUiAuthority(
    { read: vi.fn(), save: vi.fn() },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    host,
  );
  authority.add(record);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  const call = (method = 'byokState', data: unknown = {}) =>
    authority.handle(event, { method, data });
  return { authority, host, record, event, frame, abort, call };
}
it('凭据只投影hasKey，固定动作无目标或秘密payload', async () => {
  const f = fixture();
  expect(await f.call()).toEqual({ hasKey: true });
  expect(await f.call('byokOpen')).toBe(true);
  expect(f.host.openRecord).toHaveBeenCalledOnce();
  for (const data of [
    { apiKey: 'synthetic-secret' },
    { providerId: 'openai-compatible' },
    { url: 'https://evil.test' },
    { headers: {} },
  ])
    await expect(f.call('byokOpen', data)).rejects.toThrow();
  expect(f.host.openRecord).toHaveBeenCalledOnce();
});
it.each(['route', 'frame', 'kind', 'abort', 'remove'] as const)(
  '拒绝错误或退役入口：%s',
  async (mode) => {
    const f = fixture();
    if (mode === 'route') f.frame.url += '/extra';
    if (mode === 'frame') Object.defineProperty(f.event, 'senderFrame', { value: {} });
    if (mode === 'kind') f.record.kind = 'popup';
    if (mode === 'abort') f.abort.abort();
    if (mode === 'remove') f.authority.remove(71);
    await expect(f.call()).rejects.toThrow();
    await expect(f.call('byokOpen')).rejects.toThrow();
    expect(f.host.hasKey).not.toHaveBeenCalled();
    expect(f.host.openRecord).not.toHaveBeenCalled();
  },
);
it.each(['route', 'abort', 'remove', 'epoch'] as const)('异步读取后重新验证：%s', async (mode) => {
  const f = fixture();
  let release!: (value: boolean) => void;
  f.host.hasKey.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        release = resolve;
      }),
  );
  const pending = f.call();
  if (mode === 'route') f.frame.url += '/other';
  if (mode === 'abort') f.abort.abort();
  if (mode === 'remove') f.authority.remove(71);
  if (mode === 'epoch') f.authority.invalidate(71);
  release(true);
  await expect(pending).rejects.toThrow();
});

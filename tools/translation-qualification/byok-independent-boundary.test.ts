import { expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({ fromWebContents: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: native }));
import {
  TranslationUiAuthority,
  TranslationUiHost,
  type UiWindowRecord,
} from '../../src/main/translation/ui-host';
import { BYOK_ROUTE, parseByokState } from '../../src/main/translation/ui-byok';
import { createTranslationUiFacade } from '../../src/main/translation/ui-facade';
import { createTranslationUiPreloadPort } from '../../src/preload/translation-ui';
import { validateCoreIpcPayload } from '../../src/main/security/core-ipc-payload';
import { IPC } from '../../src/shared/types/ipc';

function fixture() {
  const window = { isDestroyed: () => false, hide: vi.fn(), show: vi.fn(), focus: vi.fn() };
  native.fromWebContents.mockReturnValue(window);
  const hasKey = vi.fn(async () => true),
    open = vi.fn();
  const host = new TranslationUiHost(
    { handle: vi.fn(), removeHandler: vi.fn() },
    new Map(),
    '',
    { read: vi.fn(), save: vi.fn() },
    undefined,
    undefined,
    undefined,
    { hasKey, open },
  );
  (Reflect.get(host, 'windows') as Set<typeof window>).add(window);
  const authority = Reflect.get(host, 'authority') as TranslationUiAuthority;
  const frame = { url: BYOK_ROUTE },
    wc = { id: 901, mainFrame: frame };
  const binding = { signal: new AbortController().signal, isCurrent: vi.fn(() => true) };
  const record = { kind: 'options', webContents: wc, binding } as unknown as UiWindowRecord;
  authority.add(record);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  return {
    host,
    authority,
    frame,
    wc,
    binding,
    record,
    event,
    window,
    hasKey,
    open,
    call: (method = 'byokState', data: unknown = {}) => authority.handle(event, { method, data }),
  };
}

it.each(['route-aba', 'new-frame', 'new-record', 'target-retired'] as const)(
  '延迟hasKey不跨越%s',
  async (mode) => {
    const f = fixture();
    let release!: (value: boolean) => void;
    f.hasKey.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    const pending = f.call();
    if (mode === 'route-aba') {
      f.frame.url += '/other';
      f.authority.invalidate(f.wc.id, true);
      f.frame.url = BYOK_ROUTE;
      f.authority.invalidate(f.wc.id, true);
    }
    if (mode === 'new-frame') f.wc.mainFrame = { url: BYOK_ROUTE };
    if (mode === 'new-record') f.authority.add({ ...f.record });
    if (mode === 'target-retired') f.binding.isCurrent.mockReturnValue(false);
    release(true);
    await expect(pending).rejects.toThrow();
  },
);

it.each(['route-aba', 'new-frame', 'new-record', 'target-retired'] as const)(
  '返回不跨越%s',
  async (mode) => {
    const f = fixture();
    await f.call('byokOpen');
    if (mode === 'route-aba') {
      f.frame.url += '/other';
      f.authority.invalidate(f.wc.id, true);
      f.frame.url = BYOK_ROUTE;
      f.authority.invalidate(f.wc.id, true);
    }
    if (mode === 'new-frame') f.wc.mainFrame = { url: BYOK_ROUTE };
    if (mode === 'new-record') f.authority.add({ ...f.record });
    if (mode === 'target-retired') f.binding.isCurrent.mockReturnValue(false);
    expect(f.host.returnFromByok()).toBe(false);
    expect(f.window.show).not.toHaveBeenCalled();
  },
);

it('重复打开不覆盖有效返回者，返回成功后才可再次打开', async () => {
  const f = fixture();
  await f.call('byokOpen');
  await expect(f.call('byokOpen')).rejects.toThrow();
  expect(f.open).toHaveBeenCalledOnce();
  expect(f.host.returnFromByok()).toBe(true);
  await f.call('byokOpen');
  expect(f.open).toHaveBeenCalledTimes(2);
});

it('相同数值id不等于原sender对象', async () => {
  const f = fixture();
  await expect(
    f.authority.handle(
      { ...f.event, sender: { ...f.wc } as unknown as typeof f.event.sender },
      { method: 'byokOpen', data: {} },
    ),
  ).rejects.toThrow();
  expect(f.open).not.toHaveBeenCalled();
});

it('公有facade无法由普通消息、tabs消息或storage借道打开密钥设置', async () => {
  const command = vi.fn(),
    save = vi.fn();
  const facade = createTranslationUiFacade({
    kind: 'options',
    read: vi.fn(),
    save,
    command,
    hasGesture: () => true,
    report: vi.fn(),
  });
  for (const name of ['byokOpen', 'openRecord', 'returnFromByok']) {
    await expect(
      facade.browser.runtime.sendMessage({ payload: { method: name, data: {} } }),
    ).rejects.toThrow();
    await expect(facade.browser.tabs.sendMessage(1, { method: name, data: {} })).rejects.toThrow();
  }
  await expect(
    facade.browser.storage.local.set({ apiKey: 'synthetic-private-value' }),
  ).rejects.toThrow();
  expect(command).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it('投影不接受getter秘密或额外字段，preload退役后拒绝迟到回复', async () => {
  const getter = vi.fn(() => true);
  expect(parseByokState(Object.defineProperty({}, 'hasKey', { get: getter }))).toBeNull();
  expect(getter).not.toHaveBeenCalled();
  let release!: (value: unknown) => void;
  const port = createTranslationUiPreloadPort(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    undefined,
    'options',
  );
  const pending = port.byokState();
  port.dispose();
  release({ ok: true, data: { hasKey: true } });
  await expect(pending).rejects.toThrow();
  const injected = createTranslationUiPreloadPort(
    async () => ({ ok: true, data: { hasKey: true, apiKey: 'synthetic-private-value' } }),
    undefined,
    'options',
  );
  await expect(injected.byokState()).rejects.toThrow();
});

it('第一方return空载荷契约拒绝目标、秘密和空对象', () => {
  expect(validateCoreIpcPayload(IPC.TranslationByokReturn, undefined)).toBe(true);
  for (const value of [{}, null, { id: 901 }, { apiKey: 'synthetic-private-value' }])
    expect(validateCoreIpcPayload(IPC.TranslationByokReturn, value)).toBe(false);
});

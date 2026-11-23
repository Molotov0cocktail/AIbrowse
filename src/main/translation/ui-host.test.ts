import { describe, it, expect, vi } from 'vitest';
vi.mock('electron', () => ({}));
import { TranslationUiAuthority, type UiWindowRecord } from './ui-host';
import { translationUiResourceName } from './ui-assets';
function fixture(onSettingsChanged?: () => void) {
  const frame = { url: 'aibrowse-translation-ui://client/popup.html' };
  const wc = { id: 55, mainFrame: frame };
  const controller = new AbortController();
  const store = { read: vi.fn(() => ({ revision: 0 })), save: vi.fn(() => ({ revision: 1 })) };
  const command = vi.fn(async () => true);
  const glossary = {
    list: vi.fn(() => []),
    get: vi.fn(() => null),
    save: vi.fn(),
    delete: vi.fn(),
  };
  const binding = {
    signal: controller.signal,
    isCurrent: () => true,
    identity: { tabId: 'frozen' },
    webContents: { id: 2, getURL: () => 'https://example.com', getTitle: () => 'fixture' },
  };
  const record = {
    webContents: wc,
    binding,
    command,
    kind: 'popup',
    gestureUntil: -1,
  } as unknown as UiWindowRecord;
  let now = 0;
  const authority = new TranslationUiAuthority(
    store as unknown as ConstructorParameters<typeof TranslationUiAuthority>[0],
    () => now,
    glossary,
    undefined,
    onSettingsChanged,
  );
  authority.add(record);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  const call = (method: string, data: unknown = {}) => authority.handle(event, { method, data });
  return {
    authority,
    event,
    frame,
    wc,
    store,
    command,
    glossary,
    controller,
    record,
    call,
    tick: () => {
      now += 2000;
    },
  };
}
describe('原UI授权边界', () => {
  it('提交成功后通知原模块刷新，拒绝与CAS失败不触发，刷新失败不伪称保存未执行', async () => {
    const changed = vi.fn();
    const f = fixture(changed);
    await expect(f.call('save', { revision: 0, values: {} })).rejects.toThrow();
    expect(changed).not.toHaveBeenCalled();
    await f.call('gesture');
    expect(await f.call('save', { revision: 0, values: {} })).toEqual({ revision: 1 });
    expect(changed).toHaveBeenCalledOnce();
    f.store.save.mockImplementationOnce(() => {
      throw Error('CAS conflict');
    });
    await expect(f.call('save', { revision: 0, values: {} })).rejects.toThrow();
    expect(changed).toHaveBeenCalledOnce();
    changed.mockImplementationOnce(() => {
      throw Error('refresh failed');
    });
    expect(await f.call('save', { revision: 1, values: {} })).toEqual({ revision: 1 });
    expect(changed).toHaveBeenCalledTimes(2);
  });
  it('术语先过精确sender/冻结目标门，再过路由/gesture门', async () => {
    const f = fixture();
    expect(await f.call('glossary', { name: 'queryAllTermsMeta', data: {} })).toEqual([]);
    await f.call('gesture');
    await expect(f.call('glossary', { name: 'saveTermsIfCurrent', data: {} })).rejects.toThrow();
    f.record.kind = 'options';
    f.frame.url = 'aibrowse-translation-ui://client/options.html#terms';
    await f.call('glossary', { name: 'queryTerms', data: 'custom-a' });
    f.tick();
    await expect(f.call('glossary', { name: 'saveTermsIfCurrent', data: {} })).rejects.toThrow();
    f.controller.abort();
    await expect(f.call('glossary', { name: 'queryAllTermsMeta', data: {} })).rejects.toThrow();
    expect(f.glossary.list).toHaveBeenCalledOnce();
    expect(f.glossary.get).toHaveBeenCalledOnce();
    expect(f.glossary.save).not.toHaveBeenCalled();
  });
  it('设置齿轮只在gesture调用固定冻结identity回调，不传URL或复用binding', async () => {
    const f = fixture();
    const open = vi.fn(async () => {});
    f.record.openOptions = open;
    await expect(f.call('command', { name: 'openOptions', data: {} })).rejects.toThrow();
    await f.call('gesture');
    await f.call('command', { name: 'openOptions', data: {} });
    expect(open).toHaveBeenCalledWith({ tabId: 'frozen' });
    await expect(
      f.call('command', { name: 'openOptions', data: { url: 'https://evil' } }),
    ).rejects.toThrow();
    expect(open).toHaveBeenCalledOnce();
  });
  it('原options同文档hash路由仍可保存，query仍拒绝', async () => {
    const f = fixture();
    f.record.kind = 'options';
    f.frame.url = 'aibrowse-translation-ui://client/options.html#general';
    await f.call('gesture');
    await f.call('save', { revision: 0, values: {} });
    expect(f.store.save).toHaveBeenCalledOnce();
    f.frame.url = 'aibrowse-translation-ui://client/options.html?other';
    await expect(f.call('read')).rejects.toThrow();
  });
  it('精确sender/frame/origin与冻结目标', async () => {
    const f = fixture();
    expect(await f.call('read')).toMatchObject({ target: { id: 2 } });
    for (const event of [
      { ...f.event, sender: { ...f.wc } },
      { ...f.event, senderFrame: { ...f.frame } },
    ])
      await expect(
        f.authority.handle(event as typeof f.event, { method: 'read', data: {} }),
      ).rejects.toThrow();
    f.frame.url = 'https://evil';
    await expect(f.call('read')).rejects.toThrow();
  });
  it('无gesture/过期/导航不执行；固定命令无任意RPC', async () => {
    const f = fixture();
    const cmd = { name: 'translatePage', data: {} };
    await expect(f.call('command', cmd)).rejects.toThrow();
    await f.call('gesture');
    await f.call('command', cmd);
    expect(f.command).toHaveBeenCalledWith({ tabId: 'frozen' }, 'translatePage', {});
    await expect(f.call('command', { name: 'fetch', data: {} })).rejects.toThrow();
    await expect(
      f.call('command', { name: 'translatePage', data: { url: 'x' } }),
    ).rejects.toThrow();
    f.tick();
    await expect(f.call('command', cmd)).rejects.toThrow();
    f.controller.abort();
    await expect(f.call('read')).rejects.toThrow();
  });
  it('async晚结果不跨目标存活', async () => {
    const f = fixture();
    let resolve!: (value: boolean) => void;
    f.command.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const p = f.call('command', { name: 'getPageStatus', data: {} });
    f.controller.abort();
    resolve(true);
    await expect(p).rejects.toThrow();
  });
  it('资源拒绝任意URL、编码、路径、query', () => {
    expect(translationUiResourceName('aibrowse-translation-ui://client/popup.html')).toBe(
      'popup.html',
    );
    for (const url of [
      'file:///popup.html',
      'https://client/popup.html',
      'aibrowse-translation-ui://client/a/../popup.html',
      'aibrowse-translation-ui://client/%70opup.html',
      'aibrowse-translation-ui://client/popup.html?x',
      'aibrowse-translation-ui://client/private.txt',
    ])
      expect(translationUiResourceName(url)).toBeNull();
  });
});
it('按完整identity关闭owned侧栏，pending可关且不会关闭其它世代', async () => {
  const { TranslationUiHost } = await import('./ui-host');
  const identity = {
    tabId: 'target',
    webContentsId: 7,
    generation: 1,
    navigationSerial: 2,
    loadSerial: 3,
  };
  const life = new AbortController();
  const close = vi.fn(() => true);
  const record = {
    webContents: { isDestroyed: () => false },
    binding: { identity, signal: life.signal, isCurrent: () => true },
  };
  const host = Object.create(TranslationUiHost.prototype) as InstanceType<typeof TranslationUiHost>;
  Object.assign(host, {
    panelRecord: record,
    panelReady: { ready: false },
    panelDock: { state: () => ({ token: 'owned' }), close },
  });
  for (const key of ['webContentsId', 'generation', 'navigationSerial', 'loadSerial'] as const) {
    expect(host.closePanelFor({ ...identity, [key]: identity[key] + 1 })).toBe(false);
  }
  expect(host.closePanelFor({ ...identity, tabId: 'other' })).toBe(false);
  expect(close).not.toHaveBeenCalled();
  expect(host.closePanelFor(identity)).toBe(true);
  expect(close).toHaveBeenCalledWith({ token: 'owned' });
  life.abort();
  expect(host.closePanelFor(identity)).toBe(false);
  Object.assign(host, { panelRecord: null });
  expect(host.closePanelFor(identity)).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

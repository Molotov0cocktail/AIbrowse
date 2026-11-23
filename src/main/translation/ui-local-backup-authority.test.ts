import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({}));
import { TranslationAtomicStateStore } from './atomic-state-store';
import { createAtomicClientStores } from './atomic-client-stores';
import { LocalBackupService } from './local-backup-service';
import { exportLocalBackup } from './local-backup-schema';
import { TranslationUiAuthority, type UiWindowRecord } from './ui-host';
import { createTranslationUiFacade } from './ui-facade';
import type { TranslationClientSettings } from './client-settings';

const initial: TranslationClientSettings = {
  service: 'google',
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual',
  translationPosition: 'after',
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
const roots: string[] = [],
  services: LocalBackupService[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
  for (const root of roots.splice(0)) {
    const resolved = fs.realpathSync(root);
    if (
      path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) ||
      !path.basename(resolved).startsWith('aibrowse-backup-authority-')
    )
      throw Error('清理路径越界');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-backup-authority-'));
  roots.push(root);
  const atomic = new TranslationAtomicStateStore(path.join(root, 'translation'), initial);
  const stores = createAtomicClientStores(atomic, () => {});
  const file = path.join(root, 'import.json');
  fs.writeFileSync(
    file,
    exportLocalBackup({ ...initial, targetLanguage: 'ja' }, null, '2026-11-08T00:00:00.000Z'),
  );
  const chooseImport = vi.fn(async (key: object): Promise<string | null> => {
    if (!key) throw Error('窗口未授权');
    return file;
  });
  const service = new LocalBackupService({
    atomic,
    initialSettings: initial,
    chooseImport,
    chooseExport: async () => path.join(root, 'output.json'),
  });
  services.push(service);
  const changed = vi.fn();
  let now = 0;
  const authority = new TranslationUiAuthority(
    stores.settings,
    () => now,
    stores.glossary,
    undefined,
    changed,
    service,
  );
  const frame = { url: 'aibrowse-translation-ui://client/options.html#import_export' };
  const wc = { id: 9, mainFrame: frame };
  const abort = new AbortController();
  const record = {
    webContents: wc,
    kind: 'options',
    binding: { signal: abort.signal, isCurrent: () => true },
    gestureUntil: -1,
    command: vi.fn(),
  } as unknown as UiWindowRecord;
  authority.add(record);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  const call = (method: string, data: unknown = {}) => authority.handle(event, { method, data });
  return {
    root,
    atomic,
    stores,
    chooseImport,
    service,
    changed,
    authority,
    frame,
    wc,
    abort,
    record,
    event,
    call,
    tick: () => {
      now += 2000;
    },
  };
}
it('精确原options路由和手势授权；只读当前设置不含服务注册表', async () => {
  const f = fixture();
  expect(await f.call('localBackup', { action: 'current' })).toEqual({
    status: 'current',
    settings: initial,
  });
  await expect(
    f.call('localBackup', { action: 'prepareImport', includeTerms: false }),
  ).rejects.toThrow();
  await f.call('gesture');
  for (const route of ['#terms', '#services', '#import_export?x=1', '#download_config']) {
    f.frame.url = 'aibrowse-translation-ui://client/options.html' + route;
    await expect(f.call('localBackup', { action: 'current' })).rejects.toThrow();
  }
  f.frame.url = 'aibrowse-translation-ui://client/options.html#import_export';
  f.record.kind = 'popup';
  await expect(f.call('localBackup', { action: 'current' })).rejects.toThrow();
  expect(f.chooseImport).not.toHaveBeenCalled();
});
it('实际authority→service→原子核一次提交；真实成功通知与旧界面快照失效', async () => {
  const f = fixture();
  const facade = createTranslationUiFacade({
    kind: 'options',
    read: async () => ({
      settings: f.stores.settings.read(),
      target: { id: 3, url: 'https://example.test/', title: '合成' },
    }),
    save: async () => {
      throw Error();
    },
    command: async () => true,
    hasGesture: () => true,
    report: () => {},
    localBackup: async (request) =>
      (await f.call('localBackup', request)) as Awaited<ReturnType<LocalBackupService['handle']>>,
  });
  const send = (data: unknown) =>
    facade.browser.runtime.sendMessage({ payload: { method: 'localBackup', data } });
  const before = await facade.browser.runtime.sendMessage({ payload: { method: 'getUserConfig' } });
  expect(JSON.stringify(before)).toContain('zh-CN');
  await f.call('gesture');
  const prepared = await send({ action: 'prepareImport', includeTerms: false });
  const data = (prepared as { data: { status: string; planId: string } }).data;
  expect(data.status).toBe('prepared');
  const dialogKey = f.chooseImport.mock.calls[0]![0];
  expect(f.authority.backupOwner(dialogKey)).toBe(f.wc);
  expect(
    await send({ action: 'commit', planId: data.planId, choice: 'remoteOverrideLocal' }),
  ).toMatchObject({ ok: true, data: { status: 'committed' } });
  expect(f.stores.settings.read().values.targetLanguage).toBe('ja');
  expect(f.changed).toHaveBeenCalledOnce();
  const after = await facade.browser.runtime.sendMessage({ payload: { method: 'getUserConfig' } });
  expect((after as { data: { targetLanguage: string } }).data.targetLanguage).toBe('ja');
});
it.each(['route-aba', 'frame', 'close', 'abort'] as const)(
  '文件选择器等待期间%s撤销，晚结果零提交',
  async (kind) => {
    const f = fixture();
    let finish!: (value: string) => void;
    f.chooseImport.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await f.call('gesture');
    const pending = f.call('localBackup', { action: 'prepareImport', includeTerms: true });
    if (kind === 'route-aba') {
      f.frame.url = 'aibrowse-translation-ui://client/options.html#general';
      f.authority.invalidate(f.wc.id, true);
      f.frame.url = 'aibrowse-translation-ui://client/options.html#import_export';
    }
    if (kind === 'frame') f.wc.mainFrame = { ...f.frame };
    if (kind === 'close') f.authority.remove(f.wc.id);
    if (kind === 'abort') f.abort.abort();
    finish(path.join(f.root, 'import.json'));
    await expect(pending).rejects.toThrow();
    expect(f.atomic.readPair().generation).toBe(1);
    expect(f.changed).not.toHaveBeenCalled();
  },
);
it('旧plan在导航后不可复用；读取/取消不续命提交手势', async () => {
  const f = fixture();
  await f.call('gesture');
  const prepared = (await f.call('localBackup', {
    action: 'prepareImport',
    includeTerms: false,
  })) as { planId: string };
  f.tick();
  await f.call('localBackup', { action: 'current' });
  await expect(
    f.call('localBackup', {
      action: 'commit',
      planId: prepared.planId,
      choice: 'remoteOverrideLocal',
    }),
  ).rejects.toThrow();
  f.authority.invalidate(f.wc.id, true);
  await f.call('gesture');
  expect(
    await f.call('localBackup', {
      action: 'commit',
      planId: prepared.planId,
      choice: 'remoteOverrideLocal',
    }),
  ).toMatchObject({ status: 'error' });
  expect(f.atomic.readPair().generation).toBe(1);
});
it('备份提交后的只读刷新失败不能撤销真实成功回执', async () => {
  const read = vi.fn().mockRejectedValue(Error('合成读取故障'));
  const operationId = '1:00000000-0000-4000-8000-000000000001';
  const facade = createTranslationUiFacade({
    kind: 'options',
    read,
    save: async () => {
      throw Error();
    },
    command: async () => true,
    hasGesture: () => true,
    report: () => {},
    localBackup: async () => ({ status: 'committed', operationId }),
  });
  expect(
    await facade.browser.runtime.sendMessage({
      payload: { method: 'localBackup', data: { action: 'commit' } },
    }),
  ).toEqual({ ok: true, data: { status: 'committed', operationId } });
});

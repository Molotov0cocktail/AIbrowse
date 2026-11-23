import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({}));
import { TranslationAtomicStateStore } from '../../src/main/translation/atomic-state-store';
import { createAtomicClientStores } from '../../src/main/translation/atomic-client-stores';
import { LocalBackupService } from '../../src/main/translation/local-backup-service';
import { TranslationUiAuthority, type UiWindowRecord } from '../../src/main/translation/ui-host';
import {
  createTranslationUiFacade,
  type TranslationUiSnapshot,
} from '../../src/main/translation/ui-facade';
import { patchGlossaryFileUi } from '../../src/main/translation/ui-glossary-file-patch';
import { patchLocalBackupUi } from '../../src/main/translation/ui-local-backup-patch';
import type { TranslationClientSettings } from '../../src/main/translation/client-settings';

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
const roots: string[] = [];
const disposables: LocalBackupService[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-backup-ui-independent-'));
  roots.push(root);
  const atomic = new TranslationAtomicStateStore(root, initial);
  const stores = createAtomicClientStores(atomic, () => {});
  const service = new LocalBackupService({
    atomic,
    initialSettings: initial,
    chooseImport: async () => null,
    chooseExport: async () => null,
  });
  disposables.push(service);
  const authority = new TranslationUiAuthority(
    stores.settings,
    () => 100,
    stores.glossary,
    undefined,
    undefined,
    service,
  );
  const frame = { url: 'aibrowse-translation-ui://client/options.html#import_export' };
  const wc = { id: 77, mainFrame: frame };
  const record = {
    webContents: wc,
    kind: 'options',
    binding: { signal: new AbortController().signal, isCurrent: () => true },
    gestureUntil: -1,
    command: vi.fn(),
  } as unknown as UiWindowRecord;
  authority.add(record);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  const call = (data: unknown) => authority.handle(event, { method: 'localBackup', data });
  const gesture = () => authority.handle(event, { method: 'gesture', data: {} });
  return { atomic, stores, service, authority, frame, wc, record, event, call, gesture };
}
afterEach(() => {
  disposables.splice(0).forEach((service) => service.dispose());
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    const resolved = fs.realpathSync(root);
    if (
      path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) ||
      !path.basename(resolved).startsWith('aibrowse-backup-ui-independent-')
    )
      throw Error('独审清理路径越界');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

it('LB-U1：首次load导航失效后，新文档仍可使用本机备份', async () => {
  const f = fixture();
  f.authority.invalidate(f.wc.id);
  expect(await f.call({ action: 'current' })).toMatchObject({
    status: 'current',
    settings: initial,
  });
  await f.gesture();
  expect(await f.call({ action: 'prepareReset' })).toMatchObject({ status: 'prepared' });
});

it('LB-U1：同窗口路由退役销毁旧plan，但返回原路由允许新plan', async () => {
  const f = fixture();
  await f.gesture();
  const old = (await f.call({ action: 'prepareReset' })) as { status: string; planId: string };
  expect(old.status).toBe('prepared');
  f.frame.url = 'aibrowse-translation-ui://client/options.html#general';
  f.authority.invalidate(f.wc.id, true);
  f.frame.url = 'aibrowse-translation-ui://client/options.html#import_export';
  f.authority.invalidate(f.wc.id, true);
  expect(
    await f.call({ action: 'commit', planId: old.planId, choice: 'remoteOverrideLocal' }),
  ).toMatchObject({ status: 'error' });
  const next = (await f.call({ action: 'prepareReset' })) as { status: string; planId: string };
  expect(next.status).toBe('prepared');
  expect(next.planId).not.toBe(old.planId);
  expect(await f.call({ action: 'cancel', planId: next.planId })).toEqual({ status: 'cancelled' });
});

const originalPath = path.join(
  process.env.LOCALAPPDATA!,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/options.js',
);
const original = fs.readFileSync(originalPath, 'utf8');
function functionText(name: string): string {
  const patched = patchLocalBackupUi(patchGlossaryFileUi(original), original);
  const parsed = ts.createSourceFile(
    'options.js',
    patched,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.JS,
  );
  const matches: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name)
      matches.push(node.getText(parsed));
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  if (matches.length !== 1) throw Error('固定原函数不唯一');
  return matches[0]!;
}

it.each([1, 2])('LB-U2：实际原N_详情第%d页消费真实service相同页码', async (page) => {
  const f = fixture();
  const old = {
    id: 'default',
    author: 'self' as const,
    name: '合成',
    glossaries: Array.from({ length: 51 }, (_, index) => ({ k: 'key-' + index, v: '值' })),
  };
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [old] });
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [] });
  const context = { key: {}, isCurrent: () => true };
  const listed = await f.service.handle({ action: 'listHistory', kind: 'glossary' }, context);
  if (listed.status !== 'history') throw Error('缺少历史');
  const historyId = listed.items[0]!.historyId;
  const selected = { id: historyId, snapshot: { name: '合成' } };
  const effects: Array<() => unknown> = [];
  const states: unknown[] = [[], null, selected, '', page, null, null];
  let cursor = 0;
  let result: Awaited<ReturnType<LocalBackupService['handle']>> | undefined;
  const requests: unknown[] = [];
  const callback = vm.runInNewContext('(' + functionText('N_') + ')', {
    K: () => ({ t: (text: string) => text }),
    U: () => {
      const index = cursor++;
      return [
        states[index],
        (value: unknown) => {
          states[index] = typeof value === 'function' ? value(states[index]) : value;
        },
      ];
    },
    me: (value: unknown) => ({ current: value }),
    $: (effect: () => unknown) => effects.push(effect),
    __aibrowseLocal: {
      call: async (request: unknown) => {
        const raw: unknown = JSON.parse(JSON.stringify(request));
        requests.push(raw);
        result = await f.service.handle(raw, context);
        return result;
      },
    },
    St: () => {},
  }) as () => unknown;
  callback();
  effects[1]!();
  await vi.waitFor(() => expect(result).toBeDefined());
  expect(requests[0]).toMatchObject({ page });
  expect(result).toMatchObject({ status: 'preview', page, totalPages: 2 });
  if (result?.status !== 'preview' || result.kind !== 'glossary') throw Error('缺少预览');
  expect(result.terms[0]?.k).toBe(page === 1 ? 'key-0' : 'key-50');
});

it('LB-U3：备份提交后旧读取迟到不能回填过期facade快照', async () => {
  const f = fixture();
  const old: TranslationUiSnapshot = {
    settings: f.stores.settings.read(),
    target: { id: 8, url: 'https://example.test/', title: '合成' },
  };
  let resolve!: (snapshot: TranslationUiSnapshot) => void;
  const deferred = new Promise<TranslationUiSnapshot>((done) => {
    resolve = done;
  });
  let first = true;
  const facade = createTranslationUiFacade({
    kind: 'options',
    read: () => {
      if (first) {
        first = false;
        return deferred;
      }
      return Promise.resolve({ ...old, settings: f.stores.settings.read() });
    },
    save: async () => {
      throw Error('不应普通保存');
    },
    command: async () => true,
    hasGesture: () => true,
    report: () => {},
    localBackup: async () => {
      const operation = f.atomic.beginOperation();
      f.atomic.commit({
        ...operation,
        settings: { ...initial, targetLanguage: 'ja' },
        operationKind: 'backup-import',
      });
      return { status: 'committed', operationId: operation.operationId };
    },
  });
  const send = (method: string) =>
    facade.browser.runtime.sendMessage({ payload: { method, data: {} } });
  const pending = send('getUserConfig');
  expect(await send('localBackup')).toMatchObject({ ok: true, data: { status: 'committed' } });
  resolve(old);
  await pending;
  expect(await send('getUserConfig')).toMatchObject({ ok: true, data: { targetLanguage: 'ja' } });
});

it('LB-U4：实际原N_搜索等待期间详情弹窗和输入保留挂载', () => {
  const item = {
    id: 'history-fixture',
    createdAt: '2026-11-08T00:00:00.000Z',
    reason: 'ordinary',
    count: 1,
    snapshot: { name: '合成' },
  };
  const states: unknown[] = [
    [item],
    null,
    item,
    '新查询',
    1,
    { terms: [{ k: 'old', v: '旧' }], totalPages: 1, currentPage: 1 },
    null,
  ];
  let cursor = 0;
  const effects: Array<() => unknown> = [];
  const render = vm.runInNewContext('(' + functionText('N_') + ')', {
    K: () => ({ t: (text: string) => text }),
    U: () => {
      const index = cursor++;
      return [
        states[index],
        (value: unknown) => {
          states[index] = typeof value === 'function' ? value(states[index]) : value;
        },
      ];
    },
    me: (value: unknown) => ({ current: value }),
    $: (effect: () => unknown) => effects.push(effect),
    c: (tag: unknown, props: unknown) => ({ tag, props }),
    qo: 'modal',
    Tse: {},
    Vy: () => '合成时间',
    __aibrowseLocalNotice: 'notice',
    __aibrowseLocal: { call: () => new Promise(() => {}) },
    St: () => {},
  }) as () => unknown;
  const hasModal = (tree: unknown): boolean => {
    if (Array.isArray(tree)) return tree.some(hasModal);
    if (!tree || typeof tree !== 'object') return false;
    if ('tag' in tree && tree.tag === 'modal') return true;
    return Object.values(tree).some(hasModal);
  };
  expect(hasModal(render())).toBe(true);
  effects[1]!();
  cursor = 0;
  expect(hasModal(render())).toBe(true);
});

it('LB-U3：备份提交后迟到的普通保存回执也不能回填旧配置', async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  let saving = false;
  const facade = createTranslationUiFacade({
    kind: 'options',
    read: async () => ({
      settings: f.stores.settings.read(),
      target: { id: 8, url: 'https://example.test/', title: '合成' },
    }),
    save: async (revision, values) => {
      const saved = f.stores.settings.save(revision, values);
      saving = true;
      await gate;
      return saved;
    },
    command: async () => true,
    hasGesture: () => true,
    report: () => {},
    localBackup: async () => {
      const operation = f.atomic.beginOperation();
      f.atomic.commit({
        ...operation,
        settings: { ...initial, targetLanguage: 'ja' },
        operationKind: 'backup-import',
      });
      return { status: 'committed', operationId: operation.operationId };
    },
  });
  const send = (method: string, data: unknown = {}) =>
    facade.browser.runtime.sendMessage({ payload: { method, data } });
  const pending = send('setUserConfig', { targetLanguage: 'fr' });
  await vi.waitFor(() => expect(saving).toBe(true));
  expect(await send('localBackup')).toMatchObject({ ok: true, data: { status: 'committed' } });
  release();
  await pending;
  expect(f.atomic.readPair().settings.values.targetLanguage).toBe('ja');
  expect(await send('getUserConfig')).toMatchObject({ ok: true, data: { targetLanguage: 'ja' } });
});

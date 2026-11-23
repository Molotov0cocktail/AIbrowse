import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { TranslationAtomicStateStore } from '../../src/main/translation/atomic-state-store';
import { LocalBackupService } from '../../src/main/translation/local-backup-service';
import {
  parseLocalBackup,
  exportLocalBackup,
  mergeBackupGlossaries,
} from '../../src/main/translation/local-backup-schema';
import { writeLocalBackupFile } from '../../src/main/translation/local-backup-files';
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
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const library = (name = '合成库') => ({
  id: 'default',
  author: 'self' as const,
  name,
  glossaries: [{ k: 'tuple', v: '合成数据' }],
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-backup-independent-'));
  roots.push(root);
  const atomic = new TranslationAtomicStateStore(root, initial);
  atomic.readPair();
  const input = path.join(root, 'input.json');
  fs.writeFileSync(
    input,
    bytes({ ...initial, targetLanguage: 'ja', terms: { version: 1, data: [library()] } }),
  );
  const options = {
    atomic,
    initialSettings: initial,
    chooseImport: async () => input,
    chooseExport: async () => path.join(root, 'out.json'),
  };
  const service = new LocalBackupService(options);
  disposables.push(service);
  const context = { key: {}, isCurrent: () => true };
  return { root, input, atomic, options, service, context };
}
afterEach(() => {
  disposables.splice(0).forEach((service) => service.dispose());
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const root of roots.splice(0)) {
    const resolved = fs.realpathSync(root);
    if (
      path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) ||
      !path.basename(resolved).startsWith('aibrowse-backup-independent-')
    )
      throw Error('独审清理路径越界');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

it('LB-R1：host完整信封缺少service必须拒绝，不能继承旧迁移model默认', () => {
  const exported = JSON.parse(
    Buffer.from(exportLocalBackup(initial, null, '2026-11-08T00:00:00.000Z')).toString(),
  ) as Record<string, unknown>;
  delete exported.service;
  expect(() => parseLocalBackup(bytes(exported), initial, false)).toThrow();
});

it('LB-R2：原terms各层未知和敏感字段仅分类排除，支持字段非法仍整次拒绝', () => {
  const imported = {
    ...initial,
    terms: {
      version: 1,
      extraMetadata: 'UNSUPPORTED_SENTINEL',
      data: [
        {
          ...library(),
          token: 'CREDENTIAL_SENTINEL',
          glossaries: [{ k: 'tuple', v: '合成数据', body: 'BODY_SENTINEL' }],
          i18ns: { en: { name: 'name', account: 'ACCOUNT_SENTINEL' } },
        },
      ],
    },
  };
  const parsed = parseLocalBackup(bytes(imported), initial, true);
  expect(parsed.excluded).toEqual({ sensitive: 3, unsupported: 1 });
  expect(parsed.terms?.[0]).toMatchObject({
    glossaries: [{ k: 'tuple', v: '合成数据' }],
    i18ns: { en: { name: 'name' } },
  });
  expect(JSON.stringify(parsed)).not.toContain('SENTINEL');
  expect(() =>
    parseLocalBackup(
      bytes({
        ...initial,
        terms: { version: 1, data: [{ ...library(), active: 'false', token: 'PRIVATE' }] },
      }),
      initial,
      true,
    ),
  ).toThrow();
});

it('不包含术语不触及外部terms语义且不产生词库参与者或历史', async () => {
  const f = fixture();
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [library()] });
  const before = f.atomic.readPair().glossary;
  fs.writeFileSync(
    f.input,
    bytes({
      ...initial,
      targetLanguage: 'fr',
      terms: { version: 'invalid', data: 'BODY_SENTINEL' },
    }),
  );
  const spy = vi.spyOn(f.atomic, 'commit');
  const prepared = await f.service.handle(
    { action: 'prepareImport', includeTerms: false },
    f.context,
  );
  if (prepared.status !== 'prepared') throw Error('缺少计划');
  expect(prepared.diff.local.glossaries).toEqual([]);
  expect(JSON.stringify(prepared)).not.toMatch(/BODY_SENTINEL|合成数据/);
  expect(
    (
      await f.service.handle(
        { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
        f.context,
      )
    ).status,
  ).toBe('committed');
  expect(spy.mock.calls[0]?.[0]).not.toHaveProperty('glossary');
  expect(f.atomic.readPair().glossary).toEqual(before);
  expect(f.atomic.listHistory('glossary').total).toBe(0);
});

it('主进程计划不受返回预览对象篡改，两个参与者和前态共用operation', async () => {
  const f = fixture();
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [library('旧库')] });
  const before = f.atomic.readPair();
  const prepared = await f.service.handle(
    { action: 'prepareImport', includeTerms: true },
    f.context,
  );
  if (prepared.status !== 'prepared') throw Error('缺少计划');
  prepared.diff.imported.settings.targetLanguage = 'de';
  prepared.diff.imported.glossaries[0]!.name = '被篡改';
  const result = await f.service.handle(
    { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
    f.context,
  );
  if (result.status !== 'committed') throw Error('未提交');
  const after = f.atomic.readPair();
  expect(after.generation).toBe(before.generation + 1);
  expect(after.settings.values.targetLanguage).toBe('ja');
  expect(after.glossary.terms[0]?.name).toBe('合成库');
  for (const kind of ['settings', 'glossary'] as const) {
    const listed = f.atomic.listHistory(kind);
    expect(listed.base.generation).toBe(after.generation);
    expect(listed.items[0]?.operationId).toBe(result.operationId);
  }
});

it('dialog导航ABA：同owner的新current不挽救旧捕获文档', async () => {
  const f = fixture();
  let generation = 1;
  let resolve: (value: string) => void = () => {};
  const dialog = new Promise<string>((done) => {
    resolve = done;
  });
  const service = new LocalBackupService({ ...f.options, chooseImport: () => dialog });
  disposables.push(service);
  const key = {},
    old = { key, isCurrent: () => generation === 1 };
  const pending = service.handle({ action: 'prepareImport', includeTerms: true }, old);
  generation = 3;
  resolve(f.input);
  expect(await pending).toEqual({ status: 'error', code: 'retired' });
  const next = { key, isCurrent: () => generation === 3 };
  expect((await service.handle({ action: 'prepareReset' }, next)).status).toBe('prepared');
  expect(f.atomic.readPair().settings.values).toEqual(initial);
});

it('迟到旧dialog不能释放TTL后同owner的新计划', async () => {
  vi.useFakeTimers();
  const f = fixture();
  let resolve: (value: string) => void = () => {};
  const dialog = new Promise<string>((done) => {
    resolve = done;
  });
  const service = new LocalBackupService({ ...f.options, chooseImport: () => dialog });
  disposables.push(service);
  const pending = service.handle({ action: 'prepareImport', includeTerms: true }, f.context);
  await vi.advanceTimersByTimeAsync(300001);
  const next = await service.handle({ action: 'prepareReset' }, f.context);
  if (next.status !== 'prepared') throw Error('新计划丢失');
  resolve(f.input);
  expect(await pending).toEqual({ status: 'error', code: 'retired' });
  expect(
    (
      await service.handle(
        { action: 'commit', planId: next.planId, choice: 'remoteOverrideLocal' },
        f.context,
      )
    ).status,
  ).toBe('committed');
});

it('历史观察绑定owner、文档与世代，猜测ID和ABA均不能恢复或删除', async () => {
  const f = fixture();
  f.atomic.commit({ ...f.atomic.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } });
  let generation = 1;
  const old = { key: {}, isCurrent: () => generation === 1 };
  const listed = await f.service.handle({ action: 'listHistory', kind: 'settings' }, old);
  if (listed.status !== 'history') throw Error('缺少历史');
  const historyId = listed.items[0]!.historyId;
  expect(
    await f.service.handle({ action: 'prepareRestore', kind: 'settings', historyId }, f.context),
  ).toEqual({ status: 'error', code: 'invalid' });
  generation = 3;
  expect(
    await f.service.handle(
      { action: 'deleteHistory', kind: 'settings', historyId },
      { key: old.key, isCurrent: () => generation === 3 },
    ),
  ).toEqual({ status: 'error', code: 'retired' });
  const seen = await f.service.handle({ action: 'listHistory', kind: 'settings' }, f.context);
  expect(seen.status).toBe('history');
  f.atomic.commit({ ...f.atomic.beginOperation(), settings: initial });
  expect(
    await f.service.handle({ action: 'previewHistory', kind: 'settings', historyId }, f.context),
  ).toEqual({ status: 'stale' });
});

it('原隐私哨兵不进入预览、持久历史或导出，合法手工文本精确保留', async () => {
  const f = fixture();
  fs.writeFileSync(
    f.input,
    bytes({
      ...initial,
      targetLanguage: 'ja',
      token: 'CREDENTIAL_SENTINEL',
      body: 'BODY_SENTINEL',
      generalRule: { unsupported: 'NESTED_SENTINEL' },
      terms: { version: 1, data: [library()] },
    }),
  );
  const prepared = await f.service.handle(
    { action: 'prepareImport', includeTerms: true },
    f.context,
  );
  if (prepared.status !== 'prepared') throw Error('缺少计划');
  expect(prepared.excluded).toEqual({ sensitive: 2, unsupported: 1 });
  expect(JSON.stringify(prepared)).not.toMatch(/SENTINEL|合成数据/);
  expect(
    (
      await f.service.handle(
        { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
        f.context,
      )
    ).status,
  ).toBe('committed');
  expect(f.atomic.readPair().glossary.terms[0]?.glossaries?.[0]?.v).toBe('合成数据');
  const listed = f.atomic.listHistory('settings');
  expect(
    JSON.stringify(f.atomic.readHistory('settings', listed.items[0]!.historyId)),
  ).not.toContain('SENTINEL');
  expect((await f.service.handle({ action: 'export', includeTerms: true }, f.context)).status).toBe(
    'exported',
  );
  expect(fs.readFileSync(path.join(f.root, 'out.json'), 'utf8')).not.toContain('SENTINEL');
});

it('词条tuple无trim或casefold，旧顺序保留且不丢跨语言/语境数据', () => {
  const old = {
    ...library(),
    active: false,
    useTermNameAsDomain: true,
    glossaries: [
      { k: 'x', v: 'old', tl: 'en' },
      { k: 'x', v: '日', tl: 'ja' },
      { k: 'x', v: '域', tl: 'en', domain: 'site' },
      { k: ' x', v: '空格' },
    ],
  };
  const incoming = {
    ...library(),
    active: true,
    useTermNameAsDomain: false,
    glossaries: [
      { k: 'x', v: 'new', tl: 'en' },
      { k: 'X', v: '大写' },
    ],
  };
  expect(mergeBackupGlossaries([old], [incoming])[0]).toMatchObject({
    active: false,
    useTermNameAsDomain: true,
    glossaries: [
      { k: 'x', v: 'new', tl: 'en' },
      { k: 'x', v: '日', tl: 'ja' },
      { k: 'x', v: '域', tl: 'en', domain: 'site' },
      { k: ' x', v: '空格' },
      { k: 'X', v: '大写' },
    ],
  });
});

it('10000条单库第200页真实可达，列表和准备只含metadata', async () => {
  const f = fixture();
  const terms = [
    {
      ...library(),
      glossaries: Array.from({ length: 10000 }, (_, index) => ({
        k: 'key-' + index,
        v: 'value-' + index,
      })),
    },
  ];
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: terms });
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [] });
  const listed = await f.service.handle({ action: 'listHistory', kind: 'glossary' }, f.context);
  if (listed.status !== 'history') throw Error('缺少历史');
  expect(JSON.stringify(listed)).not.toContain('key-9999');
  const preview = await f.service.handle(
    {
      action: 'previewHistory',
      kind: 'glossary',
      historyId: listed.items[0]!.historyId,
      page: 200,
    },
    f.context,
  );
  expect(preview).toMatchObject({ status: 'preview', page: 200, totalPages: 200, total: 10000 });
  if (preview.status !== 'preview' || preview.kind !== 'glossary') throw Error('缺少预览');
  expect(preview.terms).toHaveLength(50);
  expect(preview.terms.at(-1)?.k).toBe('key-9999');
});

it('recentOperations只授权实际64回执，淘汰条目不能跨窗猜测查询', async () => {
  const f = fixture();
  let first = '';
  for (let index = 0; index < 65; index++) {
    const operation = f.atomic.beginOperation();
    if (!index) first = operation.operationId;
    f.atomic.commit({ ...operation, settings: initial, operationKind: 'settings-reset' });
  }
  const listed = await f.service.handle({ action: 'recentOperations' }, f.context);
  if (listed.status !== 'operations') throw Error('缺少回执');
  expect(listed.items).toHaveLength(64);
  expect(listed.items.some((item) => item.operationId === first)).toBe(false);
  expect(
    await f.service.handle({ action: 'operationStatus', operationId: first }, f.context),
  ).toEqual({ status: 'error', code: 'invalid' });
  expect(
    await f.service.handle(
      { action: 'operationStatus', operationId: listed.items[0]!.operationId },
      f.context,
    ),
  ).toMatchObject({ status: 'operation', outcome: 'committed' });
  expect(
    await f.service.handle(
      { action: 'operationStatus', operationId: listed.items[0]!.operationId },
      { key: {}, isCurrent: () => true },
    ),
  ).toEqual({ status: 'error', code: 'invalid' });
});

it('同ID的unknown仅查询，不自动产生新操作且不回显底层错误', async () => {
  const f = fixture();
  const prepared = await f.service.handle({ action: 'prepareReset' }, f.context);
  if (prepared.status !== 'prepared') throw Error('缺少计划');
  const commit = vi.spyOn(f.atomic, 'commit').mockImplementation(() => {
    throw Error('CREDENTIAL_SENTINEL');
  });
  vi.spyOn(f.atomic, 'operationStatus').mockImplementation(() => {
    throw Error('BODY_SENTINEL');
  });
  const result = await f.service.handle(
    { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
    f.context,
  );
  if (result.status !== 'unknown') throw Error('应为结果未知');
  expect(JSON.stringify(result)).not.toContain('SENTINEL');
  expect(
    await f.service.handle(
      { action: 'operationStatus', operationId: result.operationId },
      f.context,
    ),
  ).toMatchObject({ outcome: 'unknown' });
  expect(commit).toHaveBeenCalledTimes(1);
  expect(
    (
      await f.service.handle(
        { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
        f.context,
      )
    ).status,
  ).toBe('error');
  expect(commit).toHaveBeenCalledTimes(1);
});

it('文件父目录身份在写后变化拒绝发布且不覆盖新目录目标', () => {
  const f = fixture();
  const parent = path.join(f.root, 'export');
  fs.mkdirSync(parent);
  const selected = path.join(parent, 'out.json');
  fs.writeFileSync(selected, 'old');
  let calls = 0;
  expect(() =>
    writeLocalBackupFile(selected, Buffer.from('{}'), () => {
      if (++calls === 2) {
        fs.renameSync(parent, parent + '-old');
        fs.mkdirSync(parent);
        fs.writeFileSync(selected, 'new-owner');
      }
      return true;
    }),
  ).toThrowError('conflict');
  expect(fs.readFileSync(selected, 'utf8')).toBe('new-owner');
});

it('文件rename发布前失败不伪称unknown或成功，目标和临时证据保留', () => {
  const f = fixture();
  const selected = path.join(f.root, 'out.json');
  fs.writeFileSync(selected, 'old');
  const publish = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    throw Error('外部锁定');
  });
  expect(() => writeLocalBackupFile(selected, Buffer.from('{}'), () => true)).toThrowError('io');
  expect(publish).toHaveBeenCalledTimes(1);
  expect(fs.readFileSync(selected, 'utf8')).toBe('old');
  expect(fs.readdirSync(f.root).filter((name) => name.startsWith('out.json.tmp-'))).toHaveLength(1);
});

it('同值设置恢复推进当前revision而不造新历史或改词库', async () => {
  const f = fixture();
  f.atomic.commit({
    ...f.atomic.beginOperation(),
    settings: { ...initial, targetLanguage: 'ja' },
    glossary: [library()],
  });
  f.atomic.commit({ ...f.atomic.beginOperation(), settings: initial });
  const listed = await f.service.handle({ action: 'listHistory', kind: 'settings' }, f.context);
  if (listed.status !== 'history') throw Error('缺少历史');
  const entry = listed.items.find(
    (item) =>
      f.atomic.readHistory('settings', item.historyId)?.value.targetLanguage ===
      initial.targetLanguage,
  )!;
  const before = f.atomic.readPair();
  const prepared = await f.service.handle(
    { action: 'prepareRestore', kind: 'settings', historyId: entry.historyId },
    f.context,
  );
  if (prepared.status !== 'prepared') throw Error('缺少计划');
  expect(
    (
      await f.service.handle(
        { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
        f.context,
      )
    ).status,
  ).toBe('committed');
  const after = f.atomic.readPair();
  expect(after.settings.values).toEqual(before.settings.values);
  expect(after.settingsRevision).toBe(before.settingsRevision + 1);
  expect(after.glossary).toEqual(before.glossary);
  expect(f.atomic.listHistory('settings').total).toBe(listed.total);
});

it('同值单库恢复只推进目标clock，其他库不动且不造新历史', async () => {
  const f = fixture();
  const other = { ...library('其它'), id: 'custom-other' };
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [library('A'), other] });
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [library('B'), other] });
  f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [library('A'), other] });
  const listed = await f.service.handle({ action: 'listHistory', kind: 'glossary' }, f.context);
  if (listed.status !== 'history') throw Error('缺少历史');
  const entry = listed.items.find((item) => item.name === 'A')!;
  const before = f.atomic.readPair();
  const prepared = await f.service.handle(
    { action: 'prepareRestore', kind: 'glossary', historyId: entry.historyId },
    f.context,
  );
  if (prepared.status !== 'prepared') throw Error('缺少计划');
  expect(
    (
      await f.service.handle(
        { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
        f.context,
      )
    ).status,
  ).toBe('committed');
  const after = f.atomic.readPair();
  expect(after.settings).toEqual(before.settings);
  expect(after.glossaryRevision).toBe(before.glossaryRevision + 1);
  expect(
    Number(after.glossary.terms.find((item) => item.id === 'default')?.lastUserOpTime),
  ).toBeGreaterThan(
    Number(before.glossary.terms.find((item) => item.id === 'default')?.lastUserOpTime),
  );
  expect(after.glossary.terms.find((item) => item.id === 'custom-other')).toEqual(
    before.glossary.terms.find((item) => item.id === 'custom-other'),
  );
  expect(f.atomic.listHistory('glossary').total).toBe(listed.total);
});

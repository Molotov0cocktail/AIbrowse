import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranslationAtomicStateStore } from './atomic-state-store';
import { LocalBackupService } from './local-backup-service';
import * as backupFiles from './local-backup-files';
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
const roots: string[] = [];
const services: LocalBackupService[] = [];
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-service-'));
  roots.push(dir);
  const atomic = new TranslationAtomicStateStore(dir, initial);
  atomic.readPair();
  const input = path.join(dir, 'input.json');
  fs.writeFileSync(
    input,
    JSON.stringify({
      ...initial,
      targetLanguage: 'ja',
      terms: {
        version: 1,
        data: [
          { id: 'default', author: 'self', name: '词库', glossaries: [{ k: 'word', v: '词' }] },
        ],
      },
    }),
  );
  let live = true;
  const context = { key: {}, isCurrent: () => live, onCommitted: vi.fn() };
  const service = new LocalBackupService({
    atomic,
    initialSettings: initial,
    chooseImport: async () => input,
    chooseExport: async () => path.join(dir, 'out.json'),
  });
  services.push(service);
  return {
    dir,
    atomic,
    context,
    service,
    retire: () => {
      live = false;
    },
  };
}
afterEach(() => {
  services.splice(0).forEach((s) => s.dispose());
  vi.restoreAllMocks();
  vi.useRealTimers();
  roots.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});
describe('本机备份服务冻结计划', () => {
  it('同值设置恢复推进revision，当前选择和同值批导入不触碰', async () => {
    const f = fixture();
    f.atomic.commit({
      ...f.atomic.beginOperation(),
      settings: { ...initial, targetLanguage: 'ja' },
    });
    f.atomic.commit({ ...f.atomic.beginOperation(), settings: initial });
    const listed = await f.service.handle({ action: 'listHistory', kind: 'settings' }, f.context);
    if (listed.status !== 'history') throw Error('无历史');
    const id = listed.items.find(
      (item) =>
        f.atomic.readHistory('settings', item.historyId)?.value.targetLanguage ===
        initial.targetLanguage,
    )!.historyId;
    const before = f.atomic.readPair();
    const p = await f.service.handle(
      { action: 'prepareRestore', kind: 'settings', historyId: id },
      f.context,
    );
    if (p.status !== 'prepared') throw Error('无计划');
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: p.planId, choice: 'localOverrideRemote' },
          f.context,
        )
      ).status,
    ).toBe('unchanged');
    expect(f.atomic.readPair()).toEqual(before);
    const next = await f.service.handle(
      { action: 'prepareRestore', kind: 'settings', historyId: id },
      f.context,
    );
    if (next.status !== 'prepared') throw Error('无计划');
    await f.service.handle(
      { action: 'commit', planId: next.planId, choice: 'remoteOverrideLocal' },
      f.context,
    );
    expect(f.atomic.readPair().settings.revision).toBe(before.settings.revision + 1);
    expect(f.atomic.readPair().glossary).toEqual(before.glossary);
    fs.writeFileSync(path.join(f.dir, 'input.json'), JSON.stringify(initial));
    const imported = await f.service.handle(
      { action: 'prepareImport', includeTerms: false },
      f.context,
    );
    if (imported.status !== 'prepared') throw Error('无计划');
    const revision = f.atomic.readPair().settings.revision;
    await f.service.handle(
      { action: 'commit', planId: imported.planId, choice: 'remoteOverrideLocal' },
      f.context,
    );
    expect(f.atomic.readPair().settings.revision).toBe(revision);
  });
  it('同值词库恢复只推进选中库clock，不触碰其它库', async () => {
    const f = fixture(),
      a = { id: 'default', author: 'self' as const, name: 'A', glossaries: [] },
      other = { id: 'custom-other', author: 'self' as const, name: '其它', glossaries: [] };
    f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [a, other] });
    f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [{ ...a, name: 'B' }, other] });
    f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [a, other] });
    const listed = await f.service.handle({ action: 'listHistory', kind: 'glossary' }, f.context);
    if (listed.status !== 'history') throw Error('无历史');
    const id = listed.items.find((item) => item.name === 'A')!.historyId,
      before = f.atomic.readPair();
    const p = await f.service.handle(
      { action: 'prepareRestore', kind: 'glossary', historyId: id },
      f.context,
    );
    if (p.status !== 'prepared') throw Error('无计划');
    await f.service.handle(
      { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
      f.context,
    );
    const after = f.atomic.readPair();
    expect(after.glossary.revision).toBe(before.glossary.revision + 1);
    expect(
      Number(after.glossary.terms.find((t) => t.id === 'default')!.lastUserOpTime),
    ).toBeGreaterThan(
      Number(before.glossary.terms.find((t) => t.id === 'default')!.lastUserOpTime),
    );
    expect(after.glossary.terms.find((t) => t.id === 'custom-other')).toEqual(
      before.glossary.terms.find((t) => t.id === 'custom-other'),
    );
    expect(after.settings).toEqual(before.settings);
  });
  it('导出未知不伪造数据库操作ID且不盲重试', async () => {
    const f = fixture();
    const write = vi.spyOn(backupFiles, 'writeLocalBackupFile').mockImplementation(() => {
      throw new backupFiles.LocalBackupFileError('unknown');
    });
    expect(await f.service.handle({ action: 'export', includeTerms: true }, f.context)).toEqual({
      status: 'export-unknown',
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(f.atomic.recentOperations()).toHaveLength(0);
    expect(f.atomic.readPair().settings.values).toEqual(initial);
  });
  it('实际安全导出与取消使用窗口owner，词库可选', async () => {
    const f = fixture();
    expect(await f.service.handle({ action: 'export', includeTerms: false }, f.context)).toEqual({
      status: 'exported',
    });
    const exported: unknown = JSON.parse(fs.readFileSync(path.join(f.dir, 'out.json'), 'utf8'));
    expect(exported).toMatchObject({
      ...initial,
      aibrowseBackup: { version: 1, scope: 'local-safe-settings' },
    });
    expect(exported).not.toHaveProperty('terms');
    const choose = vi.fn(async () => null);
    const service = new LocalBackupService({
      atomic: f.atomic,
      initialSettings: initial,
      chooseImport: choose,
      chooseExport: choose,
    });
    services.push(service);
    expect(
      await service.handle({ action: 'prepareImport', includeTerms: true }, f.context),
    ).toEqual({ status: 'cancelled' });
    expect(choose).toHaveBeenCalledWith(f.context.key);
    expect(await service.handle({ action: 'export', includeTerms: true }, f.context)).toEqual({
      status: 'cancelled',
    });
  });
  it('32次直接提交触发有界维护，清理与回调异常不反转成功', async () => {
    const f = fixture();
    const maintenance = vi.spyOn(f.atomic, 'collectGarbage').mockImplementation(() => {
      throw Error('磁盘故障');
    });
    const failure = vi.fn(() => {
      throw Error('回调故障');
    });
    const service = new LocalBackupService({
      atomic: f.atomic,
      initialSettings: initial,
      chooseImport: async () => null,
      chooseExport: async () => null,
      onMaintenanceFailure: failure,
    });
    services.push(service);
    for (let index = 0; index < 32; index++) {
      const p = await service.handle({ action: 'prepareReset' }, f.context);
      if (p.status !== 'prepared') throw Error('无计划');
      expect(
        (
          await service.handle(
            { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
            f.context,
          )
        ).status,
      ).toBe('committed');
    }
    expect(maintenance).toHaveBeenCalledTimes(1);
    expect(failure).toHaveBeenCalledTimes(1);
  });
  it('请求accessor不执行，分页和查询预算严格，服务退役后全拒', async () => {
    const f = fixture(),
      getter = vi.fn(() => 'current');
    const hostile = {
      get action() {
        return getter();
      },
    };
    expect(await f.service.handle(hostile, f.context)).toEqual({
      status: 'error',
      code: 'invalid',
    });
    expect(getter).not.toHaveBeenCalled();
    for (const input of [
      { action: 'current', path: 'secret' },
      { action: 'listHistory', kind: 'settings', offset: 1281 },
      { action: 'previewHistory', kind: 'glossary', historyId: 'a', page: 201 },
      { action: 'previewHistory', kind: 'glossary', historyId: 'a', query: 'q'.repeat(257) },
      { action: 'prepareImport', includeTerms: 'true' },
    ])
      expect(await f.service.handle(input, f.context)).toEqual({
        status: 'error',
        code: 'invalid',
      });
    f.service.dispose();
    f.service.dispose();
    expect(await f.service.handle({ action: 'current' }, f.context)).toEqual({
      status: 'error',
      code: 'retired',
    });
  });
  it('设置恢复新增前态且词库时钟保持，reset不删手工库', async () => {
    const f = fixture();
    f.atomic.commit({
      ...f.atomic.beginOperation(),
      settings: { ...initial, targetLanguage: 'ja' },
      glossary: [{ id: 'default', author: 'self', name: '保留', glossaries: [] }],
    });
    const listed = await f.service.handle({ action: 'listHistory', kind: 'settings' }, f.context);
    if (listed.status !== 'history') throw Error('无历史');
    const id = listed.items[0]!.historyId,
      oldGlossary = f.atomic.readPair().glossary;
    expect(
      await f.service.handle(
        { action: 'previewHistory', kind: 'settings', historyId: id },
        f.context,
      ),
    ).toMatchObject({ status: 'preview', settings: initial });
    const p = await f.service.handle(
      { action: 'prepareRestore', kind: 'settings', historyId: id },
      f.context,
    );
    if (p.status !== 'prepared') throw Error('无计划');
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
          f.context,
        )
      ).status,
    ).toBe('committed');
    expect(f.atomic.readPair().settings.values).toEqual(initial);
    expect(f.atomic.readPair().glossary).toEqual(oldGlossary);
    expect(f.atomic.listHistory('settings').items).toHaveLength(2);
    const reset = await f.service.handle({ action: 'prepareReset' }, f.context);
    if (reset.status !== 'prepared') throw Error('无计划');
    await f.service.handle(
      { action: 'commit', planId: reset.planId, choice: 'remoteOverrideLocal' },
      f.context,
    );
    expect(f.atomic.readPair().glossary).toEqual(oldGlossary);
  });
  it('等待dialog也受每窗一项和进程两项预算，退役迟到无写', async () => {
    const f = fixture();
    let resolve: (value: string | null) => void = () => {};
    const dialog = new Promise<string | null>((done) => {
      resolve = done;
    });
    const service = new LocalBackupService({
      atomic: f.atomic,
      initialSettings: initial,
      chooseImport: () => dialog,
      chooseExport: () => dialog,
    });
    services.push(service);
    const first = service.handle({ action: 'prepareImport', includeTerms: true }, f.context);
    expect(await service.handle({ action: 'prepareReset' }, f.context)).toEqual({
      status: 'error',
      code: 'busy',
    });
    const secondContext = { key: {}, isCurrent: () => true };
    const second = service.handle({ action: 'export', includeTerms: true }, secondContext);
    expect(
      await service.handle({ action: 'prepareReset' }, { key: {}, isCurrent: () => true }),
    ).toEqual({ status: 'error', code: 'busy' });
    service.disposeContext(f.context.key);
    resolve(null);
    expect(await first).toEqual({ status: 'error', code: 'retired' });
    expect(await second).toEqual({ status: 'cancelled' });
    expect(await service.handle({ action: 'current' }, f.context)).toEqual({
      status: 'error',
      code: 'retired',
    });
  });
  it('五分钟释放计划，取消幂等清理不误删新计划', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const p = await f.service.handle({ action: 'prepareReset' }, f.context);
    if (p.status !== 'prepared') throw Error('无计划');
    await vi.advanceTimersByTimeAsync(300001);
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
          f.context,
        )
      ).status,
    ).toBe('error');
    const next = await f.service.handle({ action: 'prepareReset' }, f.context);
    if (next.status !== 'prepared') throw Error('无计划');
    expect(await f.service.handle({ action: 'cancel', planId: next.planId }, f.context)).toEqual({
      status: 'cancelled',
    });
    expect((await f.service.handle({ action: 'prepareReset' }, f.context)).status).toBe('prepared');
  });
  it('文件在预览后变化使提交失败且不部分覆盖', async () => {
    const f = fixture(),
      p = await f.service.handle({ action: 'prepareImport', includeTerms: true }, f.context);
    if (p.status !== 'prepared') throw Error('无计划');
    fs.writeFileSync(path.join(f.dir, 'input.json'), '{}');
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
          f.context,
        )
      ).status,
    ).toBe('error');
    expect(f.atomic.readPair().glossary.terms).toHaveLength(0);
    expect(f.atomic.readPair().settings.values).toEqual(initial);
  });
  it('发布丢回执复用同ID确认，后继普通保存与重启列表仍可查询', async () => {
    const f = fixture(),
      p = await f.service.handle({ action: 'prepareImport', includeTerms: true }, f.context);
    if (p.status !== 'prepared') throw Error('无计划');
    const original = f.atomic.commit.bind(f.atomic);
    const spy = vi.spyOn(f.atomic, 'commit').mockImplementationOnce((request) => {
      original(request);
      throw Error('丢回执');
    });
    const result = await f.service.handle(
      { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
      f.context,
    );
    expect(result.status).toBe('committed');
    if (result.status !== 'committed') throw Error('无回执');
    expect(spy.mock.calls[0]?.[0].operationId).toBe(spy.mock.calls[1]?.[0].operationId);
    original({ ...f.atomic.beginOperation(), settings: { ...initial, targetLanguage: 'fr' } });
    expect(
      await f.service.handle(
        { action: 'operationStatus', operationId: result.operationId },
        f.context,
      ),
    ).toMatchObject({ status: 'operation', outcome: 'committed' });
    const other = { key: {}, isCurrent: () => true };
    expect(
      (
        await f.service.handle(
          { action: 'operationStatus', operationId: result.operationId },
          other,
        )
      ).status,
    ).toBe('error');
    expect((await f.service.handle({ action: 'recentOperations' }, other)).status).toBe(
      'operations',
    );
    expect(
      await f.service.handle({ action: 'operationStatus', operationId: result.operationId }, other),
    ).toMatchObject({ outcome: 'committed' });
  });
  it('无法确认结果返回unknown且注册查询，错误正文不回显', async () => {
    const f = fixture(),
      p = await f.service.handle({ action: 'prepareReset' }, f.context);
    if (p.status !== 'prepared') throw Error('无计划');
    vi.spyOn(f.atomic, 'commit').mockImplementation(() => {
      throw Error('SECRET_PATH');
    });
    vi.spyOn(f.atomic, 'operationStatus').mockImplementation(() => {
      throw Error('SECRET_BODY');
    });
    const result = await f.service.handle(
      { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
      f.context,
    );
    expect(result.status).toBe('unknown');
    if (result.status !== 'unknown') throw Error('非unknown');
    expect(
      await f.service.handle(
        { action: 'operationStatus', operationId: result.operationId },
        f.context,
      ),
    ).toMatchObject({ outcome: 'unknown' });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
  it('历史必须私有观察，词库预览50条且恢复不覆盖其它库', async () => {
    const f = fixture();
    const old = {
      id: 'default',
      author: 'self' as const,
      name: '旧库',
      glossaries: Array.from({ length: 75 }, (_, i) => ({ k: 'key' + i, v: '值' + i })),
    };
    f.atomic.commit({ ...f.atomic.beginOperation(), glossary: [old] });
    f.atomic.commit({
      ...f.atomic.beginOperation(),
      glossary: [
        { ...old, name: '新库', glossaries: [] },
        { id: 'custom-other', author: 'self', name: '保留', glossaries: [] },
      ],
    });
    const listed = await f.service.handle({ action: 'listHistory', kind: 'glossary' }, f.context);
    if (listed.status !== 'history') throw Error('无历史');
    const id = listed.items[0]!.historyId;
    const preview = await f.service.handle(
      { action: 'previewHistory', kind: 'glossary', historyId: id },
      f.context,
    );
    expect(preview).toMatchObject({ status: 'preview', total: 75, totalPages: 2 });
    if (preview.status !== 'preview' || preview.kind !== 'glossary') throw Error('无预览');
    expect(preview.terms).toHaveLength(50);
    const p = await f.service.handle(
      { action: 'prepareRestore', kind: 'glossary', historyId: id },
      f.context,
    );
    if (p.status !== 'prepared') throw Error('无计划');
    expect(JSON.stringify(p)).not.toContain('key74');
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
          f.context,
        )
      ).status,
    ).toBe('committed');
    expect(
      f.atomic.readPair().glossary.terms.find((t) => t.id === 'default')?.glossaries,
    ).toHaveLength(75);
    expect(f.atomic.readPair().glossary.terms.some((t) => t.id === 'custom-other')).toBe(true);
    expect(
      (
        await f.service.handle(
          { action: 'deleteHistory', kind: 'glossary', historyId: id },
          f.context,
        )
      ).status,
    ).toBe('stale');
    await f.service.handle({ action: 'listHistory', kind: 'glossary' }, f.context);
    expect(
      (
        await f.service.handle(
          { action: 'deleteHistory', kind: 'glossary', historyId: id },
          f.context,
        )
      ).status,
    ).toBe('committed');
    expect(f.atomic.readPair().glossary.terms).toHaveLength(2);
  });
  it('导出dialog中数据变化不生成文件，当前设置仅安全投影', async () => {
    const f = fixture();
    const service = new LocalBackupService({
      atomic: f.atomic,
      initialSettings: initial,
      chooseImport: async () => null,
      chooseExport: async () => {
        f.atomic.commit({
          ...f.atomic.beginOperation(),
          settings: { ...initial, targetLanguage: 'fr' },
        });
        return path.join(f.dir, 'stale.json');
      },
    });
    services.push(service);
    expect(await service.handle({ action: 'export', includeTerms: true }, f.context)).toEqual({
      status: 'stale',
    });
    expect(fs.existsSync(path.join(f.dir, 'stale.json'))).toBe(false);
    expect(await service.handle({ action: 'current' }, f.context)).toEqual({
      status: 'current',
      settings: { ...initial, targetLanguage: 'fr' },
    });
  });
  it('两参与者提交前不改变，预览不含词库正文，回调失败不反转成功', async () => {
    const f = fixture();
    const prepared = await f.service.handle(
      { action: 'prepareImport', includeTerms: true },
      f.context,
    );
    expect(prepared.status).toBe('prepared');
    expect(JSON.stringify(prepared)).not.toContain('word');
    expect(f.atomic.readPair().settings.values.targetLanguage).toBe('zh-CN');
    if (prepared.status !== 'prepared') throw Error('无计划');
    f.context.onCommitted.mockImplementation(() => {
      throw Error('失败');
    });
    const result = await f.service.handle(
      { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
      f.context,
    );
    expect(result.status).toBe('committed');
    expect(f.atomic.readPair().glossary.terms).toHaveLength(1);
    expect(f.atomic.readPair().settings.values.targetLanguage).toBe('ja');
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: prepared.planId, choice: 'remoteOverrideLocal' },
          f.context,
        )
      ).status,
    ).toBe('error');
  });
  it('计划跨窗口、旧revision与导航失效均无覆盖', async () => {
    const f = fixture();
    const p = await f.service.handle({ action: 'prepareImport', includeTerms: false }, f.context);
    if (p.status !== 'prepared') throw Error('无计划');
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
          { key: {}, isCurrent: () => true },
        )
      ).status,
    ).toBe('error');
    f.atomic.commit({
      ...f.atomic.beginOperation(),
      settings: { ...initial, targetLanguage: 'fr' },
    });
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: p.planId, choice: 'remoteOverrideLocal' },
          f.context,
        )
      ).status,
    ).toBe('stale');
    expect(f.atomic.readPair().settings.values.targetLanguage).toBe('fr');
    f.retire();
    expect((await f.service.handle({ action: 'prepareReset' }, f.context)).status).toBe('error');
  });
  it('未知字段与伪历史ID拒绝，当前选项不写', async () => {
    const f = fixture();
    expect(
      (await f.service.handle({ action: 'prepareReset', settings: initial }, f.context)).status,
    ).toBe('error');
    expect(
      (
        await f.service.handle(
          { action: 'prepareRestore', kind: 'settings', historyId: 'bogus' },
          f.context,
        )
      ).status,
    ).toBe('error');
    const p = await f.service.handle({ action: 'prepareImport', includeTerms: true }, f.context);
    if (p.status !== 'prepared') throw Error('无计划');
    expect(
      (
        await f.service.handle(
          { action: 'commit', planId: p.planId, choice: 'localOverrideRemote' },
          f.context,
        )
      ).status,
    ).toBe('unchanged');
    expect(f.atomic.readPair().settings.values).toEqual(initial);
  });
});

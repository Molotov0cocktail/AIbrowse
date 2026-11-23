import { expect, it, vi } from 'vitest';
import { createLocalBackupUi, isLocalBackupRoute } from './ui-local-backup';
const planId = '00000000-0000-4000-8000-000000000001';
const operationId = '1:' + planId;
const prepared = {
  status: 'prepared',
  planId,
  diff: {
    local: { settings: { targetLanguage: 'zh-CN' }, glossaries: [{ name: '原库', count: 3 }] },
    imported: { settings: { targetLanguage: 'ja' }, glossaries: [{ name: '原库', count: 4 }] },
  },
  counts: { added: 0, changed: 1, unchanged: 0 },
  excluded: { sensitive: 2, unsupported: 5 },
};
it('原差异选择等待实际提交，未导入范围固定展示，刷新异常不倒称提交失败', async () => {
  const requests: unknown[] = [];
  let resolve!: (value: unknown) => void;
  const request = async (message: unknown) => {
    requests.push(message);
    return {
      ok: true,
      data:
        requests.length === 1
          ? prepared
          : await new Promise((done) => {
              resolve = done;
            }),
    };
  };
  const choose = vi.fn(async () => 'remoteOverrideLocal');
  const refresh = vi.fn(() => {
    throw Error('合成刷新失败');
  });
  const ui = createLocalBackupUi(request, choose);
  const pending = ui.run({ action: 'prepareImport', includeTerms: true }, refresh, vi.fn());
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  expect(refresh).not.toHaveBeenCalled();
  expect(choose.mock.calls[0]).toEqual([{ local: expect.any(Array), remote: expect.any(Array) }]);
  expect(JSON.stringify(choose.mock.calls[0])).toContain('未导入项目');
  resolve({ status: 'committed', operationId });
  expect(await pending).toBe('committed');
  expect(refresh).toHaveBeenCalledOnce();
  expect(requests[1]).toEqual({
    payload: {
      method: 'localBackup',
      data: { action: 'commit', planId, choice: 'remoteOverrideLocal' },
    },
  });
});
it('关闭/未知选项只取消原plan，不重提数据或后台另开操作', async () => {
  for (const choice of ['cancelled', 'noupdate', undefined]) {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: prepared })
      .mockResolvedValueOnce({ ok: true, data: { status: 'cancelled' } });
    const refresh = vi.fn();
    expect(
      await createLocalBackupUi(request, async () => choice).run(
        { action: 'prepareReset' },
        refresh,
        vi.fn(),
      ),
    ).toBe('cancelled');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]).toEqual([
      { payload: { method: 'localBackup', data: { action: 'cancel', planId } } },
    ]);
    expect(refresh).not.toHaveBeenCalled();
  }
});
it('unknown只保存原operation ID供查询，不自动重试或提示成功', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true, data: { status: 'unknown', operationId } });
  const unknown = vi.fn(),
    refresh = vi.fn();
  expect(
    await createLocalBackupUi(request, async () => undefined).run(
      { action: 'deleteHistory' },
      refresh,
      unknown,
    ),
  ).toBe('unknown');
  expect(unknown).toHaveBeenCalledWith(operationId);
  expect(request).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
});
it('原列表分批加载有界metadata，重复ID/总量变化/非满中间页拒绝', async () => {
  const make = (offset: number, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      historyId: 'history-' + (offset + index),
      name: '合成',
      count: 10000,
    }));
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      data: { status: 'history', kind: 'glossary', total: 51, items: make(0, 50) },
    })
    .mockResolvedValueOnce({
      ok: true,
      data: { status: 'history', kind: 'glossary', total: 51, items: make(50, 1) },
    });
  expect(
    await createLocalBackupUi(request, async () => undefined).history('glossary'),
  ).toHaveLength(51);
  for (const result of [
    { total: 51, items: make(0, 1) },
    { total: 2, items: [make(0, 1)[0], make(0, 1)[0]] },
    { total: 1281, items: make(0, 50) },
  ]) {
    await expect(
      createLocalBackupUi(
        async () => ({ ok: true, data: { status: 'history', kind: 'glossary', ...result } }),
        async () => undefined,
      ).history('glossary'),
    ).rejects.toThrow('本机备份操作未完成');
  }
});
it('精确本机设置路由；错误/陈旧协议不报告成功或回显敌手正文', async () => {
  expect(isLocalBackupRoute('aibrowse-translation-ui://client/options.html#import_export')).toBe(
    true,
  );
  for (const route of [
    'https://example.test/#import_export',
    'aibrowse-translation-ui://client/popup.html#import_export',
    'aibrowse-translation-ui://client/options.html#import_export?x=1',
    'aibrowse-translation-ui://client/options.html#download_config',
  ])
    expect(isLocalBackupRoute(route)).toBe(false);
  for (const data of [
    { status: 'error', message: '敌手正文' },
    { status: 'stale' },
    { status: 'committed', operationId: '伪造' },
  ]) {
    await expect(
      createLocalBackupUi(
        async () => ({ ok: true, data }),
        async () => undefined,
      ).run({ action: 'export' }, vi.fn(), vi.fn()),
    ).rejects.toThrow('本机备份操作未完成，请重新读取当前状态。');
  }
});

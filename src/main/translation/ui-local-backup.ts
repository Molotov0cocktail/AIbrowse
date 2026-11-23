/** Serialized inside the fixed options closure. No file path or imported document enters this UI. */
export function createLocalBackupUi(
  request: (message: unknown) => Promise<unknown>,
  choose: (diff: {
    local: Array<{ key: string; type: string; value: unknown }>;
    remote: Array<{ key: string; type: string; value: unknown }>;
  }) => Promise<unknown>,
) {
  const fail = (): never => {
    throw Error('本机备份操作未完成，请重新读取当前状态。');
  };
  const record = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
    return value as Record<string, unknown>;
  };
  const call = async (data: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const reply = record(await request({ payload: { method: 'localBackup', data } }));
    if (reply.ok !== true) return fail();
    const result = record(reply.data);
    if (typeof result.status !== 'string' || result.status === 'error') return fail();
    return result;
  };
  const pending = (result: Record<string, unknown>) => {
    if (
      typeof result.operationId !== 'string' ||
      !/^[1-9][0-9]{0,15}:[a-f0-9-]{36}$/.test(result.operationId)
    )
      return fail();
    return result.operationId;
  };
  const run = async (
    action: Record<string, unknown>,
    onCommitted: () => Promise<void> | void,
    onUnknown: (operationId: string) => void,
  ): Promise<string> => {
    let result = await call(action);
    if (result.status === 'prepared') {
      if (typeof result.planId !== 'string' || !/^[a-f0-9-]{36}$/.test(result.planId))
        return fail();
      const diff = record(result.diff),
        local = record(diff.local),
        imported = record(diff.imported);
      const rows = (value: Record<string, unknown>) => [
        { key: '本机翻译设置', type: 'change', value: value.settings },
        { key: '手工词库', type: 'change', value: value.glossaries },
        {
          key: '本次操作范围',
          type: 'change',
          value: {
            词库变化: result.counts,
            未导入项目: result.excluded,
            合并方式: '保留未包含的词库；同名词按语言和语境区分，匹配词条采用导入值。',
            隐私范围: '不导入或导出服务密钥、账号、会话和缓存正文。',
          },
        },
      ];
      let choice: unknown;
      try {
        choice = await choose({ local: rows(local), remote: rows(imported) });
      } catch {
        await call({ action: 'cancel', planId: result.planId });
        return fail();
      }
      if (choice !== 'localOverrideRemote' && choice !== 'remoteOverrideLocal') {
        await call({ action: 'cancel', planId: result.planId });
        return 'cancelled';
      }
      result = await call({ action: 'commit', planId: result.planId, choice });
    }
    if (result.status === 'committed') {
      pending(result);
      // Refresh failure must not misreport an already committed state as a failed import.
      try {
        await onCommitted();
      } catch {
        /* The next read still obtains the canonical committed state. */
      }
      return 'committed';
    }
    if (result.status === 'unknown') {
      onUnknown(pending(result));
      return 'unknown';
    }
    if (['cancelled', 'unchanged', 'exported', 'export-unknown'].includes(String(result.status)))
      return String(result.status);
    return fail();
  };
  const history = async (kind: 'settings' | 'glossary') => {
    const items: Record<string, unknown>[] = [];
    const ids = new Set<string>();
    let total = 0;
    for (let offset = 0; offset < 1280; offset += 50) {
      const result = await call({ action: 'listHistory', kind, offset });
      if (
        result.status !== 'history' ||
        result.kind !== kind ||
        !Number.isSafeInteger(result.total) ||
        Number(result.total) < 0 ||
        Number(result.total) > (kind === 'settings' ? 10 : 1280) ||
        !Array.isArray(result.items) ||
        result.items.length > 50 ||
        (offset !== 0 && result.total !== total)
      )
        return fail();
      total = Number(result.total);
      for (const input of result.items) {
        const item = record(input);
        if (typeof item.historyId !== 'string' || ids.has(item.historyId)) return fail();
        ids.add(item.historyId);
        items.push(item);
      }
      if (items.length === total) return items;
      if (result.items.length !== 50 || items.length > total) return fail();
    }
    return fail();
  };
  return Object.freeze({ call, run, history });
}

export function isLocalBackupRoute(url: string): boolean {
  return url === 'aibrowse-translation-ui://client/options.html#import_export';
}

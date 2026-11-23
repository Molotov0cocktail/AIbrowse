import { describe, expect, it, vi } from 'vitest';
import { patchGlossaryFileUi, runGlossaryFileAction } from './ui-glossary-file-patch';

describe('原术语CSV固定文件回调', () => {
  it('saved仅等待canonical刷新一次，不二次保存', async () => {
    let finish!: () => void;
    const term = { id: 'custom-fixture', glossaries: [{ k: 'nebula', v: '星云' }] };
    const request = vi.fn(async () => ({
      ok: true,
      data: { status: 'saved', term, hash: 'a'.repeat(64) },
    }));
    const saved = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const error = vi.fn();
    let settled = false;
    const work = runGlossaryFileAction('replace', 'custom-fixture', request, saved, error).then(
      (value) => {
        settled = true;
        return value;
      },
    );
    await vi.waitFor(() => expect(saved).toHaveBeenCalledExactlyOnceWith(term));
    expect(settled).toBe(false);
    finish();
    expect(await work).toBe(true);
    expect(request).toHaveBeenCalledExactlyOnceWith({
      payload: { method: 'glossaryFile', data: { kind: 'replace', id: 'custom-fixture' } },
    });
    expect(error).not.toHaveBeenCalled();
  });
  it('取消无刷新无假成功；错误/错ID/错status均受控提示', async () => {
    for (const value of [
      { ok: true, data: { status: 'cancelled' } },
      { ok: false },
      { ok: true, data: { status: 'exported' } },
      { ok: true, data: { status: 'saved', term: { id: 'custom-other' }, hash: 'a'.repeat(64) } },
    ]) {
      const saved = vi.fn(),
        error = vi.fn();
      expect(
        await runGlossaryFileAction('replace', 'default', async () => value, saved, error),
      ).toBe(false);
      expect(saved).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledTimes(value.ok && value.data?.status === 'cancelled' ? 0 : 1);
    }
  });
  it('export不刷新；RPC异常不回显正文', async () => {
    const saved = vi.fn(),
      error = vi.fn();
    expect(
      await runGlossaryFileAction(
        'export',
        'default',
        async () => ({ ok: true, data: { status: 'exported' } }),
        saved,
        error,
      ),
    ).toBe(true);
    expect(saved).not.toHaveBeenCalled();
    await runGlossaryFileAction(
      'create',
      undefined,
      async () => {
        throw Error('private');
      },
      saved,
      error,
    );
    expect(error).toHaveBeenCalledExactlyOnceWith();
  });
  it('非固定原资产不能生成补丁', () => {
    expect(() => patchGlossaryFileUi('(()=>{})()')).toThrow('身份');
  });
});

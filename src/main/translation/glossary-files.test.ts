import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranslationGlossaryStore, glossaryHash } from './glossary-store';
import {
  GlossaryFileService,
  GlossaryFileError,
  type GlossaryFileContext,
  type GlossaryFileDialogs,
} from './glossary-files';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-glossary-files-'));
  roots.push(root);
  const store = new TranslationGlossaryStore(path.join(root, 'store.json'));
  const saved = store.save({
    term: {
      id: 'custom-existing',
      author: 'self',
      name: '原库',
      description: '保留',
      matches: ['*'],
      glossaries: [{ k: 'old', v: '旧' }],
    },
    expectedHash: null,
  });
  if (saved.status !== 'saved') throw Error('fixture');
  const input = path.join(root, '导入.csv');
  const output = path.join(root, '导出.csv');
  fs.writeFileSync(input, 'source,target,tgt_lng\nnew,新,zh-CN');
  let current = true;
  const hashes = new Map([[saved.term.id, saved.hash]]);
  const onSaved = vi.fn((term, hash: string) => {
    hashes.set(term.id, hash);
  });
  const context: GlossaryFileContext = {
    key: {},
    isCurrent: () => current,
    observedHash: (id) => hashes.get(id) ?? null,
    onSaved,
  };
  const dialogs: GlossaryFileDialogs = {
    openCsv: vi.fn(async () => input),
    saveCsv: vi.fn(async () => output),
    chooseFormulaImport: vi.fn(async () => 'preserve' as const),
  };
  const service = new GlossaryFileService({ store, dialogs });
  return {
    root,
    store,
    saved,
    input,
    output,
    hashes,
    context,
    dialogs,
    service,
    onSaved,
    retire: () => {
      current = false;
    },
  };
}

it('创建由main生成id和库名；详情直接CAS一次替换并保留metadata', async () => {
  const f = fixture();
  const created = await f.service.run({ kind: 'create' }, f.context);
  expect(created.status).toBe('saved');
  if (created.status !== 'saved') throw Error('fixture');
  expect(created.term).toMatchObject({
    id: expect.stringMatching(/^custom-[a-f0-9-]{36}$/),
    name: '导入',
    matches: ['*'],
    active: true,
    author: 'self',
    useTermNameAsDomain: false,
    description: '',
    glossaries: [{ k: 'new', v: '新', tl: 'zh-CN' }],
  });
  const replaced = await f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context);
  expect(replaced.status).toBe('saved');
  expect(f.store.get(f.saved.term.id)).toMatchObject({
    name: '原库',
    description: '保留',
    glossaries: [{ k: 'new', v: '新', tl: 'zh-CN' }],
  });
  expect(f.onSaved).toHaveBeenCalledTimes(2);
});

it('取消选择、取消公式决策和过期窗口均不修改Store', async () => {
  const f = fixture();
  const before = fs.readFileSync(path.join(f.root, 'store.json'));
  vi.mocked(f.dialogs.openCsv).mockResolvedValueOnce(null);
  expect(await f.service.run({ kind: 'create' }, f.context)).toEqual({ status: 'cancelled' });
  fs.writeFileSync(f.input, "'=1,b");
  vi.mocked(f.dialogs.chooseFormulaImport).mockResolvedValueOnce('cancel');
  expect(await f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context)).toEqual({
    status: 'cancelled',
  });
  const waiting = deferred<string | null>();
  vi.mocked(f.dialogs.openCsv).mockReturnValueOnce(waiting.promise);
  const operation = f.service.run({ kind: 'create' }, f.context);
  f.retire();
  waiting.resolve(f.input);
  await expect(operation).rejects.toThrow(GlossaryFileError);
  expect(fs.readFileSync(path.join(f.root, 'store.json'))).toEqual(before);
  expect(f.onSaved).not.toHaveBeenCalled();
});

it('慢dialog之后编辑或删除重建ABA均冲突，不刷新观察hash', async () => {
  for (const aba of [false, true]) {
    const f = fixture();
    const waiting = deferred<string | null>();
    vi.mocked(f.dialogs.openCsv).mockReturnValueOnce(waiting.promise);
    const operation = f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context);
    if (aba) {
      f.store.delete(f.saved.term.id, f.saved.hash);
      f.store.save({ term: f.saved.term, expectedHash: null });
    } else
      f.store.save({ term: { ...f.saved.term, name: '另一个写者' }, expectedHash: f.saved.hash });
    const after = f.store.get(f.saved.term.id);
    waiting.resolve(f.input);
    await expect(operation).rejects.toThrow(GlossaryFileError);
    expect(f.store.get(f.saved.term.id)).toEqual(after);
    expect(f.hashes.get(f.saved.term.id)).toBe(f.saved.hash);
  }
});

it('同窗口互斥、不同窗口可独立操作，失败后释放busy', async () => {
  const f = fixture();
  const waiting = deferred<string | null>();
  vi.mocked(f.dialogs.openCsv).mockReturnValueOnce(waiting.promise).mockResolvedValueOnce(null);
  const operation = f.service.run({ kind: 'create' }, f.context);
  await expect(f.service.run({ kind: 'create' }, f.context)).rejects.toThrow(GlossaryFileError);
  expect(await f.service.run({ kind: 'create' }, { ...f.context, key: {} })).toEqual({
    status: 'cancelled',
  });
  waiting.resolve(null);
  expect(await operation).toEqual({ status: 'cancelled' });
  await expect(f.service.run({ kind: 'create' }, f.context)).resolves.toMatchObject({
    status: 'saved',
  });
});

it('公式选择显式保留或恢复，GBK经主进程解析，不接收renderer文件内容', async () => {
  const f = fixture();
  fs.writeFileSync(f.input, "'=1,'+2");
  await f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context);
  expect(f.store.get(f.saved.term.id)?.glossaries).toEqual([{ k: "'=1", v: "'+2" }]);
  vi.mocked(f.dialogs.chooseFormulaImport).mockResolvedValueOnce('restoreSafeExport');
  await f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context);
  expect(f.store.get(f.saved.term.id)?.glossaries).toEqual([{ k: '=1', v: '+2' }]);
  fs.writeFileSync(f.input, Buffer.from([0x61, 0x2c, 0xd6, 0xd0]));
  await f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context);
  expect(f.store.get(f.saved.term.id)?.glossaries).toEqual([{ k: 'a', v: '中' }]);
  await expect(
    f.service.run({ kind: 'create', contents: 'a,b' } as { kind: 'create' }, f.context),
  ).rejects.toThrow(GlossaryFileError);
});

it('公式dialog期间文件变化或窗口退役，拒绝晚结果', async () => {
  for (const retired of [false, true]) {
    const f = fixture();
    fs.writeFileSync(f.input, "'=1,b");
    vi.mocked(f.dialogs.chooseFormulaImport).mockImplementationOnce(async () => {
      if (retired) f.retire();
      else fs.writeFileSync(f.input, 'changed,content');
      return 'preserve';
    });
    await expect(
      f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context),
    ).rejects.toThrow(GlossaryFileError);
    expect(glossaryHash(f.store.get(f.saved.term.id))).toBe(f.saved.hash);
  }
});

it('读取拒绝hardlink、超量、额外列、空词表和非csv/txt文件', async () => {
  const f = fixture();
  const link = path.join(f.root, 'linked.csv');
  fs.linkSync(f.input, link);
  await expect(f.service.run({ kind: 'create' }, f.context)).rejects.toThrow(GlossaryFileError);
  fs.unlinkSync(link);
  for (const value of ['a,b,c,d', 'source,target,tgt_lng', 'x'.repeat(8 * 1024 * 1024 + 1)]) {
    fs.writeFileSync(f.input, value);
    await expect(f.service.run({ kind: 'create' }, f.context)).rejects.toThrow(GlossaryFileError);
  }
  const nonCsv = path.join(f.root, 'file.json');
  fs.writeFileSync(nonCsv, 'a,b');
  vi.mocked(f.dialogs.openCsv).mockResolvedValue(nonCsv);
  await expect(f.service.run({ kind: 'create' }, f.context)).rejects.toThrow(GlossaryFileError);
});

it('导出只取Store、保护公式且不改变原库；取消不创建文件', async () => {
  const f = fixture();
  const result = f.store.save({
    term: { ...f.saved.term, glossaries: [{ k: '=1', v: '+2', domain: '不导出' }] },
    expectedHash: f.saved.hash,
  });
  if (result.status !== 'saved') throw Error('fixture');
  f.hashes.set(result.term.id, result.hash);
  vi.mocked(f.dialogs.saveCsv).mockResolvedValueOnce(null);
  expect(await f.service.run({ kind: 'export', id: result.term.id }, f.context)).toEqual({
    status: 'cancelled',
  });
  expect(fs.existsSync(f.output)).toBe(false);
  expect(await f.service.run({ kind: 'export', id: result.term.id }, f.context)).toEqual({
    status: 'exported',
  });
  expect(fs.readFileSync(f.output, 'utf8')).toBe("source,target,tgt_lng\r\n'=1,'+2,");
  expect(f.store.get(result.term.id)).toEqual(result.term);
  expect(f.onSaved).not.toHaveBeenCalled();
});

it('导出慢dialog后hash变化、退役、目标hardlink拒绝', async () => {
  const f = fixture();
  const waiting = deferred<string | null>();
  vi.mocked(f.dialogs.saveCsv).mockReturnValueOnce(waiting.promise);
  const operation = f.service.run({ kind: 'export', id: f.saved.term.id }, f.context);
  f.store.save({ term: { ...f.saved.term, name: '变化' }, expectedHash: f.saved.hash });
  waiting.resolve(f.output);
  await expect(operation).rejects.toThrow(GlossaryFileError);
  expect(fs.existsSync(f.output)).toBe(false);
  const current = f.store.get(f.saved.term.id)!;
  f.hashes.set(current.id, glossaryHash(current));
  fs.writeFileSync(f.output, '原件');
  const link = path.join(f.root, 'another.csv');
  fs.linkSync(f.output, link);
  await expect(f.service.run({ kind: 'export', id: current.id }, f.context)).rejects.toThrow(
    GlossaryFileError,
  );
  expect(fs.readFileSync(f.output, 'utf8')).toBe('原件');
});

it.each(['fsyncSync', 'renameSync'] as const)(
  '导出%s失败保留旧目标及失败临时原件，错误无路径',
  async (method) => {
    const f = fixture();
    fs.writeFileSync(f.output, '原件');
    vi.spyOn(fs, method).mockImplementationOnce(() => {
      throw Error('synthetic private path ' + f.root);
    });
    let caught: unknown;
    try {
      await f.service.run({ kind: 'export', id: f.saved.term.id }, f.context);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GlossaryFileError);
    expect(String(caught)).not.toContain(f.root);
    expect(fs.readFileSync(f.output, 'utf8')).toBe('原件');
    expect(fs.readdirSync(f.root).some((file) => file.includes('.tmp-'))).toBe(true);
  },
);

it('目标在fsync后变化时不覆盖', async () => {
  const f = fixture();
  fs.writeFileSync(f.output, '原件');
  const sync = fs.fsyncSync;
  vi.spyOn(fs, 'fsyncSync').mockImplementationOnce((fd) => {
    sync(fd);
    fs.writeFileSync(f.output, '其他写者');
  });
  await expect(f.service.run({ kind: 'export', id: f.saved.term.id }, f.context)).rejects.toThrow(
    GlossaryFileError,
  );
  expect(fs.readFileSync(f.output, 'utf8')).toBe('其他写者');
});

it('选定路径的父目录junction拒绝，原件不变', async () => {
  const f = fixture();
  const real = path.join(f.root, 'real');
  const linked = path.join(f.root, 'linked');
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, 'input.csv'), 'a,b');
  fs.symlinkSync(real, linked, 'junction');
  vi.mocked(f.dialogs.openCsv).mockResolvedValue(path.join(linked, 'input.csv'));
  await expect(f.service.run({ kind: 'create' }, f.context)).rejects.toThrow(GlossaryFileError);
  vi.mocked(f.dialogs.saveCsv).mockResolvedValue(path.join(linked, 'output.csv'));
  await expect(f.service.run({ kind: 'export', id: f.saved.term.id }, f.context)).rejects.toThrow(
    GlossaryFileError,
  );
  expect(fs.readdirSync(real)).toEqual(['input.csv']);
});

it('文件在打开期间变化，拒绝读取和保存', async () => {
  const f = fixture();
  const open = fs.openSync;
  vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
    const fd = open(file, flags, mode);
    if (file === f.input) fs.writeFileSync(f.input, 'changed,different');
    return fd;
  });
  await expect(f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context)).rejects.toThrow(
    GlossaryFileError,
  );
  expect(f.onSaved).not.toHaveBeenCalled();
});

it('导出fsync后窗口退役不写目标；调用方通知异常不能掩盖已成功保存', async () => {
  const f = fixture();
  fs.writeFileSync(f.output, '原件');
  const sync = fs.fsyncSync;
  vi.spyOn(fs, 'fsyncSync').mockImplementationOnce((fd) => {
    sync(fd);
    f.retire();
  });
  await expect(f.service.run({ kind: 'export', id: f.saved.term.id }, f.context)).rejects.toThrow(
    GlossaryFileError,
  );
  expect(fs.readFileSync(f.output, 'utf8')).toBe('原件');
  const other = fixture();
  other.onSaved.mockImplementationOnce(() => {
    throw Error('internal callback');
  });
  expect(await other.service.run({ kind: 'create' }, other.context)).toMatchObject({
    status: 'saved',
  });
});

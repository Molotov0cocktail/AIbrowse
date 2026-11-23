import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  GlossaryFileError,
  GlossaryFileService,
  type GlossaryFileContext,
  type GlossaryFileDialogs,
} from '../../src/main/translation/glossary-files';
import { TranslationGlossaryStore, glossaryHash } from '../../src/main/translation/glossary-store';
import { parseGlossaryCsv, serializeGlossaryCsv } from '../../src/main/translation/glossary-csv';

// Preserve synthetic failures, competing writes, and temporary files as review evidence.
const evidence = path.resolve(
  'log',
  'translation-integration-20261107',
  'csv-files-independent-' + randomUUID(),
);
fs.mkdirSync(evidence, { recursive: true });
afterEach(() => vi.restoreAllMocks());
function fixture() {
  const root = fs.mkdtempSync(path.join(evidence, 'case-'));
  const storeFile = path.join(root, 'store.json');
  const store = new TranslationGlossaryStore(storeFile);
  const saved = store.save({
    term: {
      id: 'custom-review',
      author: 'self',
      name: '合成审核',
      description: '保留元数据',
      matches: ['https://fixture.invalid/*'],
      active: false,
      useTermNameAsDomain: true,
      langs: ['en'],
      order: 17,
      suffix: '领域',
      i18ns: { en: { name: 'Synthetic', description: 'Original' } },
      glossaries: [{ k: 'original', v: '原词', tl: 'zh-CN', domain: 'domain' }],
    },
    expectedHash: null,
  });
  if (saved.status !== 'saved') throw Error('合成夹具失败');
  const input = path.join(root, 'input.csv');
  const output = path.join(root, 'output.csv');
  fs.writeFileSync(input, 'source,target,tgt_lng\r\nnew,新,zh-CN');
  fs.writeFileSync(output, '原始导出目标');
  const initial = fs.readFileSync(storeFile);
  let current = true;
  const hashes = new Map([[saved.term.id, saved.hash]]);
  const context: GlossaryFileContext = {
    key: {},
    isCurrent: () => current,
    observedHash: (id) => hashes.get(id) ?? null,
    onSaved: vi.fn((term, hash) => hashes.set(term.id, hash)),
  };
  const dialogs: GlossaryFileDialogs = {
    openCsv: vi.fn(async () => input),
    saveCsv: vi.fn(async () => output),
    chooseFormulaImport: vi.fn(async () => 'preserve' as const),
  };
  const service = new GlossaryFileService({ store, dialogs });
  return {
    root,
    storeFile,
    store,
    saved,
    input,
    output,
    initial,
    hashes,
    context,
    dialogs,
    service,
    retire: () => {
      current = false;
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function reject(operation: Promise<unknown>, code?: GlossaryFileError['code']) {
  let caught: unknown;
  try {
    await operation;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(GlossaryFileError);
  if (!(caught instanceof GlossaryFileError)) throw Error('未返回受控错误');
  if (code) expect(caught.code).toBe(code);
  expect(caught.message).toBe('术语文件操作失败：' + caught.code);
}

it('独立：整库替换保留所有元数据，重复词及多语言完整保留', async () => {
  const f = fixture();
  fs.writeFileSync(f.input, 'a,b,en\na,b,fr\na,b,en\n" x,y ","line1\nline2",zh-CN');
  await f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context);
  const after = f.store.get(f.saved.term.id)!;
  const { glossaries: oldEntries, lastUserOpTime: oldClock, ...metadata } = f.saved.term;
  const { glossaries: newEntries, lastUserOpTime: newClock, ...afterMetadata } = after;
  expect(afterMetadata).toEqual(metadata);
  expect(newEntries).toHaveLength(4);
  expect(newEntries![3]).toEqual({ k: ' x,y ', v: 'line1\nline2', tl: 'zh-CN' });
  expect(newClock).not.toBe(oldClock);
  expect(oldEntries).toHaveLength(1);
});

it.each(['read', 'openedStat', 'finalStat'] as const)(
  '独立：读取%s故障关闭实际句柄且原Store字节不变',
  async (point) => {
    const f = fixture();
    const open = fs.openSync;
    let selectedFd = -1;
    vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
      const fd = open(file, flags, mode);
      if (file === f.input) selectedFd = fd;
      return fd;
    });
    const read = fs.readSync;
    vi.spyOn(fs, 'readSync').mockImplementation((fd, ...args) => {
      if (fd === selectedFd && point === 'read') throw Error('合成私有路径 ' + f.root);
      return Reflect.apply(read, fs, [fd, ...args]) as number;
    });
    const stat = fs.fstatSync;
    let hits = 0;
    vi.spyOn(fs, 'fstatSync').mockImplementation((fd) => {
      if (
        fd === selectedFd &&
        ++hits === (point === 'openedStat' ? 1 : point === 'finalStat' ? 2 : -1)
      )
        throw Error('合成私有路径 ' + f.root);
      return stat(fd);
    });
    await reject(f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context), 'io');
    vi.restoreAllMocks();
    expect(selectedFd).toBeGreaterThanOrEqual(0);
    expect(() => fs.fstatSync(selectedFd)).toThrow();
    expect(fs.readFileSync(f.storeFile)).toEqual(f.initial);
    expect(f.context.onSaved).not.toHaveBeenCalled();
  },
);

it('独立：打开后路径替换为同尺寸新inode，关闭旧句柄并拒绝读取', async () => {
  const f = fixture();
  const open = fs.openSync;
  let selectedFd = -1;
  const original = fs.readFileSync(f.input);
  vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
    const fd = open(file, flags, mode);
    if (file === f.input && selectedFd === -1) {
      selectedFd = fd;
      fs.renameSync(f.input, f.input + '.old');
      fs.writeFileSync(f.input, original);
    }
    return fd;
  });
  await reject(f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context), 'conflict');
  vi.restoreAllMocks();
  expect(() => fs.fstatSync(selectedFd)).toThrow();
  expect(fs.readFileSync(f.storeFile)).toEqual(f.initial);
  expect(fs.readFileSync(f.input + '.old')).toEqual(original);
});

it.each(['overwrite', 'truncate', 'grow'] as const)(
  '独立：读取期间%s导致整次拒绝',
  async (change) => {
    const f = fixture();
    const open = fs.openSync;
    let selectedFd = -1;
    vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
      const fd = open(file, flags, mode);
      if (file === f.input) selectedFd = fd;
      return fd;
    });
    const read = fs.readSync;
    let changed = false;
    vi.spyOn(fs, 'readSync').mockImplementation((fd, ...args) => {
      const count = Reflect.apply(read, fs, [fd, ...args]) as number;
      if (fd === selectedFd && !changed) {
        changed = true;
        if (change === 'truncate') fs.truncateSync(f.input, 1);
        else if (change === 'grow') fs.appendFileSync(f.input, '\na,b');
        else fs.writeFileSync(f.input, Buffer.alloc(fs.statSync(f.input).size, 65));
      }
      return count;
    });
    await reject(f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context), 'conflict');
    vi.restoreAllMocks();
    expect(changed).toBe(true);
    expect(() => fs.fstatSync(selectedFd)).toThrow();
    expect(fs.readFileSync(f.storeFile)).toEqual(f.initial);
  },
);

it('独立：公式决策中两个窗口竞争，一次保存后旧观察不再提交', async () => {
  const f = fixture();
  fs.writeFileSync(f.input, "'=1,'+2");
  const waiting = deferred<'preserve'>();
  vi.mocked(f.dialogs.chooseFormulaImport).mockReturnValueOnce(waiting.promise);
  const first = f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context);
  // Let the first operation reach the second native dialog.
  await Promise.resolve();
  const otherContext = { ...f.context, key: {} };
  await expect(
    f.service.run({ kind: 'replace', id: f.saved.term.id }, otherContext),
  ).resolves.toMatchObject({ status: 'saved' });
  const committed = fs.readFileSync(f.storeFile);
  waiting.resolve('preserve');
  await reject(first, 'conflict');
  expect(fs.readFileSync(f.storeFile)).toEqual(committed);
  expect(f.context.onSaved).toHaveBeenCalledTimes(1);
});

it('独立：公式决策期间父目录换为junction，原Store及两个输入原件不变', async () => {
  const f = fixture();
  const selectedDirectory = path.join(f.root, 'selected');
  const movedDirectory = path.join(f.root, 'moved');
  const replacementDirectory = path.join(f.root, 'replacement');
  fs.mkdirSync(selectedDirectory);
  fs.mkdirSync(replacementDirectory);
  const input = path.join(selectedDirectory, 'input.csv');
  fs.writeFileSync(input, "'=1,b");
  fs.writeFileSync(path.join(replacementDirectory, 'input.csv'), 'foreign,value');
  vi.mocked(f.dialogs.openCsv).mockResolvedValue(input);
  vi.mocked(f.dialogs.chooseFormulaImport).mockImplementationOnce(async () => {
    fs.renameSync(selectedDirectory, movedDirectory);
    fs.symlinkSync(replacementDirectory, selectedDirectory, 'junction');
    return 'preserve';
  });
  await reject(f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context), 'unsafe-path');
  expect(fs.readFileSync(f.storeFile)).toEqual(f.initial);
  expect(fs.readFileSync(path.join(movedDirectory, 'input.csv'), 'utf8')).toBe("'=1,b");
  expect(fs.readFileSync(path.join(replacementDirectory, 'input.csv'), 'utf8')).toBe(
    'foreign,value',
  );
});

it.each(['cancel', 'retire', 'deleteRecreate'] as const)(
  '独立：公式决策%s不保存陈旧结果',
  async (action) => {
    const f = fixture();
    fs.writeFileSync(f.input, "'=1,b");
    vi.mocked(f.dialogs.chooseFormulaImport).mockImplementationOnce(async () => {
      if (action === 'retire') f.retire();
      if (action === 'deleteRecreate') {
        expect(f.store.delete(f.saved.term.id, f.saved.hash).status).toBe('deleted');
        expect(f.store.save({ term: f.saved.term, expectedHash: null }).status).toBe('saved');
      }
      return action === 'cancel' ? 'cancel' : 'preserve';
    });
    const operation = f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context);
    if (action === 'cancel') expect(await operation).toEqual({ status: 'cancelled' });
    else await reject(operation, action === 'retire' ? 'retired' : 'conflict');
    if (action !== 'deleteRecreate') expect(fs.readFileSync(f.storeFile)).toEqual(f.initial);
    else expect(f.store.get(f.saved.term.id)?.glossaries).toEqual(f.saved.term.glossaries);
    expect(f.context.onSaved).not.toHaveBeenCalled();
  },
);

it.each(['missingTargetCreated', 'parentMoved', 'storeChanged', 'temporaryReplaced'] as const)(
  '独立：fsync后的%s拒绝覆盖，保留竞争写者及临时原件',
  async (action) => {
    const f = fixture();
    const directory = path.join(f.root, 'export');
    const moved = path.join(f.root, 'export-moved');
    fs.mkdirSync(directory);
    const output = path.join(directory, 'output.csv');
    if (action !== 'missingTargetCreated') fs.writeFileSync(output, '选定原件');
    vi.mocked(f.dialogs.saveCsv).mockResolvedValue(output);
    let pendingMoveFd = -1;
    const close = fs.closeSync;
    vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      close(fd);
      if (fd === pendingMoveFd) {
        pendingMoveFd = -1;
        fs.renameSync(directory, moved);
        fs.mkdirSync(directory);
        fs.writeFileSync(output, '新目录竞争目标');
      }
    });
    const sync = fs.fsyncSync;
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce((fd) => {
      sync(fd);
      if (action === 'missingTargetCreated') fs.writeFileSync(output, '新竞争目标');
      else if (action === 'parentMoved') {
        // Windows denies moving this directory until its open child handle closes.
        pendingMoveFd = fd;
      } else if (action === 'storeChanged') {
        const saved = f.store.save({
          term: { ...f.saved.term, name: '并发改名' },
          expectedHash: f.saved.hash,
        });
        expect(saved.status).toBe('saved');
      } else {
        const temporary = path.join(
          directory,
          fs.readdirSync(directory).find((name) => name.includes('.tmp-'))!,
        );
        fs.renameSync(temporary, temporary + '.original');
        fs.writeFileSync(temporary, '替换临时内容');
      }
    });
    await reject(f.service.run({ kind: 'export', id: f.saved.term.id }, f.context), 'conflict');
    expect(fs.readFileSync(output, 'utf8')).toBe(
      action === 'missingTargetCreated'
        ? '新竞争目标'
        : action === 'parentMoved'
          ? '新目录竞争目标'
          : '选定原件',
    );
    expect(
      fs
        .readdirSync(action === 'parentMoved' ? moved : directory)
        .some((name) => name.includes('.tmp-')),
    ).toBe(true);
  },
);

it.each(['writeFileSync', 'fsyncSync', 'renameSync'] as const)(
  '独立：导出%s失败关闭句柄，原件保留且错误无路径',
  async (point) => {
    const f = fixture();
    const open = fs.openSync;
    let exportFd = -1;
    vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
      const fd = open(file, flags, mode);
      if (String(file).startsWith(f.output + '.tmp-')) exportFd = fd;
      return fd;
    });
    if (point === 'writeFileSync') {
      const write = fs.writeFileSync;
      vi.spyOn(fs, point).mockImplementation((file, data, options) => {
        if (file === exportFd) throw Error('路径秘密 ' + f.root);
        write(file, data, options);
      });
    } else
      vi.spyOn(fs, point).mockImplementationOnce(() => {
        throw Error('路径秘密 ' + f.root);
      });
    await reject(f.service.run({ kind: 'export', id: f.saved.term.id }, f.context), 'io');
    vi.restoreAllMocks();
    expect(exportFd).toBeGreaterThanOrEqual(0);
    expect(() => fs.fstatSync(exportFd)).toThrow();
    expect(fs.readFileSync(f.output, 'utf8')).toBe('原始导出目标');
    expect(fs.readdirSync(f.root).some((name) => name.includes('.tmp-'))).toBe(true);
  },
);

it('独立：Windows原有目标原子替换成功，导出时不写Store', async () => {
  const f = fixture();
  const before = fs.statSync(f.output);
  await expect(f.service.run({ kind: 'export', id: f.saved.term.id }, f.context)).resolves.toEqual({
    status: 'exported',
  });
  expect(fs.statSync(f.output).ino).not.toBe(before.ino);
  expect(parseGlossaryCsv(fs.readFileSync(f.output)).glossaries).toEqual([
    { k: 'original', v: '原词', tl: 'zh-CN' },
  ]);
  expect(fs.readFileSync(f.storeFile)).toEqual(f.initial);
  expect(fs.readdirSync(f.root).some((name) => name.includes('.tmp-'))).toBe(false);
});

it.each(['extra', 'getter', 'inherited', 'path'] as const)(
  '独立：非闭合%s请求在dialog前拒绝且无getter执行',
  async (variant) => {
    const f = fixture();
    let reads = 0;
    const request =
      variant === 'extra'
        ? { kind: 'create', file: f.input }
        : variant === 'getter'
          ? {
              get kind() {
                reads++;
                return 'create';
              },
            }
          : variant === 'inherited'
            ? (Object.create({ kind: 'create' }) as object)
            : { kind: 'replace', id: '../../store.json' };
    await reject(f.service.run(request as { kind: 'create' }, f.context), 'invalid');
    expect(reads).toBe(0);
    expect(f.dialogs.openCsv).not.toHaveBeenCalled();
    expect(fs.readFileSync(f.storeFile)).toEqual(f.initial);
  },
);

it('独立：Store总条数预算在CSV小文件导入时仍生效，旧字节不变', async () => {
  const f = fixture();
  for (const id of ['custom-budget1', 'custom-budget2']) {
    const result = f.store.save({
      term: {
        id,
        author: 'self',
        name: id,
        glossaries: Array.from({ length: id.endsWith('1') ? 10000 : 9999 }, () => ({
          k: 'a',
          v: '',
        })),
      },
      expectedHash: null,
    });
    expect(result.status).toBe('saved');
  }
  const before = fs.readFileSync(f.storeFile);
  fs.writeFileSync(f.input, 'one,1\ntwo,2');
  await reject(f.service.run({ kind: 'replace', id: f.saved.term.id }, f.context));
  expect(fs.readFileSync(f.storeFile)).toEqual(before);
  expect(glossaryHash(f.store.get(f.saved.term.id))).toBe(f.saved.hash);
});

it('独立：危险字段完整保护而固定三列可无损显式还原', () => {
  const values = [
    '\ufeff=1',
    '\u2003+1',
    '\u001f@SUM(A1)',
    '\u007ftext',
    '\u0085text',
    ' =1\nmore',
    "'=literal",
    '普通',
    '"quoted",comma',
  ];
  const entries = values.map((k, index) => ({
    k,
    v: values[(index + 1) % values.length]!,
    tl: 'zh-CN',
  }));
  const output = serializeGlossaryCsv(entries);
  // A literal safety-looking apostrophe is deliberately ambiguous; preserve mode must keep it.
  expect(parseGlossaryCsv(output).glossaries[6]?.k).toBe("'=literal");
  const restored = parseGlossaryCsv(output, 'restoreSafeExport').glossaries;
  expect(restored.slice(0, 5).map((entry) => entry.k)).toEqual(values.slice(0, 5));
  expect(restored[7]?.k).toBe('普通');
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  LOCAL_BACKUP_FILE_BYTES,
  LocalBackupFileError,
  readLocalBackupFile,
  writeLocalBackupFile,
} from './local-backup-files';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    const resolved = fs.realpathSync(root);
    if (
      path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) ||
      !path.basename(resolved).startsWith('aibrowse-backup-files-')
    )
      throw Error('测试清理路径越界');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-backup-files-'));
  roots.push(root);
  const file = path.join(root, '备份.json');
  fs.writeFileSync(file, '{"old":true}');
  return { root, file, bytes: Buffer.from('{"safe":"仅合成词库"}') };
}
const code = (action: () => unknown, expected: LocalBackupFileError['code']) => {
  try {
    action();
    expect.fail('应拒绝该文件操作');
  } catch (error) {
    expect(error).toBeInstanceOf(LocalBackupFileError);
    expect((error as LocalBackupFileError).code).toBe(expected);
    expect((error as Error).message).not.toMatch(/aibrowse-backup-files|仅合成词库/);
  }
};
it('完整读写字节；导入读取收据拒绝后续文件改动', () => {
  const f = fixture();
  const before = readLocalBackupFile(f.file);
  expect(Buffer.from(before.bytes).toString()).toBe('{"old":true}');
  writeLocalBackupFile(f.file, f.bytes, () => true);
  code(before.revalidate, 'conflict');
  expect(Buffer.from(readLocalBackupFile(f.file).bytes)).toEqual(f.bytes);
  const newFile = path.join(f.root, '新文件.json');
  writeLocalBackupFile(newFile, f.bytes, () => true);
  expect(fs.readFileSync(newFile)).toEqual(f.bytes);
  expect(fs.readdirSync(f.root).filter((name) => name.includes('.tmp-'))).toEqual([]);
});
it('拒绝相对/UNC/ADS/回退/错扩展与目录，不读写已有目标', () => {
  const f = fixture();
  for (const value of [
    'relative.json',
    '\\\\server\\share\\a.json',
    f.file + ':secret.json',
    path.join(f.root, 'a') + '/../a.json',
    f.file + '.txt',
    f.root + '.json\\..\\x.json',
  ]) {
    code(() => readLocalBackupFile(value), 'unsafe-path');
    code(() => writeLocalBackupFile(value, f.bytes, () => true), 'unsafe-path');
  }
  expect(fs.readFileSync(f.file, 'utf8')).toBe('{"old":true}');
});
it('硬链接和目录junction拒绝，未通过父路径身份不能消费JSON', () => {
  const f = fixture();
  const linked = path.join(f.root, '硬链接.json');
  fs.linkSync(f.file, linked);
  code(() => readLocalBackupFile(linked), 'unsafe-path');
  code(() => writeLocalBackupFile(linked, f.bytes, () => true), 'unsafe-path');
  const directory = path.join(f.root, '原目录');
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'a.json'), '{}');
  const junction = path.join(f.root, '链接目录');
  fs.symlinkSync(directory, junction, 'junction');
  code(() => readLocalBackupFile(path.join(junction, 'a.json')), 'unsafe-path');
  fs.unlinkSync(junction);
});
it('读取和写入在分配/发布前执行12MiB边界', () => {
  const f = fixture();
  fs.truncateSync(f.file, LOCAL_BACKUP_FILE_BYTES + 1);
  code(() => readLocalBackupFile(f.file), 'budget');
  code(
    () => writeLocalBackupFile(f.file, new Uint8Array(LOCAL_BACKUP_FILE_BYTES + 1), () => true),
    'budget',
  );
  expect(fs.readdirSync(f.root)).toEqual(['备份.json']);
});
it('读取过程文件被扩展则拒绝，并关闭唯一读句柄', () => {
  const f = fixture();
  const read = fs.readSync;
  let changed = false;
  const close = vi.spyOn(fs, 'closeSync');
  vi.spyOn(fs, 'readSync').mockImplementation((...args: Parameters<typeof fs.readSync>) => {
    const result = Reflect.apply(read, fs, args);
    if (!changed) {
      changed = true;
      fs.appendFileSync(f.file, ' ');
    }
    return result;
  });
  code(() => readLocalBackupFile(f.file), 'conflict');
  expect(close).toHaveBeenCalled();
});
it('发布前退役保留旧文件与失败临时原件；初始退役不写任何文件', () => {
  const f = fixture();
  code(() => writeLocalBackupFile(f.file, f.bytes, () => false), 'retired');
  expect(fs.readdirSync(f.root)).toEqual(['备份.json']);
  let calls = 0;
  code(() => writeLocalBackupFile(f.file, f.bytes, () => ++calls === 1), 'retired');
  expect(fs.readFileSync(f.file, 'utf8')).toBe('{"old":true}');
  const failed = fs.readdirSync(f.root).filter((name) => name.includes('.tmp-'));
  expect(failed).toHaveLength(1);
  expect(fs.readFileSync(path.join(f.root, failed[0]))).toEqual(f.bytes);
});
it('fsync失败保留旧目标及临时证据，发布前文件竞争不能覆盖新目标', () => {
  const f = fixture();
  vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
    throw Error('合成失败');
  });
  code(() => writeLocalBackupFile(f.file, f.bytes, () => true), 'io');
  expect(fs.readFileSync(f.file, 'utf8')).toBe('{"old":true}');
  vi.restoreAllMocks();
  let calls = 0;
  code(
    () =>
      writeLocalBackupFile(f.file, f.bytes, () => {
        if (++calls === 2) fs.writeFileSync(f.file, '{"concurrent":true}');
        return true;
      }),
    'conflict',
  );
  expect(fs.readFileSync(f.file, 'utf8')).toBe('{"concurrent":true}');
});
it('发布后回执异常仅凭确切inode及完整字节确认成功，不重写', () => {
  const f = fixture(),
    rename = fs.renameSync;
  const publish = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to);
    throw Error('合成回执丢失');
  });
  writeLocalBackupFile(f.file, f.bytes, () => true);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(fs.readFileSync(f.file)).toEqual(f.bytes);
});
it('发布结果不可确认时返回unknown，不能把目标遭替换判为可重试失败', () => {
  const f = fixture(),
    rename = fs.renameSync;
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to);
    fs.writeFileSync(to, '{"external":true}');
    throw Error('合成发布后竞争');
  });
  code(() => writeLocalBackupFile(f.file, f.bytes, () => true), 'unknown');
  expect(fs.readFileSync(f.file, 'utf8')).toBe('{"external":true}');
});

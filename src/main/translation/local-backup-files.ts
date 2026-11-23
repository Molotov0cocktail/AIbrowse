import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const LOCAL_BACKUP_FILE_BYTES = 12 * 1024 * 1024;
export class LocalBackupFileError extends Error {
  constructor(readonly code: 'unsafe-path' | 'budget' | 'conflict' | 'retired' | 'unknown' | 'io') {
    super('本机备份文件操作失败：' + code);
    this.name = 'LocalBackupFileError';
  }
}
const fail = (code: LocalBackupFileError['code']): never => {
  throw new LocalBackupFileError(code);
};
const identity = (a: fs.Stats, b: fs.Stats) => a.dev === b.dev && a.ino === b.ino;
const same = (a: fs.Stats, b: fs.Stats) =>
  identity(a, b) &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs &&
  a.nlink === b.nlink;
const absent = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
function nameOf(value: string): string {
  if (
    typeof value !== 'string' ||
    !path.isAbsolute(value) ||
    value.startsWith('\\\\') ||
    value.startsWith('//') ||
    value.includes('\0') ||
    value.slice(path.parse(value).root.length).includes(':') ||
    value.split(/[\\/]/).includes('..') ||
    !/^\.json$/i.test(path.extname(value))
  )
    return fail('unsafe-path');
  return path.normalize(value);
}
interface PathState {
  file: fs.Stats | null;
  parents: Map<string, fs.Stats>;
}
function inspect(file: string, allowMissing: boolean): PathState {
  const parents = new Map<string, fs.Stats>();
  for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return fail('unsafe-path');
    parents.set(directory, stat);
    if (path.dirname(directory) === directory) break;
  }
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return fail('unsafe-path');
    return { file: stat, parents };
  } catch (error) {
    if (allowMissing && absent(error)) return { file: null, parents };
    throw error;
  }
}
function verify(file: string, expected: PathState): void {
  const actual = inspect(file, expected.file === null);
  if (
    (expected.file === null
      ? actual.file !== null
      : !actual.file || !same(expected.file, actual.file)) ||
    [...expected.parents].some(
      ([directory, stat]) =>
        !actual.parents.has(directory) || !identity(stat, actual.parents.get(directory)!),
    )
  )
    fail('conflict');
}
function controlled(error: unknown): never {
  if (error instanceof LocalBackupFileError) throw error;
  return fail('io');
}

/** Main-process dialog paths only. The closure never crosses the UI bridge. */
export function readLocalBackupFile(selected: string): {
  bytes: Uint8Array;
  revalidate(): void;
} {
  let fd: number | undefined;
  try {
    const file = nameOf(selected),
      state = inspect(file, false),
      before = state.file!;
    if (before.size > LOCAL_BACKUP_FILE_BYTES) return fail('budget');
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(fd);
    if (!same(before, opened)) return fail('conflict');
    verify(file, state);
    const bytes = Buffer.alloc(opened.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = fs.readSync(fd, bytes, count, bytes.length - count, count);
      if (!read) break;
      count += read;
    }
    if (count !== opened.size || !same(opened, fs.fstatSync(fd))) return fail('conflict');
    verify(file, state);
    return {
      bytes: bytes.subarray(0, count),
      revalidate: () => {
        try {
          verify(file, state);
        } catch (error) {
          controlled(error);
        }
      },
    };
  } catch (error) {
    return controlled(error);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Publish only a previously projected safe backup; failed temporary files remain as evidence. */
export function writeLocalBackupFile(
  selected: string,
  bytes: Uint8Array,
  isCurrent: () => boolean,
): void {
  let fd: number | undefined;
  try {
    if (!isCurrent()) return fail('retired');
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > LOCAL_BACKUP_FILE_BYTES)
      return fail('budget');
    const file = nameOf(selected),
      expected = inspect(file, true),
      temporary = file + '.tmp-' + randomUUID();
    verify(file, expected);
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    const written = fs.fstatSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (!isCurrent()) return fail('retired');
    verify(file, expected);
    const temporaryState = inspect(temporary, false);
    if (!temporaryState.file || !same(written, temporaryState.file)) return fail('conflict');
    // No await occurs between the final native identity check and publication.
    try {
      fs.renameSync(temporary, file);
    } catch {
      // A lost publication result must not invite a blind second export.
      try {
        const selectedState = inspect(file, false);
        if (
          selectedState.file &&
          identity(selectedState.file, written) &&
          selectedState.file.size === bytes.byteLength
        ) {
          const confirmed = readLocalBackupFile(file);
          confirmed.revalidate();
          verify(file, selectedState);
          if (Buffer.from(confirmed.bytes).equals(Buffer.from(bytes))) return;
        }
      } catch {
        // Only the exact new inode and complete bytes can confirm publication.
      }
      try {
        verify(file, expected);
        verify(temporary, temporaryState);
      } catch {
        return fail('unknown');
      }
      return fail('io');
    }
  } catch (error) {
    return controlled(error);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

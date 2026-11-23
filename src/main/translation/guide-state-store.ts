import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const BYTES = Buffer.from('{"version":1,"floatGuideDismissed":true}');
const fail = (): never => {
  throw new Error('翻译引导状态不可用');
};
const missing = (error: unknown) =>
  !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
const identity = (a: fs.Stats, b: fs.Stats) => a.dev === b.dev && a.ino === b.ino;
const same = (a: fs.Stats, b: fs.Stats) =>
  identity(a, b) &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs &&
  a.nlink === b.nlink;

/** Synchronous, monotonic state under the application's native single-instance ownership. */
export class TranslationGuideStateStore {
  private readonly filePath: string;
  private readonly parents = new Map<string, fs.Stats>();
  constructor(filePath: string) {
    if (!path.isAbsolute(filePath)) fail();
    this.filePath = path.resolve(filePath);
  }
  private directories(): void {
    let cursor = path.dirname(this.filePath);
    for (;;) {
      let stat: fs.Stats | undefined;
      try {
        stat = fs.lstatSync(cursor);
      } catch (error) {
        if (!missing(error) || this.parents.has(cursor)) fail();
      }
      if (stat) {
        if (!stat.isDirectory() || stat.isSymbolicLink()) fail();
        const previous = this.parents.get(cursor);
        if (previous && !identity(previous, stat)) fail();
        this.parents.set(cursor, stat);
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  private target(): fs.Stats | null {
    try {
      const stat = fs.lstatSync(this.filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 256) fail();
      return stat;
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }
  read(): boolean {
    try {
      this.directories();
      const before = this.target();
      if (!before) return false;
      const fd = fs.openSync(this.filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let bytes: Buffer;
      try {
        const opened = fs.fstatSync(fd);
        this.directories();
        const current = this.target();
        if (!current || !same(before, opened) || !same(opened, current)) fail();
        const buffer = Buffer.alloc(257);
        let count = 0;
        while (count < buffer.length) {
          const read = fs.readSync(fd, buffer, count, buffer.length - count, count);
          if (!read) break;
          count += read;
        }
        this.directories();
        const after = this.target();
        if (
          count !== opened.size ||
          !same(opened, fs.fstatSync(fd)) ||
          !after ||
          !same(opened, after)
        )
          fail();
        bytes = buffer.subarray(0, count);
      } finally {
        fs.closeSync(fd);
      }
      const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        Object.keys(raw).sort().join(',') !== 'floatGuideDismissed,version' ||
        Reflect.get(raw, 'version') !== 1 ||
        Reflect.get(raw, 'floatGuideDismissed') !== true
      )
        fail();
      return true;
    } catch {
      return fail();
    }
  }
  dismiss(): true {
    let fd: number | undefined;
    try {
      if (this.read()) return true;
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      this.directories();
      const temporary = this.filePath + '.tmp-' + randomUUID();
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, BYTES);
      fs.fsyncSync(fd);
      const written = fs.fstatSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      this.directories();
      const staged = fs.lstatSync(temporary);
      if (
        !staged.isFile() ||
        staged.isSymbolicLink() ||
        staged.nlink !== 1 ||
        !same(written, staged) ||
        this.target() !== null
      )
        fail();
      // Creating the final name must fail atomically if any competing target exists.
      fs.linkSync(temporary, this.filePath);
      this.directories();
      const linked = fs.lstatSync(temporary);
      const published = fs.lstatSync(this.filePath);
      if (
        !linked.isFile() ||
        linked.isSymbolicLink() ||
        linked.nlink !== 2 ||
        !published.isFile() ||
        published.isSymbolicLink() ||
        published.nlink !== 2 ||
        !identity(written, linked) ||
        linked.size !== BYTES.length ||
        linked.mtimeMs !== written.mtimeMs ||
        !same(linked, published)
      )
        fail();
      // Only this verified temporary name is removed. A failure keeps both names as evidence.
      fs.unlinkSync(temporary);
      this.directories();
      const committed = this.target();
      // Link/unlink changes ctime; the final identity, single link and bytes must still match.
      if (
        !committed ||
        !identity(written, committed) ||
        committed.size !== BYTES.length ||
        !this.read()
      )
        fail();
      return true;
    } catch {
      return fail();
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
}

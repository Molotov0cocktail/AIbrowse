import { renameSync, writeFileSync } from 'node:fs';

/** Keep the same staged bytes and path across a bounded Windows sharing retry. */
export function writeH3aJson(path: string, value: unknown, commit = renameSync): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'w' });
  const delays = [10, 20, 40];
  for (const delay of delays) {
    try {
      commit(temporary, path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
  commit(temporary, path);
}

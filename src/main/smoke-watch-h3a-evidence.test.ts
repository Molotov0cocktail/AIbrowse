import { mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { writeH3aJson } from './smoke-watch-h3a-evidence';

function cleanup(root: string, destination: string) {
  rmSync(destination, { force: true });
  rmSync(`${destination}.${process.pid}.tmp`, { force: true });
  rmdirSync(root);
}

it.skipIf(process.platform !== 'win32')(
  'Windows短暂共享冲突沿用同一写入，成功后原子替换账本',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-commit-'));
    const destination = join(root, 'ledger.json');
    try {
      writeFileSync(destination, '{"ordinal":1}');
      const commit = vi
        .fn<typeof renameSync>()
        .mockImplementationOnce((source) => {
          expect(readFileSync(destination, 'utf8')).toBe('{"ordinal":1}');
          expect(JSON.parse(readFileSync(source, 'utf8'))).toEqual({ ordinal: 2 });
          throw Object.assign(new Error('fixture sharing'), { code: 'EPERM' });
        })
        .mockImplementation(renameSync);
      writeH3aJson(destination, { ordinal: 2 }, commit);
      expect(commit).toHaveBeenCalledTimes(2);
      expect(commit.mock.calls[0]).toEqual(commit.mock.calls[1]);
      expect(JSON.parse(readFileSync(destination, 'utf8'))).toEqual({ ordinal: 2 });
    } finally {
      cleanup(root, destination);
    }
  },
);

it('永久失败保留原账本和可判定暂存件', () => {
  const root = mkdtempSync(join(tmpdir(), 'aibrowse-h3a-commit-'));
  const destination = join(root, 'ledger.json');
  try {
    writeFileSync(destination, '{"ordinal":1}');
    const error = Object.assign(new Error('fixture permission'), { code: 'EACCES' });
    const commit = vi.fn<typeof renameSync>(() => {
      throw error;
    });
    expect(() => writeH3aJson(destination, { ordinal: 2 }, commit)).toThrow(error);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(readFileSync(destination, 'utf8')).toBe('{"ordinal":1}');
    expect(JSON.parse(readFileSync(commit.mock.calls[0][0], 'utf8'))).toEqual({ ordinal: 2 });
  } finally {
    cleanup(root, destination);
  }
});

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SecureCredentialStoreImpl, type CipherBackend } from '../../src/main/ai/credential-store';

const observation = vi.hoisted(() => ({
  root: '',
  reads: new Set<number>(),
  opens: 0,
  closes: 0,
  renames: [] as { activeReads: number; code: string | null }[],
}));

// Observe actual native operations without changing their results or retrying.
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  return {
    ...actual,
    openSync(...args: Parameters<typeof actual.openSync>) {
      const fd = actual.openSync(...args);
      if (String(args[0]).startsWith(observation.root) && args[1] === 'r') {
        observation.reads.add(fd);
        observation.opens += 1;
      }
      return fd;
    },
    closeSync(fd: number) {
      actual.closeSync(fd);
      if (observation.reads.delete(fd)) observation.closes += 1;
    },
    renameSync(...args: Parameters<typeof actual.renameSync>) {
      if (!String(args[0]).startsWith(observation.root)) return actual.renameSync(...args);
      const event = { activeReads: observation.reads.size, code: null as string | null };
      observation.renames.push(event);
      try {
        return actual.renameSync(...args);
      } catch (error) {
        event.code = (error as NodeJS.ErrnoException).code ?? 'unknown';
        throw error;
      }
    },
  };
});

function cipher(): CipherBackend {
  return {
    isAvailable: () => true,
    encrypt: (value) => Buffer.from(value).toString('base64'),
    decrypt: (value) => Buffer.from(value, 'base64').toString(),
  };
}

function fixture() {
  const evidence = join(process.cwd(), 'log', 'credential-rename-diagnostic');
  fs.mkdirSync(evidence, { recursive: true });
  const root = fs.mkdtempSync(join(evidence, 'case-'));
  observation.root = root;
  observation.reads.clear();
  observation.opens = 0;
  observation.closes = 0;
  observation.renames = [];
  const backend = cipher();
  return {
    root,
    file: join(root, 'credentials.json'),
    backend,
    store: new SecureCredentialStoreImpl(root, backend),
  };
}

function saveEvidence(root: string, details: Record<string, unknown>): void {
  fs.writeFileSync(
    join(root, 'result.json'),
    JSON.stringify(
      {
        ...details,
        node: process.version,
        platform: process.platform,
        opens: observation.opens,
        closes: observation.closes,
        outstandingReads: observation.reads.size,
        renames: observation.renames,
      },
      null,
      2,
    ),
  );
  console.info(`凭据替换合成对照原件：${root}`);
}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('合成句柄进程超出固定预算')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

it('真实64次保存逐次核对返回值、磁盘数量与读句柄，磁盘和内存共享预算', async () => {
  const f = fixture();
  const writes: { id: string; saved: boolean; count: number; activeReads: number }[] = [];
  let passed = false;
  try {
    for (let index = 0; index < 64; index += 1) {
      const id = `p${index}`;
      const saved = await f.store.set(id, 'synthetic-value');
      const data = JSON.parse(fs.readFileSync(f.file, 'utf8')) as {
        providers: Record<string, string>;
      };
      const count = Object.keys(data.providers).length;
      writes.push({ id, saved, count, activeReads: observation.reads.size });
      expect(saved, id).toBe(true);
      expect(count, id).toBe(index + 1);
      expect(observation.reads.size, id).toBe(0);
      expect(f.store.getGeneration(id), id).not.toBeNull();
    }
    f.backend.isAvailable = () => false;
    expect(await f.store.set('overflow', 'synthetic-value')).toBe(false);
    expect(await f.store.get('overflow')).toBeNull();
    expect(await f.store.set('p0', 'synthetic-memory')).toBe(false);
    expect(await f.store.get('p0')).toBe('synthetic-memory');
    expect(observation.opens).toBe(observation.closes);
    expect(observation.renames).toHaveLength(64);
    expect(
      observation.renames.every((entry) => entry.activeReads === 0 && entry.code === null),
    ).toBe(true);
    passed = true;
  } finally {
    saveEvidence(f.root, { scenario: 'unlocked-64', writes, passed });
  }
});

it.skipIf(process.platform !== 'win32')(
  'Windows禁止共享删除的真实句柄：写删失败保留旧凭据和内存，释放后新保存成功',
  async () => {
    const f = fixture();
    const details: Record<string, unknown> = { scenario: 'native-deny-delete', passed: false };
    try {
      expect(await f.store.set('p', 'synthetic-disk')).toBe(true);
      const before = fs.readFileSync(f.file);
      details.beforeSha256 = createHash('sha256').update(before).digest('hex');
      f.backend.isAvailable = () => false;
      expect(await f.store.set('p', 'synthetic-memory')).toBe(false);
      const memoryGeneration = f.store.getGeneration('p');
      f.backend.isAvailable = () => true;
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$file = [IO.File]::Open($env:AIBROWSE_CREDENTIAL_DIAGNOSTIC_PATH, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite); try { [Console]::Out.WriteLine('locked'); [Console]::Out.Flush(); [Console]::ReadLine() | Out-Null } finally { $file.Dispose() }",
        ],
        {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env, AIBROWSE_CREDENTIAL_DIAGNOSTIC_PATH: f.file },
        },
      );
      child.stdin.on('error', () => {});
      const exited = new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
      });
      void exited.catch(() => {});
      const ready = new Promise<void>((resolve, reject) => {
        let output = '';
        child.stdout.on('data', (chunk: Buffer) => {
          output = (output + chunk.toString('utf8')).slice(-64);
          if (output.includes('locked')) resolve();
        });
        child.once('error', reject);
        child.once('exit', () => reject(new Error('合成句柄进程提前退出')));
      });
      async function release(): Promise<void> {
        child.stdin.end('\n');
        try {
          details.exitCode = await within(exited, 2000);
        } catch (error) {
          if (child.exitCode === null && child.pid !== undefined) {
            details.forcedCleanup = true;
            child.kill();
            await within(exited, 1000);
          }
          throw error;
        }
        expect(details.exitCode).toBe(0);
      }
      try {
        await within(ready, 3000);
        details.lockedSet = await f.store.set('p', 'synthetic-rejected');
        expect(details.lockedSet).toBe(false);
        expect(fs.readFileSync(f.file)).toEqual(before);
        expect(await f.store.get('p')).toBe('synthetic-memory');
        expect(f.store.getGeneration('p')).toBe(memoryGeneration);
        expect(fs.existsSync(`${f.file}.tmp`)).toBe(true);
        fs.copyFileSync(`${f.file}.tmp`, join(f.root, 'failed-set.tmp'));
        details.lockedDelete = await f.store.delete('p');
        expect(details.lockedDelete).toBe(false);
        expect(fs.readFileSync(f.file)).toEqual(before);
        expect(await f.store.get('p')).toBe('synthetic-memory');
        expect(f.store.getGeneration('p')).toBe(memoryGeneration);
        fs.copyFileSync(`${f.file}.tmp`, join(f.root, 'failed-delete.tmp'));
        details.oldBytesAndMemoryPreserved = true;
        expect(observation.renames.slice(-2).map((entry) => entry.code)).toEqual([
          'EPERM',
          'EPERM',
        ]);
      } finally {
        await release();
      }
      details.releasedSave = await f.store.set('p', 'synthetic-after-release');
      expect(details.releasedSave).toBe(true);
      expect(await f.store.get('p')).toBe('synthetic-after-release');
      expect(f.store.getGeneration('p')).not.toBe(memoryGeneration);
      expect(await new SecureCredentialStoreImpl(f.root, cipher()).get('p')).toBe(
        'synthetic-after-release',
      );
      expect(observation.opens).toBe(observation.closes);
      expect(observation.renames.every((entry) => entry.activeReads === 0)).toBe(true);
      details.passed = true;
    } finally {
      saveEvidence(f.root, details);
    }
  },
  10_000,
);

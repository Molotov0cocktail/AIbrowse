import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { isLocalEnginePath } from './local-engine-path';

const mocks = vi.hoisted(() => ({
  command: vi.fn(),
  stat: vi.fn(),
  close: undefined as ((code: number | null) => void) | undefined,
}));
vi.mock('node:child_process', () => ({
  execFile: (...args: unknown[]) => {
    const callback = args.pop() as (error: Error | null, output?: string) => void;
    const child = new EventEmitter();
    mocks.close = (code) => {
      child.emit('close', code);
    };
    const { stdout, error, held } = mocks.command(...args) as {
      stdout?: string;
      error?: Error;
      held?: boolean;
    };
    queueMicrotask(() => {
      callback(error ?? null, stdout);
      if (!held) child.emit('close', error ? null : 0);
    });
    return child;
  },
}));
vi.mock('node:fs/promises', () => ({ lstat: (...args: unknown[]) => mocks.stat(...args) }));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it('UNC、设备及数据流路径不执行卷查询或访问路径', async () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  const signal = new AbortController().signal;
  for (const path of [
    '\\\\remote\\files',
    '\\\\?\\D:\\device',
    'D:\\model.bin:hidden',
    'D:\\folder\\..\\secret',
    'D:\\COM1.bin',
    'D:\\COM¹.bin',
    'D:\\LPT².data',
  ])
    expect(await isLocalEnginePath(path, signal)).toBe(false);
  expect(mocks.command).not.toHaveBeenCalled();
  expect(mocks.stat).not.toHaveBeenCalled();
});

it('取消后的挂载卷查询仍需等待本机进程关闭', async () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  const owner = new AbortController();
  mocks.command.mockReturnValue({ error: new Error('cancelled'), held: true });
  let finished = false;
  const pending = isLocalEnginePath('D:\\fixture\\program.exe', owner.signal).then((value) => {
    finished = true;
    return value;
  });
  owner.abort();
  await Promise.resolve();
  await Promise.resolve();
  expect(finished).toBe(false);
  expect(mocks.stat).not.toHaveBeenCalled();
  mocks.close?.(null);
  expect(await pending).toBe(false);
});

it('只读查询不确认卷时零文件访问，目录链接不跟随', async () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  const signal = new AbortController().signal;
  mocks.command.mockReturnValueOnce({ stdout: 'Volume not mounted' });
  expect(await isLocalEnginePath('R:\\fixture\\program.exe', signal)).toBe(false);
  expect(mocks.stat).not.toHaveBeenCalled();
  mocks.command.mockReturnValue({
    stdout: '  \\\\?\\Volume{0ec471e3-e8cc-4f2c-b8e2-36948fe93347}\\\r\n',
  });
  mocks.stat.mockResolvedValueOnce({ isSymbolicLink: () => true });
  expect(await isLocalEnginePath('D:\\junction\\program.exe', signal)).toBe(false);
  expect(mocks.stat).toHaveBeenCalledExactlyOnceWith('D:\\junction');
  mocks.stat.mockResolvedValue({ isSymbolicLink: () => false });
  expect(await isLocalEnginePath('D:/fixture/program.exe', signal)).toBe(true);
  expect(mocks.command).toHaveBeenLastCalledWith(
    'C:\\Windows\\System32\\mountvol.exe',
    ['D:\\', '/L'],
    expect.objectContaining({ windowsHide: true, shell: false, timeout: 1500 }),
  );
});

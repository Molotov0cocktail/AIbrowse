import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';

const windowsEpoch100Ns = 116_444_736_000_000_000n;

export interface TurnoverIdentity {
  pid: number;
  createdFileTime: string;
}

export interface TurnoverRetirement extends TurnoverIdentity {
  observedMs: number;
  signaledQpc: string;
}

export function readTurnoverMarker(path: string): string | undefined {
  const limit = 64n;
  let visible;
  try {
    visible = lstatSync(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!visible.isFile() || visible.nlink !== 1n || visible.size < 1n || visible.size > limit)
    throw new Error('周转回执文件无效');
  const handle = openSync(path, 'r');
  try {
    const opened = fstatSync(handle, { bigint: true });
    if (
      !opened.isFile() ||
      opened.dev !== visible.dev ||
      opened.ino !== visible.ino ||
      opened.nlink !== 1n ||
      opened.size !== visible.size
    )
      throw new Error('周转回执文件身份改变');
    const buffer = Buffer.alloc(Number(limit + 1n));
    const bytes = readSync(handle, buffer, 0, buffer.length, 0);
    if (BigInt(bytes) !== opened.size) throw new Error('周转回执文件长度改变');
    return buffer.toString('utf8', 0, bytes);
  } finally {
    closeSync(handle);
  }
}

export function matchesRendererCreation(createdFileTime: string, electronMs: number): boolean {
  // Chromium first truncates the native 100 ns value to microseconds.
  const unixMicros = (BigInt(createdFileTime) - windowsEpoch100Ns) / 10n;
  return Number(unixMicros) / 1_000 === electronMs;
}

export function parseTurnoverIdentity(value: string, pid: number): TurnoverIdentity {
  const match = /^([1-9][0-9]{0,9}):([1-9][0-9]{15,17})$/u.exec(value);
  if (!match || match[0] !== value || Number(match[1]) !== pid || pid > 0xffffffff)
    throw new Error('周转绑定回执身份无效');
  return { pid, createdFileTime: match[2]! };
}

export function parseTurnoverRetirement(
  value: string,
  expected: TurnoverIdentity,
): TurnoverRetirement {
  const match =
    /^([1-9][0-9]{0,9}:[1-9][0-9]{15,17}):(0|[1-9][0-9]{0,7}):([1-9][0-9]{0,18})$/u.exec(value);
  if (!match || match[0] !== value || match[1] !== `${expected.pid}:${expected.createdFileTime}`)
    throw new Error('周转退出回执身份或信号无效');
  return { ...expected, observedMs: Number(match[2]), signaledQpc: match[3]! };
}

export function mayCreateAfterRetirement(
  applicationRetired: boolean,
  nativeRetired: boolean,
  receivedAt: number,
  deadline: number,
): boolean {
  return applicationRetired && nativeRetired && receivedAt < deadline;
}

export function signalPrecedesCreate(
  signalQpc: bigint,
  qpcFrequency: bigint,
  createBeforeNs: bigint,
): boolean {
  // Cover integer conversion and the measured libuv/QPC rounding difference.
  return (signalQpc * 1_000_000_000n) / qpcFrequency + 1_000n <= createBeforeNs;
}

export function alignTurnoverClock(
  frequency: bigint,
  native: { before: bigint; after: bigint },
  application: { before: bigint; after: bigint },
): { earliest: number; latest: number } {
  const fromTicks = (ticks: bigint): bigint => (ticks * 1_000_000_000n) / frequency;
  const earliest = Number(application.before - fromTicks(native.after) - 1_000n) / 1_000_000;
  const latest = Number(application.after - fromTicks(native.before) + 1_000n) / 1_000_000;
  if (
    native.before > native.after ||
    application.before > application.after ||
    earliest <= 0 ||
    latest - earliest > 5
  )
    throw new Error('周转工作时钟夹验不确定');
  return { earliest, latest };
}

import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { win32 } from 'node:path';

export function systemDirectory(): string | null {
  const system = process.env.SystemRoot;
  return system && /^[a-z]:\\[^\r\n]+$/i.test(system) ? win32.join(system, 'System32') : null;
}

function pathParts(input: string) {
  if (!/^[a-z]:[\\/]/i.test(input) || /[<>:"|?*\p{Cc}]/u.test(input.slice(2))) return null;
  const root = `${input[0].toUpperCase()}:\\`;
  const parts = input
    .slice(3)
    .replace(/[\\/]$/, '')
    .split(/[\\/]/);
  if (parts.length === 1 && parts[0] === '') return { root, parts: [] };
  if (
    parts.some(
      (part) =>
        !part ||
        /[. ]$/u.test(part) ||
        /^(?:con(?:in\$|out\$)?|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part),
    )
  )
    return null;
  return { root, parts };
}

export async function isUnlinkedEnginePath(input: string): Promise<boolean> {
  const shape = pathParts(input);
  if (!shape) return false;
  let current = shape.root;
  try {
    for (const part of shape.parts) {
      current = win32.join(current, part);
      if ((await lstat(current)).isSymbolicLink()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Check local mounted volume membership before traversing a user-selected path. */
export async function isLocalEnginePath(input: string, signal: AbortSignal): Promise<boolean> {
  const shape = pathParts(input);
  const system = systemDirectory();
  if (!shape || !system || signal.aborted) return false;
  try {
    const stdout = await new Promise<string | null>((resolve) => {
      let output: string | null = null;
      const child = execFile(
        win32.join(system, 'mountvol.exe'),
        [shape.root, '/L'],
        {
          cwd: system,
          env: { SystemRoot: process.env.SystemRoot },
          shell: false,
          windowsHide: true,
          encoding: 'utf8',
          maxBuffer: 4096,
          timeout: 1500,
          signal,
        },
        (error, text) => {
          if (!error) output = text;
        },
      );
      // The callback can fire on abort before the native process actually closes.
      child.once('close', (code) => resolve(code === 0 ? output : null));
    });
    if (signal.aborted || !stdout || !/^\\\\\?\\Volume\{[a-f0-9-]{36}\}\\$/i.test(stdout.trim()))
      return false;
    return (await isUnlinkedEnginePath(input)) && !signal.aborted;
  } catch {
    return false;
  }
}

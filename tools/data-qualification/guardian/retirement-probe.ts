import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const source = readFileSync('native/lifecycle-guardian/Guardian.cs', 'utf8');
const methods = source.match(
  / {4}private static bool WriterExited\([\s\S]+?(?= {4}private static void Stop\()/u,
)?.[0];
if (!methods) throw new Error('退休资格方法缺失');
const root = mkdtempSync(resolve('log/stage7-e2/guardian-retirement-'));
const generated = join(root, 'RetirementProbe.cs');
const executable = join(root, 'RetirementProbe.exe');
const compiler = join(
  process.env.WINDIR ?? 'C:\\Windows',
  'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
);
writeFileSync(
  generated,
  `
using System;
using System.Collections.Generic;
public static class RetirementProbe
{
    private class Writer { public int Handle; }
    private class Stopwatch { public long ElapsedMilliseconds { get { return elapsed; } } }
    private class Thread { public static void Sleep(int milliseconds) { elapsed += milliseconds; } }
    private static long elapsed;
    private static string stage;
    private static int job, terminations, delayedChecks;
    private static bool killWorked, utilityFailed;
    private static Queue<uint> membership = new Queue<uint>();
    private static Writer main = new Writer { Handle = 1 }, utility = new Writer { Handle = 2 };
    private static uint Active() { return membership.Count == 0 ? 0 : membership.Dequeue(); }
    private static bool TerminateJobObject(int handle, uint code) { terminations++; return killWorked; }
    private static uint WaitForSingleObject(int handle, uint milliseconds)
    { return handle == 1 ? 0u : utilityFailed ? 0xffffffffu : delayedChecks-- > 0 ? 258u : 0u; }
    private static void Need(bool condition) { if (!condition) throw new InvalidOperationException(stage); }
${methods}
    private static void Run(uint[] active, bool kill, bool badHandle, int delayed, int expectedKills, int expectedDelay, bool success)
    {
        membership = new Queue<uint>(active); killWorked = kill; utilityFailed = badHandle;
        delayedChecks = delayed; elapsed = terminations = 0;
        bool finished = true;
        try { DrainForRetirement(new Stopwatch()); } catch (InvalidOperationException) { finished = false; }
        Need(finished == success && terminations == expectedKills && elapsed == expectedDelay);
    }
    public static int Main()
    {
        Run(new uint[] { 0 }, false, false, 3, 0, 30, true);
        Run(new uint[] { 1, 0 }, false, false, 0, 1, 0, true);
        Run(new uint[] { 1, 1 }, false, false, 0, 1, 0, false);
        Run(new uint[] { 1, 1, 0 }, true, false, 2, 1, 30, true);
        Run(new uint[] { 0 }, false, true, 0, 0, 0, false);
        Run(new uint[] { 0 }, false, false, 1001, 0, 10000, false);
        Console.WriteLine(6);
        return 0;
    }
}
`,
  { flag: 'wx' },
);
execFileSync(
  compiler,
  ['/nologo', '/target:exe', '/platform:x64', `/out:${executable}`, generated],
  { windowsHide: true, timeout: 10_000 },
);
const executed = spawnSync(executable, [], { windowsHide: true, timeout: 5_000, encoding: 'utf8' });
const record = {
  sourceSha256: createHash('sha256').update(source).digest('hex'),
  status: executed.status,
  scenarios: executed.stdout.trim(),
  passed: executed.status === 0 && executed.stdout.trim() === '6',
};
writeFileSync(join(root, 'receipt.json'), JSON.stringify(record), { flag: 'wx' });
process.stdout.write(JSON.stringify({ root, ...record }) + '\n');
process.exitCode = record.passed ? 0 : 1;

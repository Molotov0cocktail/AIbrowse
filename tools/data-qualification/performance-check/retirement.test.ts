import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'win32')(
  'requires the exact exit before sampling resources without extending the work deadline',
  () => {
    const source = readFileSync(new URL('./PerformanceJob.cs', import.meta.url), 'utf8');
    const start = source.indexOf('        private static void CheckSampleTime(');
    const end = source.indexOf('        private static ulong SampleJob(', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const probe = `
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class RetirementProbe {
  private enum NativeStage { PidListDeadline, SampleRetireWait, SampleRetireTimes }
  private sealed class NativeDiagnostic { public NativeStage Stage; public uint Pid, Wait; }
  private sealed class Result { public string Failure; }
  private sealed class Sampled { public int Handle=1; public int Created=100; public long? Retired; }
  private sealed class Stopwatch { public long ElapsedMilliseconds; }
  private static Stopwatch clock;
  private static uint delay, passed;
  private static string scenario;
  private static uint WaitForSingleObject(int handle,uint wait) {
    if(handle!=1)throw new Exception();
    passed=wait;
    clock.ElapsedMilliseconds+=Math.Min(wait,delay);
    if(scenario=="wait-error"){Marshal.SetLastPInvokeError(5);return uint.MaxValue;}
    return delay<=wait?0u:258u;
  }
  private static bool GetProcessTimes(int handle,out long created,out long exited,out long kernel,out long user) {
    if(handle!=1)throw new Exception();
    created=scenario=="different-creation"?101:100;
    exited=kernel=user=0;
    if(scenario=="time-error"){Marshal.SetLastPInvokeError(6);return false;}
    return true;
  }
  private static void Retire(Sampled sample,long elapsed) { sample.Retired=elapsed; }
  ${source.slice(start, end)}
  public static string Observe(string name,uint signalDelay,int workMs,int sharedDeadline) {
    scenario=name;delay=signalDelay;passed=uint.MaxValue;clock=new Stopwatch();
    var sample=new Sampled();var result=new Result();var diagnostic=new NativeDiagnostic();
    string error="-";
    try { ConfirmOmittedExit(321,sample,result,diagnostic,clock,workMs,sharedDeadline); }
    catch(Win32Exception native) { error=native.NativeErrorCode.ToString(); }
    catch(InvalidOperationException) { error="invariant"; }
    return String.Join("|",name,sample.Retired?.ToString()??"-",passed,diagnostic.Pid,diagnostic.Wait,
      diagnostic.Stage,result.Failure??"-",error);
  }
}
`;
    const dir = mkdtempSync(join(tmpdir(), 'aibrowse-performance-retirement-'));
    try {
      writeFileSync(join(dir, 'probe.cs'), probe);
      writeFileSync(
        join(dir, 'run.ps1'),
        `$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'probe.cs')
[RetirementProbe]::Observe('signaled', 0, 100, 10)
[RetirementProbe]::Observe('delayed', 7, 100, 10)
[RetirementProbe]::Observe('still-live', 11, 100, 10)
[RetirementProbe]::Observe('remaining-shared-wait', 4, 100, 3)
[RetirementProbe]::Observe('different-creation', 0, 100, 10)
[RetirementProbe]::Observe('wait-error', 0, 100, 10)
[RetirementProbe]::Observe('time-error', 0, 100, 10)
[RetirementProbe]::Observe('work-deadline', 3, 3, 10)
`,
      );
      const result = execFileSync('pwsh.exe', ['-NoProfile', '-File', join(dir, 'run.ps1')], {
        encoding: 'utf8',
        timeout: 20000,
      });
      expect(result.trim().split(/\r?\n/)).toEqual([
        'signaled|0|10|321|0|PidListDeadline|-|-',
        'delayed|7|10|321|0|PidListDeadline|-|-',
        'still-live|-|10|321|258|SampleRetireWait|-|invariant',
        'remaining-shared-wait|-|3|321|258|SampleRetireWait|-|invariant',
        'different-creation|-|10|321|0|SampleRetireTimes|-|invariant',
        'wait-error|-|10|321|4294967295|SampleRetireWait|-|5',
        'time-error|-|10|321|0|SampleRetireTimes|-|6',
        'work-deadline|-|3|321|0|PidListDeadline|deadline|invariant',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  25000,
);

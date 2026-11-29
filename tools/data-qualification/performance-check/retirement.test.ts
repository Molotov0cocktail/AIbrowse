import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'win32')(
  'samples exact retained Job members and retires only on a proven signal',
  () => {
    const source = readFileSync(new URL('./PerformanceJob.cs', import.meta.url), 'utf8');
    const clockStart = source.indexOf('        private static string QpcText(');
    const clockEnd = source.indexOf('        // This bounded diagnostic', clockStart);
    const start = source.indexOf('        private static void CheckSampleTime(');
    const end = source.indexOf('        private static ulong SampleJob(', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(clockStart).toBeGreaterThan(0);
    expect(clockEnd).toBeGreaterThan(clockStart);
    const probe = `
using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class RetirementProbe {
  private enum NativeStage { PidListDeadline, SampleRetireWait, SampleRetireTimes, SampleRetireMembership }
  private sealed class NativeDiagnostic { public NativeStage Stage; public uint Pid, Wait; }
  private sealed class Result { public string Failure; public int OmittedExitsConfirmed; }
  private sealed class SafeFileHandle { public bool Disposed; public void Dispose() { Disposed=true; } }
  private sealed class IdentityLifetime {
    public long? RetiredObservedMs;
    public string LastUnsignaledBeforeQpc, LastUnsignaledAfterQpc, FirstSignaledBeforeQpc, FirstSignaledAfterQpc;
    public string RetiredObservedQpc, ExitFileTime;
  }
  private sealed class Sampled {
    public SafeFileHandle Handle=new SafeFileHandle();public long Created=100;
    public IdentityLifetime Lifetime=new IdentityLifetime();public long? Retired=>Lifetime.RetiredObservedMs;
    public bool TraceLifecycle;
    internal long LastUnsignaledBefore, LastUnsignaledAfter, FirstSignaledBefore, FirstSignaledAfter;
  }
  private sealed class Stopwatch {
    public long ElapsedMilliseconds;
    public static long Qpc;
    public static long GetTimestamp(){return ++Qpc;}
  }
  private static Stopwatch clock;
  private static SafeFileHandle exactHandle, exactJob;
  private static int checks;
  private static string scenario;
  private static uint WaitForSingleObject(SafeFileHandle handle,uint wait) {
    if(handle!=exactHandle||handle.Disposed||wait!=0)throw new Exception();
    checks++;
    if(scenario=="wait-error"){Marshal.SetLastPInvokeError(5);return uint.MaxValue;}
    return scenario=="signaled"||scenario=="signal-on-recheck"&&checks==2?0u:258u;
  }
  private static bool GetProcessTimes(SafeFileHandle handle,out long created,out long exited,out long kernel,out long user) {
    if(handle!=exactHandle||handle.Disposed)throw new Exception();
    created=scenario=="different-creation"||scenario=="qpc-wrong-creation"?101:100;
    exited=kernel=user=0;
    if(scenario.StartsWith("qpc-"))exited=200;
    if(scenario=="time-error"){Marshal.SetLastPInvokeError(6);return false;}
    return true;
  }
  private static bool IsProcessInJob(SafeFileHandle handle,SafeFileHandle job,out bool member) {
    if(handle!=exactHandle||job!=exactJob||handle.Disposed)throw new Exception();
    member=scenario!="missing-membership"&&scenario!="signal-on-recheck";
    if(scenario=="membership-error"){Marshal.SetLastPInvokeError(87);return false;}
    if(scenario=="work-deadline-after-membership")clock.ElapsedMilliseconds+=10;
    return true;
  }
  private static string Identity(uint pid,long created) {return pid+":"+created;}
  ${source.slice(clockStart, clockEnd)}
  ${source.slice(start, end)}
  public static string Observe(string name,int workMs) {
    scenario=name;checks=0;clock=new Stopwatch();
    var sample=new Sampled();var result=new Result();var diagnostic=new NativeDiagnostic();
    exactHandle=sample.Handle;exactJob=new SafeFileHandle();
    string error="-",decision="-";
    try { decision=KeepUnlisted(321,sample,exactJob,result,diagnostic,clock,workMs)?"live":"retired"; }
    catch(Win32Exception native) { error=native.NativeErrorCode.ToString(); }
    catch(InvalidOperationException) { error="invariant"; }
    if(result.OmittedExitsConfirmed!=(sample.Retired.HasValue?1:0)||sample.Handle.Disposed)
      throw new InvalidOperationException("Exit observation evidence does not match the exact proof");
    return String.Join("|",name,decision,sample.Retired?.ToString()??"-",checks,diagnostic.Pid,diagnostic.Wait,
      diagnostic.Stage,result.Failure??"-",error);
  }
  public static string ResourceReadRace(string name) {
    scenario=name;checks=0;clock=new Stopwatch();
    var sample=new Sampled();exactHandle=sample.Handle;
    var held=new Dictionary<uint,Sampled>{{321,sample}};
    var retired=new HashSet<string>();
    var result=new Result();var diagnostic=new NativeDiagnostic();
    bool decision=RetiredDuringRead(321,sample,held,retired,result,diagnostic,clock,100);
    return String.Join("|",name,decision,sample.Handle.Disposed,held.Count,retired.Contains("321:100"));
  }
  public static string Qpc(string name) {
    var sample=new Sampled {TraceLifecycle=true};exactHandle=sample.Handle;Stopwatch.Qpc=100;
    var diagnostic=new NativeDiagnostic();
    scenario="live-member";if(ObserveProcessWait(sample,0)!=258)throw new Exception("live wait fixture");
    scenario="signaled";if(ObserveProcessWait(sample,0)!=0||ObserveProcessWait(sample,0)!=0)throw new Exception("signal wait fixture");
    scenario=name;Retire(sample,42);
    var actual=sample.Lifetime;
    scenario="wait-error";
    try {ReadRetirementWait(sample,diagnostic,0);throw new Exception("wait error was ignored");}
    catch(Win32Exception e) {if(e.NativeErrorCode!=5)throw;}
    return String.Join("|",name,actual.RetiredObservedMs,actual.LastUnsignaledBeforeQpc,actual.LastUnsignaledAfterQpc,
      actual.FirstSignaledBeforeQpc,actual.FirstSignaledAfterQpc,actual.RetiredObservedQpc,actual.ExitFileTime??"-");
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
[RetirementProbe]::Observe('signaled', 100)
[RetirementProbe]::Observe('live-member', 100)
[RetirementProbe]::Observe('signal-on-recheck', 100)
[RetirementProbe]::Observe('missing-membership', 100)
[RetirementProbe]::Observe('different-creation', 100)
[RetirementProbe]::Observe('wait-error', 100)
[RetirementProbe]::Observe('time-error', 100)
[RetirementProbe]::Observe('membership-error', 100)
[RetirementProbe]::Observe('work-deadline-after-membership', 10)
[RetirementProbe]::ResourceReadRace('signaled')
[RetirementProbe]::ResourceReadRace('live-member')
[RetirementProbe]::Qpc('qpc-exit')
[RetirementProbe]::Qpc('qpc-wrong-creation')
`,
      );
      const result = execFileSync('pwsh.exe', ['-NoProfile', '-File', join(dir, 'run.ps1')], {
        encoding: 'utf8',
        timeout: 20000,
      });
      expect(result.trim().split(/\r?\n/)).toEqual([
        'signaled|retired|0|1|321|0|PidListDeadline|-|-',
        'live-member|live|-|1|321|258|PidListDeadline|-|-',
        'signal-on-recheck|retired|0|2|321|0|PidListDeadline|-|-',
        'missing-membership|-|-|2|321|258|SampleRetireMembership|-|invariant',
        'different-creation|-|-|1|321|258|SampleRetireTimes|-|invariant',
        'wait-error|-|-|1|321|4294967295|SampleRetireWait|-|5',
        'time-error|-|-|1|321|258|SampleRetireTimes|-|6',
        'membership-error|-|-|1|321|258|SampleRetireMembership|-|87',
        'work-deadline-after-membership|-|-|1|321|258|PidListDeadline|deadline|invariant',
        'signaled|True|True|0|True',
        'live-member|False|False|1|False',
        'qpc-exit|42|101|102|103|104|107|200',
        'qpc-wrong-creation|42|101|102|103|104|107|-',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  25000,
);

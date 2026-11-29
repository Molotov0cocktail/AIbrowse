import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'win32')(
  'requires a complete native Job PID list within one expansion and two short rechecks',
  () => {
    const source = readFileSync(new URL('./PerformanceJob.cs', import.meta.url), 'utf8');
    const sample = source.indexOf('        private static ulong SampleJob(');
    const start = source.indexOf('                int count=0;', sample);
    const end = source.indexOf('                // Validate the entire list', start);
    expect(start).toBeGreaterThan(sample);
    expect(end).toBeGreaterThan(start);
    const probe = `
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;
public static class PidListProbe {
  private enum NativeStage { PidListRead, PidListMembership }
  private sealed class SafeFileHandle { }
  private sealed class Stopwatch { }
  private sealed class PidListObservation {
    public uint Capacity, Assigned, Count, ReturnedBytes;
    public bool Succeeded;
    public int Error;
  }
  private sealed class NativeDiagnostic {
    public NativeStage Stage;
    public int Assigned, Count;
    public bool ListObserved;
  }
  private sealed class Result {
    public int PidListExpansions, PidListRechecks;
    public PidListObservation PidListFirst, PidListLast, ExpandedPidListFirst, ExpandedPidListLast;
  }
  private static string scenario;
  private static int calls;
  private static void CheckSampleTime(Result result,NativeDiagnostic diagnostic,Stopwatch budget,int workMs) {
    if(scenario=="deadline"&&calls==1)throw new TimeoutException();
    if(scenario=="recheck-deadline"&&calls==2)throw new TimeoutException();
  }
  private static bool ReadPids(SafeFileHandle job,int type,IntPtr buffer,uint size,out uint returned){
    calls++;
    if(type!=3||size!=(calls==1?264u:1032u)||calls>4)throw new Exception("wrong query scope");
    int assigned=6,count=6;
    returned=56;
    if(calls==1){
      if(scenario=="more-data") { returned=0; Marshal.SetLastPInvokeError(234); return false; }
      if(scenario=="access") { returned=0; Marshal.SetLastPInvokeError(5); return false; }
      if(scenario!="complete")count=5;
      if(scenario=="invalid-reported-length")returned=47;
      if(scenario=="too-many-assigned")assigned=129;
      if(scenario=="backwards-count")assigned=4;
    }else if(scenario=="persistent-short" ||
      calls==2&&(scenario=="need-recheck"||scenario=="recheck-deadline") ||
      calls<=3&&scenario=="need-final-recheck")count=5;
    Marshal.WriteInt32(buffer,0,assigned);
    Marshal.WriteInt32(buffer,4,count);
    return true;
  }
  public static string Run(string name){
    scenario=name;calls=0;
    const uint maximumCapacity=128;
    const int maximumBytes=8+(int)maximumCapacity*8;
    var result=new Result();var diagnostic=new NativeDiagnostic();var budget=new Stopwatch();
    var job=new SafeFileHandle();const int workMs=100;
    IntPtr buffer=Marshal.AllocHGlobal(maximumBytes);
    string decision;
    try {
      ${source.slice(start, end)}
      decision=count.ToString();
    } catch(Win32Exception native){decision="native-"+native.NativeErrorCode;}
    catch(InvalidOperationException){decision="invalid";}
    catch(TimeoutException){decision="deadline";}
    finally{Marshal.FreeHGlobal(buffer);}
    if(result.PidListFirst.Capacity!=32||result.PidListLast.Capacity!=(calls==1?32:128)||
       (result.ExpandedPidListLast!=null&&result.ExpandedPidListLast.Capacity!=128))throw new Exception("wrong receipt");
    return String.Join("|",name,decision,calls,result.PidListExpansions,result.PidListRechecks,
      result.ExpandedPidListFirst?.Assigned.ToString()??"-",result.ExpandedPidListLast?.Count.ToString()??"-");
  }
}
`;
    const dir = mkdtempSync(join(tmpdir(), 'aibrowse-performance-pid-list-'));
    try {
      writeFileSync(join(dir, 'probe.cs'), probe);
      const scenarios = [
        'complete',
        'success-partial',
        'need-recheck',
        'need-final-recheck',
        'persistent-short',
        'recheck-deadline',
        'more-data',
        'access',
        'invalid-reported-length',
        'too-many-assigned',
        'backwards-count',
        'deadline',
      ];
      writeFileSync(
        join(dir, 'run.ps1'),
        [
          "$ErrorActionPreference = 'Stop'",
          "Add-Type -Path (Join-Path $PSScriptRoot 'probe.cs')",
          ...scenarios.map((name) => `[PidListProbe]::Run('${name}')`),
        ].join('\n'),
      );
      const result = execFileSync('pwsh.exe', ['-NoProfile', '-File', join(dir, 'run.ps1')], {
        encoding: 'utf8',
        timeout: 20000,
      });
      expect(result.trim().split(/\r?\n/)).toEqual([
        'complete|6|1|0|0|-|-',
        'success-partial|6|2|1|0|6|6',
        'need-recheck|6|3|1|1|6|6',
        'need-final-recheck|6|4|1|2|6|6',
        'persistent-short|invalid|4|1|2|6|5',
        'recheck-deadline|deadline|2|1|0|6|5',
        'more-data|6|2|1|0|0|6',
        'access|native-5|1|0|0|-|-',
        'invalid-reported-length|invalid|1|0|0|-|-',
        'too-many-assigned|invalid|1|0|0|-|-',
        'backwards-count|invalid|1|0|0|-|-',
        'deadline|deadline|1|1|0|6|-',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  25000,
);

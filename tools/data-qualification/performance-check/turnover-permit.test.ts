import { execFileSync } from 'node:child_process';
import { linkSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  alignTurnoverClock,
  matchesRendererCreation,
  mayCreateAfterRetirement,
  parseTurnoverIdentity,
  parseTurnoverRetirement,
  readTurnoverMarker,
  signalPrecedesCreate,
} from './turnover-permit';

const creation = '134405486018765439';
const identity = { pid: 371, createdFileTime: creation };

it('reads a canonical small regular marker and rejects oversize or linked evidence', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aibrowse-turnover-marker-'));
  const marker = join(directory, 'marker');
  const alias = join(directory, 'alias');
  try {
    expect(readTurnoverMarker(marker)).toBeUndefined();
    writeFileSync(marker, 'x'.repeat(65));
    expect(() => readTurnoverMarker(marker)).toThrow();
    writeFileSync(marker, '123:456');
    expect(readTurnoverMarker(marker)).toBe('123:456');
    linkSync(marker, alias);
    expect(() => readTurnoverMarker(marker)).toThrow();
    expect(() => readTurnoverMarker(alias)).toThrow();
  } finally {
    rmSync(alias, { force: true });
    rmSync(marker, { force: true });
    rmdirSync(directory);
  }
});

it('requires the application and exact native retirement before the same deadline', () => {
  expect(mayCreateAfterRetirement(true, false, 19_999, 20_000)).toBe(false);
  expect(mayCreateAfterRetirement(false, true, 19_999, 20_000)).toBe(false);
  expect(mayCreateAfterRetirement(true, true, 20_000, 20_000)).toBe(false);
  expect(mayCreateAfterRetirement(true, true, 20_001, 20_000)).toBe(false);
  expect(mayCreateAfterRetirement(true, true, 19_999, 20_000)).toBe(true);
});

it('accepts only complete, canonical markers for the same native process creation', () => {
  expect(parseTurnoverIdentity(`371:${creation}`, 371)).toEqual(identity);
  expect(matchesRendererCreation(creation, 1_796_075_001_876.543)).toBe(true);
  expect(matchesRendererCreation(creation, 1_796_075_001_876.544)).toBe(false);
  expect(() => parseTurnoverIdentity(`372:${creation}`, 371)).toThrow();
  expect(() => parseTurnoverIdentity(`371:${creation}\n`, 371)).toThrow();
  expect(parseTurnoverRetirement(`371:${creation}:100:4510`, identity)).toEqual({
    ...identity,
    observedMs: 100,
    signaledQpc: '4510',
  });
  expect(() =>
    parseTurnoverRetirement(`371:${creation.slice(0, -1)}0:100:4510`, identity),
  ).toThrow();
  expect(() => parseTurnoverRetirement(`371:${creation}:100:`, identity)).toThrow();
  expect(() => parseTurnoverRetirement(`371:${creation}:100:4510\n`, identity)).toThrow();
  expect(signalPrecedesCreate(4_510n, 10_000_000n, 452_000n)).toBe(true);
  expect(signalPrecedesCreate(4_510n, 10_000_000n, 451_999n)).toBe(false);
});

it('bounds the application origin on the native clock without substituting root startup time', () => {
  const origin = alignTurnoverClock(
    10_000_000n,
    { before: 100n, after: 102n },
    { before: 3_000_010_300n, after: 3_000_010_500n },
  );
  expect(origin.earliest).toBe(2_999.9991);
  expect(origin.latest).toBe(3_000.0015);
  expect(() =>
    alignTurnoverClock(
      10_000_000n,
      { before: 100n, after: 102n },
      { before: 3_000_010_300n, after: 3_006_010_500n },
    ),
  ).toThrow();
});

it.skipIf(process.platform !== 'win32')(
  'publishes the native permit only after the original Windows Job child actually exits',
  () => {
    const scope = mkdtempSync(join(tmpdir(), 'aibrowse-turnover-permit-'));
    const native = fileURLToPath(new URL('./PerformanceJob.cs', import.meta.url));
    writeFileSync(
      join(scope, 'probe.cjs'),
      `
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const root = path.join(__dirname, 'turnover-permits');
async function poll(name) {
  for (let i = 0; i < 80; i++) {
    try { return fs.readFileSync(path.join(root, name), 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await pause(50);
  }
  throw new Error('permit timeout: ' + name);
}
async function run() {
  if (process.argv.at(-1) === 'child') {
    await poll('fixture-release');
    return;
  }
  const child = spawn(process.execPath, [__filename, 'child'], { stdio: 'ignore' });
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  const request = path.join(root, '0.request');
  fs.writeFileSync(request + '.tmp', String(child.pid), { flag: 'wx' });
  fs.renameSync(request + '.tmp', request);
  const identity = await poll('0.bound');
  assert.equal(identity.split(':')[0], String(child.pid));
  await pause(350);
  assert.equal(child.exitCode, null);
  assert.equal(fs.existsSync(path.join(root, '0.retired')), false);
  fs.writeFileSync(path.join(root, 'fixture-release'), '1', { flag: 'wx' });
  assert.equal(await exit, 0);
  const retired = await poll('0.retired');
  assert.equal(retired.split(':').slice(0, 2).join(':'), identity);
}
run().catch((error) => {
  fs.writeFileSync(path.join(__dirname, 'fixture-failure.txt'), String(error), { flag: 'wx' });
  process.exitCode = 1;
});
`,
    );
    writeFileSync(
      join(scope, 'run.ps1'),
      `
param([string]$Source, [string]$Node)
$ErrorActionPreference = 'Stop'
Add-Type -Path $Source
$result = [AIbrowse.Performance.PerformanceJob]::Execute('performance', $Node, (Join-Path $PSScriptRoot 'probe.cjs'), 'parent', $PSScriptRoot, [Guid]::NewGuid().ToString('N'), 12000, $true, $true)
if (-not $result.Succeeded) { $result | ConvertTo-Json -Depth 8 -Compress; throw "探针失败 $PSScriptRoot" }
$result | ConvertTo-Json -Depth 8 -Compress
`,
    );
    const result = JSON.parse(
      execFileSync(
        'pwsh.exe',
        ['-NoProfile', '-File', join(scope, 'run.ps1'), native, process.execPath],
        { encoding: 'utf8', timeout: 30_000 },
      ),
    ) as {
      ActualZero: boolean;
      ExitCode: number;
      IdentityLifetimes: Array<{
        ProcessId: number;
        CreatedFileTime: string;
        RetiredObservedMs: number;
        FirstSignaledAfterQpc: string;
      }>;
    };
    const gate = join(scope, 'turnover-permits');
    const bound = readFileSync(join(gate, '0.bound'), 'utf8');
    const ticket = parseTurnoverIdentity(bound, Number(bound.split(':')[0]));
    const signal = parseTurnoverRetirement(readFileSync(join(gate, '0.retired'), 'utf8'), ticket);
    expect(result.ActualZero).toBe(true);
    expect(result.ExitCode).toBe(0);
    expect(result.IdentityLifetimes).toContainEqual(
      expect.objectContaining({
        ProcessId: ticket.pid,
        CreatedFileTime: ticket.createdFileTime,
        RetiredObservedMs: signal.observedMs,
        FirstSignaledAfterQpc: signal.signaledQpc,
      }),
    );
    for (const name of ['0.request', '0.bound', '0.retired', 'fixture-release'])
      rmSync(join(gate, name));
    rmdirSync(gate);
    rmSync(join(scope, 'probe.cjs'));
    rmSync(join(scope, 'run.ps1'));
    rmdirSync(scope);
  },
  33_000,
);

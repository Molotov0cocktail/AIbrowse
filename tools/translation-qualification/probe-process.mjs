import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout, clearTimeout } from 'node:timers';
import electron from 'electron';

/** All independent qualification runners share this process-level exclusion. */
export function acquireProbeLock(directory = path.resolve('log/translation-integration-20261107')) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'host-probe.lock');
  const handle = fs.openSync(file, 'wx');
  const owner = JSON.stringify({ pid: process.pid, token: randomUUID() });
  fs.writeFileSync(handle, owner);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    fs.closeSync(handle);
    try {
      if (fs.readFileSync(file, 'utf8') === owner) fs.unlinkSync(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  };
}

export async function runProbeProcess(root, outfile, environmentKey, timeoutMs = 180000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180000)
    throw Error('验证进程时间预算无效');
  const release = acquireProbeLock();
  let timer;
  let log;
  let forced = false;
  try {
    const env = { ...process.env, [environmentKey]: root };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [outfile], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    log = fs.createWriteStream(path.join(root, 'process.log'));
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    timer = setTimeout(() => {
      forced = true;
      if (child.pid)
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 5000,
        });
    }, timeoutMs);
    const exitCode = await new Promise((resolve, reject) => {
      child.once('close', resolve);
      child.once('error', reject);
    });
    const execution = { exitCode, forced };
    fs.writeFileSync(path.join(root, 'execution.json'), JSON.stringify(execution, null, 2));
    return execution;
  } finally {
    clearTimeout(timer);
    if (log) await new Promise((resolve) => log.end(resolve));
    release();
  }
}

export function evaluateNamedChecks(report, execution, required) {
  return (
    execution.exitCode === 0 &&
    execution.forced === false &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === undefined &&
    report.checks !== null &&
    typeof report.checks === 'object' &&
    !Array.isArray(report.checks) &&
    required.length > 0 &&
    required.every((name) => Object.hasOwn(report.checks, name) && report.checks[name] === true) &&
    Object.values(report.checks).every((value) => value === true)
  );
}

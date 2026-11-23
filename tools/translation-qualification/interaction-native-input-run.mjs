import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout, clearTimeout } from 'node:timers';
import { pathToFileURL } from 'node:url';
import electron from 'electron';
import { build } from 'esbuild';
import { acquireProbeLock } from './probe-process.mjs';

export function classify(events) {
  const input = events.filter((event) => ['mousemove', 'keydown', 'keyup'].includes(event.type));
  const move = input.findIndex(
    (event) =>
      event.type === 'mousemove' && event.trusted && event.target === 'target' && event.pointInside,
  );
  const down = input.findIndex(
    (event, index) => index > move && event.type === 'keydown' && event.trusted && event.alt,
  );
  const up = input.findIndex(
    (event, index) => index > down && event.type === 'keyup' && event.trusted && event.alt,
  );
  return {
    received: input.length,
    allTrusted: input.length > 0 && input.every((event) => event.trusted),
    mouseHit: move >= 0,
    ordered: move >= 0 && down > move && up > down,
  };
}
async function main() {
  if (process.argv.includes('--self-test')) {
    const move = { type: 'mousemove', trusted: true, target: 'target', pointInside: true };
    const down = { type: 'keydown', trusted: true, alt: true };
    const up = { type: 'keyup', trusted: true, alt: true };
    assert(classify([move, down, up]).ordered);
    assert(!classify([down, move, up]).ordered);
    assert(!classify([move, { ...down, trusted: false }, up]).ordered);
    assert(!classify([{ ...move, target: 'other' }, down, up]).mouseHit);
    assert(!classify([]).allTrusted);
    process.stdout.write('5项平台输入oracle反例通过；native未运行\n');
    return;
  }
  const root = path.resolve(
    'log/translation-integration-20261107/interaction-native-input-' + randomUUID(),
  );
  fs.mkdirSync(root, { recursive: true });
  const files = [
    'tools/translation-qualification/interaction-native-input-probe.ts',
    'tools/translation-qualification/interaction-native-input-run.mjs',
    'tools/translation-qualification/probe-process.mjs',
    'node_modules/electron/dist/electron.exe',
  ];
  const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const before = Object.fromEntries(files.map((file) => [file, hash(file)]));
  const outfile = path.join(root, 'probe.cjs');
  await build({
    entryPoints: [files[0]],
    outfile,
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron'],
  });
  fs.writeFileSync(
    path.join(root, 'input.json'),
    JSON.stringify(
      {
        before,
        compiled: hash(outfile),
        budget: { scenarios: 6, seconds: 60, internalSeconds: 50, killAtSeconds: 55, network: 0 },
        purpose: '真实平台输入A/B、临时窗口关闭与调试恢复顺序；不导入产品模块',
      },
      null,
      2,
    ),
  );
  if (process.argv.includes('--build-only')) {
    process.stdout.write(JSON.stringify({ root, compiled: true, native: 'NOT RUN' }) + '\n');
    return;
  }
  const release = acquireProbeLock();
  let timer;
  let log;
  let forced = false;
  let execution;
  try {
    const env = { ...process.env, AIBROWSE_INTERACTION_INPUT_ROOT: root };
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
    }, 55000);
    const exitCode = await new Promise((resolve, reject) => {
      child.once('close', resolve);
      child.once('error', reject);
    });
    execution = { exitCode, forced };
    fs.writeFileSync(path.join(root, 'execution.json'), JSON.stringify(execution, null, 2));
  } finally {
    clearTimeout(timer);
    if (log) await new Promise((resolve) => log.end(resolve));
    release();
  }
  const resultPath = path.join(root, 'result.json');
  const report = fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : null;
  const stable = files.every((file) => hash(file) === before[file]);
  const summary = {
    root,
    execution,
    stable,
    completed: report?.completed,
    network: report?.network,
    error: report?.error,
    scenes: report?.scenes?.map((scene) => ({
      method: scene.method,
      variant: scene.variant,
      error: scene.error,
      phases: scene.phases.map((phase) => ({
        phase: phase.phase,
        ...classify(phase.events),
        state: phase.state,
      })),
    })),
  };
  fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
  process.stdout.write(JSON.stringify(summary) + '\n');
  // A negative input outcome is diagnostic evidence, not a failed run or a product PASS.
  process.exitCode =
    execution.exitCode === 0 &&
    !execution.forced &&
    stable &&
    report?.completed &&
    report.willQuit &&
    !report.error &&
    report.network === 0 &&
    report.scenes.length === 6 &&
    report.scenes.every((scene) => !scene.error)
      ? 0
      : 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  await main();

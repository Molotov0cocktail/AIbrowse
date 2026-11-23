import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID, createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout, clearTimeout } from 'node:timers';
import { build } from 'esbuild';
import electron from 'electron';
import { evaluateLease } from './lease-result.mjs';
const base = path.resolve('log/translation-integration-20261107');
fs.mkdirSync(base, { recursive: true });
const lock = path.join(base, 'host-probe.lock');
const fd = fs.openSync(lock, 'wx');
const root = path.join(base, 'lease-' + randomUUID());
let timer;
try {
  fs.mkdirSync(root);
  const outfile = path.join(root, 'probe.cjs');
  const built = await build({
    entryPoints: ['tools/translation-qualification/lease-probe.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    metafile: true,
  });
  const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const sources = Object.fromEntries(
    [
      ...Object.keys(built.metafile.inputs),
      'tools/translation-qualification/lease-run.mjs',
      'tools/translation-qualification/lease-result.mjs',
    ].map((file) => [file, hash(file)]),
  );
  const identity = {
    version: 2,
    baseline: spawnSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      windowsHide: true,
    }).stdout.trim(),
    startedAt: new Date().toISOString(),
    sources,
    compiledSha256: hash(outfile),
    budget: { seconds: 180, localRequests: 60 },
    purpose:
      '真实产品Controller/Leases/TextRuntime固定文档撤销资格；fresh profile仅loopback；替身翻译无Provider',
  };
  fs.writeFileSync(path.join(root, 'identity.json'), JSON.stringify(identity, null, 2));
  const env = { ...process.env, AIBROWSE_LEASE_ROOT: root };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [outfile], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = fs.createWriteStream(path.join(root, 'process.log'));
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let forced = false;
  timer = setTimeout(() => {
    forced = true;
    if (child.pid)
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 10000,
      });
  }, 180000);
  const exitCode = await new Promise((resolve, reject) => {
    child.once('close', resolve);
    child.once('error', reject);
  });
  clearTimeout(timer);
  await new Promise((resolve) => log.end(resolve));
  const resultFile = path.join(root, 'result.json');
  const result = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
  const sourcesStable = Object.entries(sources).every(([file, digest]) => hash(file) === digest);
  const pass =
    sourcesStable &&
    hash(outfile) === identity.compiledSha256 &&
    evaluateLease(result, exitCode, forced);
  const summary = { root, exitCode, forced, sourcesStable, pass, error: result?.error ?? null };
  fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.exitCode = pass ? 0 : 1;
} finally {
  clearTimeout(timer);
  fs.closeSync(fd);
  fs.unlinkSync(lock);
}

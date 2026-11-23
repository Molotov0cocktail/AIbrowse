import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { setTimeout, clearTimeout } from 'node:timers';
import { build } from 'esbuild';
import electron from 'electron';
import { acquireProbeLock } from './probe-process.mjs';
import { evaluateSettingsLock } from './settings-lock-result.mjs';

const release = acquireProbeLock();
const root = path.resolve('log/translation-integration-20261107/settings-lock-' + randomUUID());
const children = new Set();
const processes = new Set();
const execution = { timeout: false };
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
let timer;
try {
  fs.mkdirSync(path.join(root, 'fresh-profile'), { recursive: true });
  const loaded = new Map();
  const sourceFiles = [
    'tools/translation-qualification/settings-lock-run.mjs',
    'tools/translation-qualification/settings-lock-result.mjs',
    'tools/translation-qualification/probe-process.mjs',
  ];
  for (const file of sourceFiles) loaded.set(path.resolve(file), hash(file));
  const outfile = path.join(root, 'probe.cjs');
  await build({
    entryPoints: ['tools/translation-qualification/settings-lock-probe.ts'],
    outfile,
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron'],
    plugins: [
      {
        name: 'capture-exact-inputs',
        setup(builder) {
          builder.onLoad({ filter: /\.ts$/ }, (args) => {
            const contents = fs.readFileSync(args.path);
            const sha256 = createHash('sha256').update(contents).digest('hex');
            if (loaded.has(args.path) && loaded.get(args.path) !== sha256)
              throw new Error('构建期间源码变化');
            loaded.set(args.path, sha256);
            return { contents, loader: 'ts' };
          });
        },
      },
    ],
  });
  const sources = [...loaded].map(([file, sha256]) => ({
    file: path.relative(process.cwd(), file),
    sha256,
  }));
  const compiledSha256 = hash(outfile);
  fs.writeFileSync(
    path.join(root, 'identity.json'),
    JSON.stringify(
      {
        baseline: spawnSync('git', ['rev-parse', 'HEAD'], {
          encoding: 'utf8',
          windowsHide: true,
        }).stdout.trim(),
        sources,
        compiledSha256,
        purpose:
          '真实Electron单实例竞争与fsync后rename前死亡恢复；模拟生产先锁后写入口，不是完整index端到端',
        budget: { seconds: 60, network: 0, provider: 0, processes: 3 },
      },
      null,
      2,
    ),
  );
  const start = (phase) => {
    if (execution.timeout) throw new Error('实验超时');
    const env = {
      ...process.env,
      AIBROWSE_SETTINGS_LOCK_ROOT: root,
      AIBROWSE_SETTINGS_LOCK_PHASE: phase,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [outfile], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    const log = fs.createWriteStream(path.join(root, phase + '.log'));
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const done = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', async (code) => {
        children.delete(child);
        await new Promise((finish) => log.end(finish));
        execution[phase] = code;
        resolve(code);
      });
    });
    processes.add(done);
    return done;
  };
  const kill = () => {
    for (const child of children)
      if (child.pid)
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 5000,
        });
  };
  timer = setTimeout(() => {
    execution.timeout = true;
    kill();
  }, 60000);
  const read = (phase) => JSON.parse(fs.readFileSync(path.join(root, phase + '.json'), 'utf8'));
  const ownerDone = start('owner');
  while (!execution.timeout && execution.owner === undefined) {
    try {
      if (read('owner').ready === true) break;
    } catch {
      /* In-progress file publication. */
    }
    await delay(25);
  }
  if (execution.timeout || execution.owner !== undefined) throw new Error('所有者未就绪');
  await start('contender');
  if (execution.contender !== 0 || read('contender').acquired !== false)
    throw new Error('竞争门失败');
  fs.writeFileSync(path.join(root, 'inject-fault'), 'after-fsync-before-rename');
  await ownerDone;
  if (execution.owner !== 91) throw new Error('所有者未在指定位置退出');
  await start('recovery');
  clearTimeout(timer);
  const owner = read('owner');
  const temporary = path.join(root, 'fresh-profile', 'translation', owner.fault.temp);
  const retained = JSON.parse(fs.readFileSync(temporary, 'utf8'));
  const result = {
    owner,
    contender: read('contender'),
    recovery: read('recovery'),
    execution,
    sourcesStable:
      sources.every(({ file, sha256 }) => hash(file) === sha256) &&
      hash(outfile) === compiledSha256,
    retainedTemp: {
      name: path.basename(temporary),
      sha256: hash(temporary),
      revision: retained.revision,
      translationMode: retained.values.translationMode,
    },
  };
  const pass = evaluateSettingsLock(result);
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(
    path.join(root, 'summary.json'),
    JSON.stringify({ root, pass, execution }, null, 2),
  );
  process.stdout.write(JSON.stringify({ root, pass, execution }) + '\n');
  process.exitCode = pass ? 0 : 1;
} catch (error) {
  fs.writeFileSync(
    path.join(root, 'summary.json'),
    JSON.stringify({ root, pass: false, execution, error: error.message }, null, 2),
  );
  process.stderr.write(JSON.stringify({ root, pass: false, error: error.message }) + '\n');
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  for (const child of children)
    if (child.pid)
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5000,
      });
  await Promise.allSettled(processes);
  release();
}

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID, createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout, clearTimeout } from 'node:timers';
import { build } from 'esbuild';
import electron from 'electron';
import { evaluateIntegrated } from './integrated-result.mjs';
const source = process.argv[2];
if (!source || !path.isAbsolute(source)) throw new Error('需要本机原程序目录');
const root = path.resolve('log/translation-integration-20261107/integrated-' + randomUUID());
const lock = path.resolve('log/translation-integration-20261107/host-probe.lock');
fs.mkdirSync(path.dirname(lock), { recursive: true });
const fd = fs.openSync(lock, 'wx');
let timer;
try {
  fs.mkdirSync(root, { recursive: true });
  const loadedSources = new Map();
  const captureInputs = {
    name: 'capture-exact-source-bytes',
    setup(builder) {
      builder.onLoad({ filter: /\.(?:ts|tsx|js|mjs|cjs|json)$/ }, (args) => {
        const bytes = fs.readFileSync(args.path);
        const digest = createHash('sha256').update(bytes).digest('hex');
        const prior = loadedSources.get(args.path);
        if (prior && prior !== digest) throw new Error('构建期间源码变化');
        loadedSources.set(args.path, digest);
        const extension = path.extname(args.path);
        return {
          contents: bytes,
          loader:
            extension === '.ts'
              ? 'ts'
              : extension === '.tsx'
                ? 'tsx'
                : extension === '.json'
                  ? 'json'
                  : 'js',
        };
      });
    },
  };
  const runnerInputs = [
    'tools/translation-qualification/integrated-run.mjs',
    'tools/translation-qualification/integrated-result.mjs',
  ];
  for (const file of runnerInputs)
    loadedSources.set(
      path.resolve(file),
      createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    );
  const outfile = path.join(root, 'probe.cjs');
  const mainBuild = await build({
    entryPoints: ['tools/translation-qualification/integrated-probe.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    metafile: true,
    plugins: [captureInputs],
  });
  const preloadBuild = await build({
    entryPoints: ['src/preload/translation.ts'],
    outfile: path.join(root, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    metafile: true,
    plugins: [captureInputs],
    banner: {
      js: `require('electron').webFrame.setIsolatedWorldInfo(2417,{securityOrigin:'https://controlled.invalid',csp:"default-src 'none'; style-src 'unsafe-inline'"});`,
    },
  });
  const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const uiPreloadFile = path.join(root, 'ui-preload.cjs');
  const uiPreloadBuild = await build({
    entryPoints: ['src/preload/translation-ui.ts'],
    outfile: uiPreloadFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    metafile: true,
    plugins: [captureInputs],
  });
  const files = [
    ...new Set([
      ...Object.keys(mainBuild.metafile.inputs),
      ...Object.keys(preloadBuild.metafile.inputs),
      ...Object.keys(uiPreloadBuild.metafile.inputs),
    ]),
    'src/preload/translation.ts',
    'tools/translation-qualification/integrated-run.mjs',
    'tools/translation-qualification/integrated-probe.ts',
    'tools/translation-qualification/integrated-result.mjs',
  ];
  const sources = files.map((file) => {
    const sha256 = loadedSources.get(path.resolve(file));
    if (!sha256 || hash(file) !== sha256) throw new Error('构建源码身份不一致');
    return { file, sha256 };
  });
  const compiledSha256 = hash(outfile),
    preloadSha256 = hash(path.join(root, 'preload.cjs'));
  const uiPreloadSha256 = hash(uiPreloadFile);
  fs.writeFileSync(
    path.join(root, 'identity.json'),
    JSON.stringify(
      {
        baseline: spawnSync('git', ['rev-parse', 'HEAD'], {
          encoding: 'utf8',
          windowsHide: true,
        }).stdout.trim(),
        source,
        sources,
        compiledSha256,
        preloadSha256,
        uiPreloadSha256,
        budget: { seconds: 180, requests: 100 },
        purpose:
          '原模块+生产bootstrap/preload/bridge/runtime+固定夹具adapter；双语/原位/还原及原文证据；不是免费Provider或完整P1',
      },
      null,
      2,
    ),
  );
  const env = { ...process.env, AIBROWSE_INTEGRATED_ROOT: root, AIBROWSE_CLIENT_SOURCE: source };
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
  const report = fs.existsSync(path.join(root, 'result.json'))
    ? JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'))
    : null;
  const sourcesStable =
    sources.every(({ file, sha256 }) => hash(file) === sha256) &&
    compiledSha256 === hash(outfile) &&
    uiPreloadSha256 === hash(uiPreloadFile) &&
    preloadSha256 === hash(path.join(root, 'preload.cjs'));
  const pass = sourcesStable && evaluateIntegrated(report, exitCode, forced);
  const summary = { root, exitCode, forced, sourcesStable, pass, error: report?.error ?? null };
  fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
  process.exitCode = pass ? 0 : 1;
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
} finally {
  clearTimeout(timer);
  fs.closeSync(fd);
  fs.unlinkSync(lock);
}

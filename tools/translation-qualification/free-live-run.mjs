import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import net from 'node:net';
import console from 'node:console';
import { setTimeout, clearTimeout } from 'node:timers';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { FIXTURE, evaluateFreeLive } from './free-live-result.mjs';
const execute = process.argv.includes('--execute');
const proxy = process.argv.includes('--proxy');
const program = process.argv.find((v, i) => i > 1 && !v.startsWith('--'));
if (!program || !path.isAbsolute(program) || path.basename(program) !== 'content_main.js')
  throw Error('需要固定原content_main.js绝对路径');
const root = path.resolve('log/free-live-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sources = new Map();
const folder = path.dirname(fileURLToPath(import.meta.url));
for (const name of ['free-live-run.mjs', 'free-live-worker.mjs', 'free-live-result.mjs']) {
  const file = path.join(folder, name);
  sources.set(file, hash(fs.readFileSync(file)));
}
const output = path.join(root, 'adapter.cjs');
await build({
  entryPoints: ['src/main/translation/free-service-adapter.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  plugins: [
    {
      name: 'exact-inputs',
      setup(builder) {
        builder.onLoad({ filter: /\.ts$/ }, (args) => {
          const contents = fs.readFileSync(args.path);
          sources.set(args.path, hash(contents));
          return { contents, loader: 'ts' };
        });
      },
    },
  ],
});
const identity = {
  createdAt: new Date().toISOString(),
  mode: execute ? 'execute' : 'prepare-only',
  budget: { totalSeconds: 90, perServiceSeconds: 30, perServiceRequests: 1, totalRequests: 2 },
  fixture: FIXTURE,
  targetLanguage: 'zh-CN',
  services: ['google', 'bing'],
  programSha256: '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  program,
  sourceIdentities: [...sources].map(([file, sha256]) => ({ file, sha256 })),
  compiledSha256: hash(fs.readFileSync(output)),
  route: proxy ? 'loopback-proxy-7890' : 'direct',
  semanticOracle: '主协调检查中文语义、17/Ada/占位符和逐段对应；状态200不算通过',
};
fs.writeFileSync(path.join(root, 'identity.json'), JSON.stringify(identity, null, 2));
if (!execute) {
  console.log(JSON.stringify({ root, prepared: true, networkRequests: 0 }));
} else {
  let proxyReady = true;
  if (proxy)
    proxyReady = await new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port: 7890 });
      const finish = (ok) => {
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(1500, () => finish(false));
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
    });
  if (!proxyReady) {
    fs.writeFileSync(
      path.join(root, 'summary.json'),
      JSON.stringify({
        routeUnavailable: true,
        requests: 0,
        protocolPassed: false,
        overallPassed: false,
      }),
    );
    process.exitCode = 1;
    console.log(JSON.stringify({ root, routeUnavailable: true, requests: 0 }));
  } else {
    const env = { ...process.env, AIBROWSE_FREE_ROOT: root, AIBROWSE_FREE_PROGRAM: program };
    for (const key of Object.keys(env))
      if (/^(https?_proxy|all_proxy|no_proxy|node_options|node_use_env_proxy)$/i.test(key))
        delete env[key];
    if (proxy) {
      env.HTTP_PROXY = 'http://127.0.0.1:7890';
      env.HTTPS_PROXY = env.HTTP_PROXY;
      env.NO_PROXY = 'localhost,127.0.0.1';
    }
    const child = spawn(
      process.execPath,
      [...(proxy ? ['--use-env-proxy'] : []), path.join(folder, 'free-live-worker.mjs')],
      { env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] },
    );
    let forced = false;
    const timer = setTimeout(() => {
      forced = true;
      child.kill();
    }, 90000);
    const exitCode = await new Promise((resolve) => {
      child.once('close', resolve);
      child.once('error', () => resolve(-1));
    });
    clearTimeout(timer);
    const resultFile = path.join(root, 'result.json');
    const result = fs.existsSync(resultFile)
      ? JSON.parse(fs.readFileSync(resultFile, 'utf8'))
      : null;
    const sourcesStable =
      [...sources].every(([file, digest]) => hash(fs.readFileSync(file)) === digest) &&
      identity.compiledSha256 === hash(fs.readFileSync(output));
    const summary = {
      root,
      exitCode,
      forced,
      sourcesStable,
      ...evaluateFreeLive(result, identity, exitCode, forced, sourcesStable),
    };
    fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.protocolPassed ? 0 : 1;
  }
}

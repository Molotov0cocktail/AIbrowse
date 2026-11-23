import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout, clearTimeout } from 'node:timers';
import { build } from 'esbuild';
import { acquireProbeLock } from './probe-process.mjs';

const mode = process.argv[2];
if (
  ![
    'prepare',
    'preflight',
    'execute',
    'workspace',
    'workspace-diagnostic',
    'workspace-adoption',
    'workspace-pdf',
    'workspace-context',
  ].includes(mode) ||
  process.argv.length !== 3
)
  throw Error('只接受固定的模型资格模式');
const repository = path.resolve(import.meta.dirname, '../..');
process.chdir(repository);
const root = path.join(repository, 'log', 'model-live-' + randomUUID());
fs.mkdirSync(root);
const source = path.join(process.env.APPDATA, 'aibrowse');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = (file) => sha(fs.readFileSync(file));
const inputs = new Map();
for (const name of [
  'model-live-run.mjs',
  'model-live-policy.ts',
  'model-live-entry.ts',
  'probe-process.mjs',
]) {
  const file = path.join(import.meta.dirname, name);
  inputs.set(file, digest(file));
}
const entry = path.join(root, 'entry.cjs');
await build({
  entryPoints: ['tools/translation-qualification/model-live-entry.ts'],
  outfile: entry,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  logLevel: 'silent',
  plugins: [
    {
      name: 'exact-model-inputs',
      setup(builder) {
        builder.onLoad({ filter: /\.ts$/ }, (args) => {
          const contents = fs.readFileSync(args.path);
          inputs.set(args.path, sha(contents));
          return { contents, loader: 'ts' };
        });
      },
    },
  ],
});
const electron = path.join(repository, 'node_modules/electron/dist/electron.exe');
const binding = {
  mode,
  createdAt: new Date().toISOString(),
  requestBudget:
    mode === 'execute'
      ? 6
      : mode === 'workspace'
        ? 5
        : ['workspace-diagnostic', 'workspace-adoption'].includes(mode)
          ? 2
          : mode === 'workspace-pdf'
            ? 1
            : mode === 'workspace-context'
              ? 3
              : 0,
  perRequestMs: 45000,
  lifetimeMs: 330000,
  model: 'deepseek-flash',
  endpoint: 'https://api.deepseek.com/chat/completions',
  entrySha256: digest(entry),
  electronSha256: digest(electron),
  inputs: [...inputs].map(([file, sha256]) => ({ file, sha256 })),
};
fs.writeFileSync(path.join(root, 'binding.json'), JSON.stringify(binding, null, 2));
fs.writeFileSync(
  path.join(root, 'package.json'),
  JSON.stringify({ name: 'aibrowse-model-qualification', main: 'entry.cjs' }),
);
const stable = () =>
  binding.inputs.every(({ file, sha256 }) => digest(file) === sha256) &&
  digest(entry) === binding.entrySha256 &&
  digest(electron) === binding.electronSha256;
if (!stable()) throw Error('构建输入改变');
if (mode === 'prepare') {
  console.log(JSON.stringify({ root, prepared: true, requests: 0 }));
} else {
  const release = acquireProbeLock();
  try {
    // No credential values or arbitrary inherited runtime switches reach the child.
    const env = {};
    for (const name of [
      'SystemRoot',
      'WINDIR',
      'PATH',
      'PATHEXT',
      'COMSPEC',
      'APPDATA',
      'LOCALAPPDATA',
      'USERPROFILE',
      'TEMP',
      'TMP',
    ]) {
      if (process.env[name]) env[name] = process.env[name];
    }
    env.AIBROWSE_MODEL_SOURCE = source;
    env.AIBROWSE_MODEL_MODE = mode;
    const output = fs.openSync(path.join(root, 'process-output.txt'), 'wx');
    const child = spawn(electron, [root], {
      cwd: repository,
      windowsHide: true,
      env,
      stdio: ['ignore', output, output],
    });
    fs.closeSync(output);
    let deadlineExceeded = false;
    const deadline = setTimeout(() => {
      deadlineExceeded = true;
      child.kill();
    }, 330000);
    const exit = await new Promise((resolve) => {
      child.once('error', () => resolve({ exitCode: null, launchFailed: true }));
      child.once('close', (exitCode) => resolve({ exitCode }));
    });
    clearTimeout(deadline);
    const processResult = { ...exit, deadlineExceeded, sourcesStable: stable() };
    fs.writeFileSync(
      path.join(root, 'process-result.json'),
      JSON.stringify(processResult, null, 2),
    );
    let result;
    try {
      result = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
    } catch {
      result = {};
    }
    const passed =
      exit.exitCode === 0 &&
      !deadlineExceeded &&
      processResult.sourcesStable &&
      result.complete === true &&
      result.sourceUnchanged === true &&
      result.secretAbsent === true &&
      (mode !== 'preflight' || result.requests === 0);
    console.log(
      JSON.stringify({
        root,
        mode,
        passed,
        requests: result.requests ?? null,
        hasKey: result.hasKey === true,
        cipherAvailable: result.cipherAvailable === true,
        targetAuthorized: result.targetAuthorized === true,
        semanticReview: binding.requestBudget ? '待人工复核' : '未调用模型',
      }),
    );
    process.exitCode = passed ? 0 : 1;
  } finally {
    release();
  }
}

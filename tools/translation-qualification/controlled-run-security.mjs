import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { runProbeProcess } from './probe-process.mjs';
const root = path.resolve(
  'log/translation-integration-20261107/controlled-security-' + randomUUID(),
);
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/controlled-security-probe.ts';
const outfile = path.join(root, 'probe.cjs');
await build({
  entryPoints: [source],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});
fs.writeFileSync(
  path.join(root, 'identity.json'),
  JSON.stringify(
    {
      baseline: spawnSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
        windowsHide: true,
      }).stdout.trim(),
      source,
      sha256: createHash('sha256').update(fs.readFileSync(source)).digest('hex'),
      runnerSha256: createHash('sha256')
        .update(fs.readFileSync('tools/translation-qualification/controlled-run-security.mjs'))
        .digest('hex'),
      processHelperSha256: createHash('sha256')
        .update(fs.readFileSync('tools/translation-qualification/probe-process.mjs'))
        .digest('hex'),
      compiledSha256: createHash('sha256').update(fs.readFileSync(outfile)).digest('hex'),
      budget: { seconds: 180, requests: 100 },
      purpose: '隔离world CSP覆盖API与DOM资源外发；本机合成输入，无原模块，无真实Provider',
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_CONTROLLED_ROOT');
const result = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const executionCompleted =
  execution.exitCode === 0 &&
  !execution.forced &&
  result.completed === true &&
  result.willQuit === true &&
  result.error === null;
if (!executionCompleted) process.exitCode = 1;
process.stdout.write(
  JSON.stringify({ root, ...execution, executionCompleted, result }, null, 2) + '\n',
);

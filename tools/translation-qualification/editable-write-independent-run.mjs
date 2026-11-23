import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { runProbeProcess } from './probe-process.mjs';

const root = path.resolve(
  'log/translation-integration-20261107/editable-write-independent-' + randomUUID(),
);
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/editable-write-independent-probe.ts';
const files = [
  source,
  'tools/translation-qualification/editable-write-independent-run.mjs',
  'src/main/translation/client-editable-guard.ts',
  'tools/translation-qualification/probe-process.mjs',
  'node_modules/electron/dist/electron.exe',
];
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = Object.fromEntries(files.map((file) => [file, hash(file)]));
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
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      before,
      compiled: hash(outfile),
      budget: { milliseconds: 55000, network: 0 },
      scope: '独立guard真实DOM/Range，信任事件和transport明确替身；不证明真实用户UI',
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(
  root,
  outfile,
  'AIBROWSE_EDITABLE_WRITE_INDEPENDENT_ROOT',
  55000,
);
const result = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const stable = files.every((file) => hash(file) === before[file]);
const pass =
  stable &&
  result.completed &&
  result.willQuit &&
  !result.error &&
  result.network === 0 &&
  execution.exitCode === 0 &&
  !execution.forced &&
  Object.keys(result.checks).length === 19 &&
  Object.values(result.checks).every((value) => value === true);
const summary = { root, stable, pass, execution, ...result };
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!pass) process.exitCode = 1;

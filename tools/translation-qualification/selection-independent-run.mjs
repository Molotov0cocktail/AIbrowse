import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { runProbeProcess } from './probe-process.mjs';
const root = path.resolve(
  'log/translation-integration-20261107/selection-independent-' + randomUUID(),
);
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/selection-independent-probe.ts';
const files = [
  source,
  'tools/translation-qualification/selection-independent-run.mjs',
  'tools/translation-qualification/probe-process.mjs',
  'src/main/translation/client-selection-guard.ts',
  'src/main/translation/source-projection.ts',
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
      purpose:
        '真实Chromium Range/DOM与生产guard+ledger；trust明确为替身，零网络，不作真实用户入口证明',
      budget: { seconds: 60, externalRequests: 0, providerCalls: 0 },
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_SELECTION_INDEPENDENT_ROOT');
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const stable = files.every((file) => hash(file) === before[file]);
const pass =
  stable &&
  report.completed === true &&
  report.willQuit === true &&
  report.network === 0 &&
  Object.keys(report.checks).length === 24 &&
  Object.values(report.checks).every((v) => v === true) &&
  execution.forced === false &&
  execution.exitCode === 0;
const summary = { root, execution, stable, pass, ...report };
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!pass) process.exitCode = 1;

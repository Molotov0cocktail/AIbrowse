import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { extractGuardedEditable } from './input-editable-original.mjs';
import { runProbeProcess } from './probe-process.mjs';
const directory = path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
  ),
  original = await extractGuardedEditable(directory),
  root = path.resolve(
    'log/translation-integration-20261107/input-editable-original-' + randomUUID(),
  );
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/input-editable-original-probe.ts',
  files = [
    source,
    'tools/translation-qualification/input-editable-original-run.mjs',
    'tools/translation-qualification/input-editable-original.mjs',
    'src/main/translation/client-editable-guard.ts',
    'src/main/translation/client-input-guard.ts',
    'src/main/translation/client-input-patch.ts',
    'tools/translation-qualification/probe-process.mjs',
    'node_modules/electron/dist/electron.exe',
  ],
  hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
  before = Object.fromEntries(files.map((file) => [file, hash(file)])),
  outfile = path.join(root, 'probe.cjs');
await build({
  entryPoints: [source],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});
fs.writeFileSync(path.join(root, 'original.json'), JSON.stringify(original));
fs.writeFileSync(
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      before,
      compiled: hash(outfile),
      sourceSha256: original.sourceSha256,
      budget: { seconds: 60, network: 0 },
      scope:
        '生产CE/input guards+实际patched Aw/D2/L2；DOM/Range真实，trust/Provider/主grant/UI控件明确替身',
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(
    root,
    outfile,
    'AIBROWSE_INPUT_EDITABLE_ORIGINAL_ROOT',
    55000,
  ),
  result = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8')),
  stable = files.every((file) => hash(file) === before[file]),
  pass =
    stable &&
    result.completed &&
    result.willQuit &&
    result.network === 0 &&
    execution.exitCode === 0 &&
    !execution.forced &&
    Object.keys(result.checks).length >= 40 &&
    Object.values(result.checks).every((v) => v === true);
const summary = { root, stable, pass, execution, ...result };
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!pass) process.exitCode = 1;

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const root = path.resolve(
  'log/translation-integration-20261107/atomic-history-load-' + randomUUID(),
);
fs.mkdirSync(root);
const sources = [
  'src/main/translation/atomic-state-store.ts',
  'src/main/translation/client-settings.ts',
  'src/main/translation/glossary-store.ts',
  'tools/translation-qualification/atomic-history-load-probe.ts',
];
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = Object.fromEntries(sources.map((file) => [file, hash(file)]));
fs.writeFileSync(
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      purpose: '128库/20000条近8MiB与10历史批次，实际占用、普通设置写放大及观察性耗时内存',
      budget: { seconds: 180, processes: 1, network: 0 },
      before,
    },
    null,
    2,
  ),
);
const worker = path.join(root, 'probe.cjs');
await build({
  entryPoints: [sources[3]],
  outfile: worker,
  platform: 'node',
  format: 'cjs',
  bundle: true,
});
const result = spawnSync(process.execPath, [worker, root], {
  windowsHide: true,
  encoding: 'utf8',
  timeout: 180000,
});
const stable = sources.every((file) => hash(file) === before[file]);
fs.writeFileSync(
  path.join(root, 'execution.json'),
  JSON.stringify(
    {
      status: result.status,
      error: result.error?.message,
      stdout: result.stdout,
      stderr: result.stderr,
      stable,
      compiled: hash(worker),
    },
    null,
    2,
  ),
);
process.stdout.write(
  JSON.stringify({
    root,
    pass: result.status === 0 && stable,
    stable,
    status: result.status,
    stderr: result.stderr,
  }) + '\n',
);
if (result.status !== 0 || !stable) process.exitCode = 1;

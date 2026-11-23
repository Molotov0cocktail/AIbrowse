import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const root = path.resolve(
  'log/translation-integration-20261107/atomic-history-crash-matrix-' + randomUUID(),
);
fs.mkdirSync(root);
const sources = [
  'src/main/translation/atomic-state-store.ts',
  'src/main/translation/client-settings.ts',
  'src/main/translation/glossary-store.ts',
  'tools/translation-qualification/atomic-history-crash-worker.ts',
];
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = Object.fromEntries(sources.map((file) => [file, hash(file)]));
const worker = path.join(root, 'worker.cjs');
await build({
  entryPoints: [sources[3]],
  outfile: worker,
  platform: 'node',
  format: 'cjs',
  bundle: true,
});
fs.writeFileSync(
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      before,
      compiled: hash(worker),
      purpose: 'v2联合数据历史/历史删除/v1升级在真实Node进程终止后重开与同ID重试；不证明OS断电',
      budget: { seconds: 120, scenes: 37, nodeProcesses: 111, network: 0 },
    },
    null,
    2,
  ),
);
const start = Date.now(),
  scenes = [];
let processes = 0,
  error;
try {
  for (const [scenario, blocks] of [
    ['history', 4],
    ['upgrade', 2],
    ['delete', 1],
  ]) {
    const points = [];
    for (const point of ['block-written', 'block-synced', 'block-linked', 'block-published'])
      for (let ordinal = 1; ordinal <= blocks; ordinal++) points.push([point, ordinal]);
    points.push(['manifest-synced', 1], ['before-manifest-publish', 1], ['manifest-published', 1]);
    for (const [point, ordinal] of points) {
      const workspace = path.resolve(
        'log/translation-integration-20261107/atomic-history-crash-' + randomUUID(),
      );
      const scene = { scenario, point, ordinal, workspace, pass: false };
      scenes.push(scene);
      for (const mode of ['crash', 'inspect', 'retry']) {
        assert(Date.now() - start < 120000 && processes < 111, '预定矩阵预算耗尽');
        const result = spawnSync(
          process.execPath,
          [worker, mode, workspace, scenario, point, String(ordinal)],
          {
            windowsHide: true,
            encoding: 'utf8',
            timeout: Math.min(10000, 120000 - (Date.now() - start)),
          },
        );
        processes++;
        fs.writeFileSync(
          path.join(root, processes + '.json'),
          JSON.stringify(
            {
              mode,
              workspace,
              status: result.status,
              error: result.error?.message,
              stdout: result.stdout,
              stderr: result.stderr,
            },
            null,
            2,
          ),
        );
        assert.equal(
          result.status,
          mode === 'crash' ? 91 : 0,
          scenario + '/' + point + '/' + ordinal + '/' + mode,
        );
      }
      scene.pass = true;
    }
  }
} catch (cause) {
  error = String(cause);
}
const stable = sources.every((file) => hash(file) === before[file]);
const summary = {
  root,
  pass:
    !error && stable && scenes.length === 37 && scenes.every((s) => s.pass) && processes === 111,
  stable,
  processes,
  scenes,
  error,
  durationMs: Date.now() - start,
  native: 'NOT RUN',
  network: 0,
  provider: 0,
};
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!summary.pass) process.exitCode = 1;

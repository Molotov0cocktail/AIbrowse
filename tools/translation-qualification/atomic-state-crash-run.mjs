import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
const root = path.resolve(
  'log/translation-integration-20261107/atomic-state-crash-matrix-' + randomUUID(),
);
fs.mkdirSync(root, { recursive: true });
const files = [
  'tools/translation-qualification/atomic-state-crash-run.mjs',
  'tools/translation-qualification/atomic-state-crash-worker.ts',
  'src/main/translation/atomic-state-store.ts',
  'src/main/translation/client-settings.ts',
  'src/main/translation/glossary-store.ts',
];
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = Object.fromEntries(files.map((file) => [file, hash(file)]));
const worker = path.join(root, 'worker.cjs');
await build({
  entryPoints: [files[1]],
  outfile: worker,
  bundle: true,
  platform: 'node',
  format: 'cjs',
});
const initialize = [
  'block-written',
  'block-synced',
  'block-linked',
  'block-published',
  'bootstrap-prepared',
  'marker-published',
  'directory-published',
  'marker-active',
];
const commit = [
  'block-written',
  'block-synced',
  'block-linked',
  'block-published',
  'manifest-synced',
  'before-manifest-publish',
  'manifest-published',
];
const commitOnly = process.argv.includes('--commit-only');
const expectedScenes = commitOnly ? 7 : 15;
const expectedProcesses = commitOnly ? 21 : 37;
fs.writeFileSync(
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      before,
      compiled: hash(worker),
      purpose: '新用户首建及双参与者提交的受控process.exit边界；不证明断电或旧文件迁移终止',
      budget: { seconds: 60, scenes: expectedScenes, nodeProcesses: expectedProcesses, network: 0 },
    },
    null,
    2,
  ),
);
const started = Date.now();
let processes = 0;
const scenes = [];
const run = (mode, workspace, point, expected) => {
  const remaining = 60000 - (Date.now() - started);
  assert(remaining > 0 && processes < expectedProcesses, '矩阵预算耗尽');
  processes++;
  const result = spawnSync(process.execPath, [worker, mode, workspace, ...(point ? [point] : [])], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: Math.min(5000, remaining),
  });
  fs.writeFileSync(
    path.join(root, `${processes}-${mode}.json`),
    JSON.stringify(
      {
        mode,
        workspace,
        point,
        status: result.status,
        error: result.error?.message,
        stdout: result.stdout,
        stderr: result.stderr,
      },
      null,
      2,
    ),
  );
  assert.equal(result.status, expected, `场景进程失败 ${mode}/${point}`);
};
let error;
try {
  for (const [mode, points] of commitOnly
    ? [['commit', commit]]
    : [
        ['initialize', initialize],
        ['commit', commit],
      ])
    for (const point of points) {
      const workspace = path.resolve(
        'log/translation-integration-20261107/atomic-state-crash-' + randomUUID(),
      );
      const scene = { mode, point, workspace, pass: false };
      scenes.push(scene);
      run(mode, workspace, point, 91);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(workspace, 'reached.json'), 'utf8')), {
        checkpoint: point,
      });
      run('inspect', workspace, undefined, 0);
      const inspect = JSON.parse(fs.readFileSync(path.join(workspace, 'inspect.json'), 'utf8'));
      const published = mode === 'commit' && point === 'manifest-published';
      assert.equal(inspect.generation, published ? 2 : 1);
      assert.equal(inspect.settingsRevision, published ? 1 : 0);
      assert.equal(inspect.glossaryRevision, published ? 1 : 0);
      assert.equal(inspect.targetLanguage, published ? 'ja' : 'zh-CN');
      assert.equal(inspect.terms, published ? 1 : 0);
      if (mode === 'commit') {
        run('retry', workspace, undefined, 0);
        const retry = JSON.parse(fs.readFileSync(path.join(workspace, 'retry.json'), 'utf8'));
        assert.equal(retry.generation, 2);
        assert.equal(retry.settingsRevision, 1);
        assert.equal(retry.glossaryRevision, 1);
        assert.equal(retry.targetLanguage, 'ja');
        assert.equal(retry.terms, 1);
        assert.deepEqual(retry.operation, { status: 'committed', generation: 2 });
      }
      scene.pass = true;
    }
} catch (cause) {
  error = String(cause);
}
const stable = files.every((file) => hash(file) === before[file]);
const pass =
  !error &&
  stable &&
  scenes.length === expectedScenes &&
  scenes.every((scene) => scene.pass) &&
  processes === expectedProcesses;
const summary = {
  root,
  pass,
  stable,
  processes,
  durationMs: Date.now() - started,
  network: 0,
  provider: 0,
  error,
  scenes,
};
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!pass) process.exitCode = 1;

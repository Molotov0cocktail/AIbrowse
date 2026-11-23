import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { createHash } from 'node:crypto';

const root = path.resolve('log/translation-integration-20261107');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const implementation = read(path.join(root, 'atomic-history-implementation.json'));
const sourceHashes = {};
for (const [file, expected] of Object.entries(implementation.files)) {
  sourceHashes[file] = hash(file);
  assert.equal(sourceHashes[file], expected, file);
}
const reports = [
  'atomic-history-regression.json',
  'atomic-history-final-faults.json',
  'atomic-history-independent-tests.json',
];
const tests = new Map();
const testReports = [];
for (const name of reports) {
  const report = read(path.join(root, name));
  assert(report.success && report.numFailedTests === 0 && report.numPendingTests === 0);
  let count = 0;
  for (const suite of report.testResults)
    for (const result of suite.assertionResults) {
      assert.equal(result.status, 'passed');
      tests.set(suite.name + ':' + result.fullName, true);
      count++;
    }
  assert.equal(count, report.numTotalTests);
  testReports.push({ name, tests: count, sha256: hash(path.join(root, name)) });
}
const boundaryName = 'atomic-history-independent-byte-boundary.json';
const boundary = read(path.join(root, boundaryName));
assert(boundary.success && boundary.numPassedTests === 1 && boundary.numFailedTests === 0);
for (const suite of boundary.testResults)
  for (const result of suite.assertionResults)
    if (result.status === 'passed') tests.set(suite.name + ':' + result.fullName, true);
testReports.push({
  name: boundaryName,
  tests: 1,
  filteredPreviouslyVerified: boundary.numPendingTests,
  sha256: hash(path.join(root, boundaryName)),
});

const crashRoot = path.join(
  root,
  'atomic-history-crash-matrix-8c04b688-87b9-4b44-b4e2-d1fdacfa1851',
);
const input = read(path.join(crashRoot, 'input.json'));
const summary = read(path.join(crashRoot, 'summary.json'));
for (const [file, expected] of Object.entries(input.before))
  assert.equal(hash(file), expected, file);
assert.equal(hash(path.join(crashRoot, 'worker.cjs')), input.compiled);
assert(summary.pass && summary.stable && summary.scenes.length === 37 && summary.processes === 111);
let ordinal = 0;
const sceneCounts = {};
for (const scene of summary.scenes) {
  assert(scene.pass);
  sceneCounts[scene.scenario] = (sceneCounts[scene.scenario] ?? 0) + 1;
  const reached = read(path.join(scene.workspace, 'reached.json'));
  assert.deepEqual(reached, { point: scene.point, ordinal: scene.ordinal });
  for (const mode of ['crash', 'inspect', 'retry']) {
    const raw = read(path.join(crashRoot, ++ordinal + '.json'));
    assert.equal(raw.mode, mode);
    assert.equal(raw.workspace, scene.workspace);
    assert.equal(raw.status, mode === 'crash' ? 91 : 0);
    assert(!raw.error);
    if (mode !== 'crash') {
      const result = read(path.join(scene.workspace, mode + '.json'));
      assert.deepEqual(JSON.parse(raw.stdout), result);
      assert(result.pass && result.mode === mode && result.scenario === scene.scenario);
      assert.equal(result.checkpoint, scene.point);
      assert.equal(result.ordinal, scene.ordinal);
      const published = scene.point === 'manifest-published' || mode === 'retry';
      assert.equal(
        result.generation,
        scene.scenario === 'upgrade'
          ? 2
          : scene.scenario === 'history'
            ? published
              ? 3
              : 2
            : published
              ? 4
              : 3,
      );
      assert.equal(
        result.receipt,
        scene.scenario === 'upgrade' ? null : published ? 'committed' : 'not-committed',
      );
    }
  }
}
assert.equal(ordinal, 111);

const loadRoot = path.join(root, 'atomic-history-load-7dad0a94-751e-470a-8700-890d9a035914');
const loadInput = read(path.join(loadRoot, 'input.json'));
const execution = read(path.join(loadRoot, 'execution.json'));
const result = read(path.join(loadRoot, 'result.json'));
for (const [file, expected] of Object.entries(loadInput.before))
  assert.equal(hash(file), expected, file);
assert(execution.stable && execution.status === 0 && result.pass);
assert.equal(hash(path.join(loadRoot, 'probe.cjs')), execution.compiled);
assert.deepEqual(JSON.parse(execution.stdout), result);
const manifestFile = path.join(loadRoot, 'atomic-state-v1/manifest.json');
const manifest = read(manifestFile);
const blockRoot = path.join(loadRoot, 'atomic-state-v1/blocks');
const readBlock = (ref, kind) => {
  const file = path.join(blockRoot, ref.name);
  assert.equal(hash(file), ref.sha256);
  assert.equal(fs.statSync(file).nlink, 1);
  const block = read(file);
  assert.equal(block.kind, kind);
  assert.equal(block.version, 1);
  return block.state;
};
const settingsHistory = readBlock(manifest.settingsHistory, 'settingsHistory');
const termHistory = readBlock(manifest.termHistory, 'termHistory');
assert.equal(settingsHistory.entries.length, 1);
assert.equal(termHistory.batches.length, 10);
assert.equal(termHistory.batches.flatMap((b) => b.items).length, 1280);
const references = new Map(
  [
    manifest.settings,
    manifest.glossary,
    manifest.settingsHistory,
    manifest.termHistory,
    ...settingsHistory.entries.map((e) => e.reference),
    ...termHistory.batches.map((e) => e.reference),
  ].map((r) => [r.name, r]),
);
let activeBytes = fs.statSync(manifestFile).size;
const payloads = [];
for (const ref of references.values()) {
  const kind = ref.name.slice(0, ref.name.indexOf('-'));
  const state = readBlock(ref, kind);
  activeBytes += fs.statSync(path.join(blockRoot, ref.name)).size;
  if (kind === 'glossary') {
    assert.equal(state.terms.length, 128);
    assert.equal(
      state.terms.reduce((n, t) => n + t.glossaries.length, 0),
      20000,
    );
    const bytes = Buffer.byteLength(JSON.stringify(state));
    assert(bytes <= 8 * 1024 * 1024 && bytes > 8 * 1024 * 1024 - 8192);
    payloads.push({ revision: state.revision, bytes });
  }
}
assert.equal(payloads.length, 11);
const diskBytes = fs
  .readdirSync(blockRoot)
  .reduce(
    (n, name) => n + fs.statSync(path.join(blockRoot, name)).size,
    fs.statSync(manifestFile).size,
  );
assert.equal(diskBytes, result.diskBytes);
assert.equal(activeBytes, diskBytes);
assert(activeBytes < 96 * 1024 * 1024);
assert(diskBytes + 8 * 1024 * 1024 + 1024 * 1024 + 65536 < 128 * 1024 * 1024);
const evidence = {
  scope: '独立核对现存证据；未重跑37场矩阵或满负载写入',
  pass: true,
  baseline: implementation.baseline,
  modelActual: '不可验证',
  sourceHashes,
  testReports,
  uniqueTests: tests.size,
  crash: { scenes: 37, processes: ordinal, sceneCounts, compiled: input.compiled, rawChecked: 111 },
  load: {
    activeBytes,
    diskBytes,
    references: references.size,
    glossaryPayloads: payloads,
    durationMs: result.durationsMs,
    settingsDurationMs: result.settingsDurationMs,
    reopenDurationMs: result.reopenDurationMs,
    performanceGate: 'NOT RUN，仅观察性原件，非主线程响应性通过',
  },
  redEvidencePreserved: implementation.redEvidence.map((name) => ({
    name,
    sha256: hash(path.join(root, name)),
  })),
  native: 'NOT RUN',
  network: 0,
  provider: 0,
};
fs.writeFileSync(
  path.join(root, 'atomic-history-independent-evidence.json'),
  JSON.stringify(evidence, null, 2),
);
process.stdout.write(
  JSON.stringify({ pass: true, tests: tests.size, crashProcesses: ordinal, activeBytes }) + '\n',
);

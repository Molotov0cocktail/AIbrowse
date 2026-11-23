import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Inspect completed synthetic evidence only; never launch Electron or mutate a profile.
const repository = fs.realpathSync('.');
const evidenceRoot = fs.realpathSync('log/translation-integration-20261107');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sentinel = 'SYNTHETIC-KEY-DO-NOT-EXPORT';
const results = [];
for (const argument of process.argv.slice(2)) {
  const root = fs.realpathSync(argument);
  assert.equal(path.dirname(root), evidenceRoot);
  assert(path.basename(root).startsWith('local-backup-ui-'));
  const input = read(path.join(root, 'input.json'));
  const report = read(path.join(root, 'result.json'));
  const summary = read(path.join(root, 'summary.json'));
  const execution = read(path.join(root, 'execution.json'));
  const accounting = read(path.join(root, 'accounting.json'));
  assert.equal(summary.pass, true);
  assert.equal(summary.stable, true);
  assert.deepEqual(execution, { exitCode: 0, forced: false });
  assert.equal(report.completed, true);
  assert.equal(report.willQuit, true);
  assert.equal(report.error, null);
  assert.equal(summary.realProviderCalls, 0);
  assert.deepEqual(accounting, { requests: 1, rejected: 0 });
  assert.equal(report.network.denied, 0);
  const reopen = Boolean(input.reopened);
  const gates = ['ordinaryEntry', 'originalSettings', 'originalBackupRoute', 'noNativeExtension'];
  gates.push(
    ...(reopen
      ? ['reopenedState', 'reopenedHistory', 'reopenedReadOnly']
      : [
          'cancelUnchanged',
          'keepCurrentUnchanged',
          'atomicImport',
          'safeExport',
          'historySecondImport',
          'settingsHistoryPreview',
          'settingsHistoryRestore',
          'glossaryHistoryPreview',
          'glossaryHistoryRestore',
          'historyDelete',
          'resetSettings',
          'unknownReceiptUi',
        ]),
  );
  assert.deepEqual(Object.keys(report.checks).sort(), gates.sort());
  assert(Object.values(report.checks).every((value) => value === true));
  assert(report.clicks.length > 0);
  assert(report.clicks.every((click) => click.trusted && click.expected));
  assert(!report.operations.some((operation) => operation.method === 'save' && operation.ok));

  let boundProductFiles = 0;
  for (const [file, expected] of Object.entries(input.binding)) {
    if (file.startsWith('tools/translation-qualification/')) continue;
    assert.equal(hash(path.resolve(repository, file)), expected, file);
    boundProductFiles++;
  }
  const archived = read(path.join(root, 'bound-tools.json'));
  assert.equal(archived.length, 3);
  for (const binding of archived) {
    assert.equal(binding.sha256, input.binding[binding.source]);
    assert.equal(path.basename(binding.file), binding.file);
    assert.equal(hash(path.join(root, 'bound-tools', binding.file)), binding.sha256);
  }
  for (const capture of report.captures)
    assert.equal(hash(path.join(root, 'captures', capture.name + '.png')), capture.sha256);

  const profile = fs.realpathSync(input.reopened?.profile ?? path.join(root, 'profile'));
  assert.equal(path.dirname(path.dirname(profile)), evidenceRoot);
  assert.equal(path.basename(profile), 'profile');
  const store = path.join(profile, 'translation/atomic-state-v1');
  const manifestFile = path.join(store, 'manifest.json');
  const manifest = read(manifestFile);
  const readBlock = (reference) => {
    assert(/^[a-zA-Z]+-[a-f0-9-]{36}-[a-f0-9]{64}\.json$/.test(reference.name));
    const file = path.join(store, 'blocks', reference.name);
    assert.equal(hash(file), reference.sha256);
    return read(file).state;
  };
  const state = {
    generation: manifest.generation,
    settings: readBlock(manifest.settings),
    glossary: readBlock(manifest.glossary),
    settingsHistory: readBlock(manifest.settingsHistory),
    termHistory: readBlock(manifest.termHistory),
  };
  assert.deepEqual(state, reopen ? report.reopenedState : report.historyFinal);
  assert.equal(state.generation, 8);
  assert.equal(state.settings.revision, 5);
  assert.equal(state.glossary.revision, 3);
  assert.equal(state.settings.values.service, 'google');
  assert.equal(state.settings.values.targetLanguage, 'zh-CN');
  assert.equal(state.glossary.terms[0].glossaries[0].v, '星云');
  assert.equal(String(state.glossary.clock), state.glossary.terms[0].lastUserOpTime);
  assert.deepEqual(
    manifest.receipts.map((receipt) => receipt.generation),
    [8, 7, 6, 5, 4, 3, 2],
  );
  assert.deepEqual(
    manifest.receipts.map((receipt) => receipt.kind),
    [
      'history-delete',
      'settings-reset',
      'history-delete',
      'glossary-restore',
      'settings-restore',
      'backup-import',
      'backup-import',
    ],
  );
  assert.equal(new Set(manifest.receipts.map((receipt) => receipt.id)).size, 7);
  assert.equal(manifest.operation.id, manifest.receipts[0].id);
  const settingsCopies = state.settingsHistory.entries.map((entry) => readBlock(entry.reference));
  assert.deepEqual(
    settingsCopies.map((copy) => copy.revision),
    [3, 2, 1],
  );
  assert.deepEqual(
    settingsCopies.map((copy) => copy.values.targetLanguage),
    ['en', 'ja', 'zh-CN'],
  );
  assert.deepEqual(
    settingsCopies.map((copy) => copy.values.service),
    ['bing', 'bing', 'google'],
  );
  const glossaryCopies = state.termHistory.batches.map((batch) => readBlock(batch.reference));
  assert.equal(glossaryCopies.length, 1);
  assert.equal(glossaryCopies[0].revision, 1);
  assert.equal(glossaryCopies[0].terms[0].glossaries[0].v, '星云');
  assert(state.glossary.clock > glossaryCopies[0].clock);
  const scanFiles = [
    manifestFile,
    path.join(root, 'result.json'),
    path.join(root, 'process.log'),
    ...fs.readdirSync(path.join(store, 'blocks')).map((file) => path.join(store, 'blocks', file)),
  ];
  if (reopen) {
    assert.deepEqual(state, input.reopened.expected);
    assert.equal(hash(manifestFile), input.reopened.manifestSha);
    assert(
      !report.operations.some(
        (operation) => operation.ok && ['commit', 'deleteHistory'].includes(operation.action),
      ),
    );
    assert.equal(report.dialogs.length, 0);
  } else {
    assert.equal(report.before.generation, 1);
    assert.equal(report.after.generation, 2);
    assert.equal(report.after.settings.revision, report.before.settings.revision + 1);
    assert.equal(report.after.glossary.revision, report.before.glossary.revision + 1);
    assert.deepEqual(
      readBlock(report.after.settingsHistory.entries[0].reference),
      report.before.settings,
    );
    assert.equal(report.after.glossary.clock, glossaryCopies[0].clock);
    const exports = path.join(root, 'synthetic-export.json');
    const exported = read(exports);
    assert.equal(hash(exports), report.exported.sha256);
    assert.equal(fs.statSync(exports).size, report.exported.bytes);
    assert.equal(exported.service, 'bing');
    assert.equal(exported.targetLanguage, 'ja');
    assert.equal(exported.terms.data[0].glossaries[0].v, '星云');
    assert(!Object.hasOwn(exported, 'translationServices'));
    assert.equal(
      report.operations.filter(
        (operation) => operation.replyFixture === 'committed-replaced-with-unknown',
      ).length,
      1,
    );
    assert.equal(
      report.operations.filter(
        (operation) => operation.action === 'operationStatus' && operation.outcome === 'committed',
      ).length,
      1,
    );
    assert.equal(
      report.operations.filter((operation) => operation.status === 'committed').length,
      7,
    );
    scanFiles.push(exports);
  }
  for (const file of scanFiles)
    assert(!fs.readFileSync(file, 'utf8').includes(sentinel), path.basename(file));
  results.push({
    run: path.basename(root),
    mode: reopen ? 'reopen' : 'history',
    pass: true,
    gates: gates.length,
    trustedClicks: report.clicks.length,
    dialogs: report.dialogs,
    boundProductFiles,
    archivedToolHashes: archived,
    manifestSha: hash(manifestFile),
    generation: state.generation,
    settingsRevision: state.settings.revision,
    glossaryRevision: state.glossary.revision,
    glossaryClock: state.glossary.clock,
    settingsBeforeCopyRevisions: settingsCopies.map((copy) => copy.revision),
    retainedGlossaryBeforeCopyRevision: glossaryCopies[0].revision,
    sentinelScannedFiles: scanFiles.length,
    uiErrorCount: report.uiErrors.length,
    uiErrorClasses: [
      ...new Set(
        report.uiErrors.map((error) =>
          /device-settings/.test(error) ? 'device-settings' : 'unsupported',
        ),
      ),
    ],
  });
}
assert.equal(results.length, 2);
process.stdout.write(
  JSON.stringify({ status: 'PASS_LIMITED_NATIVE_ARTIFACTS', nativeLaunched: 0, results }, null, 2) +
    '\n',
);

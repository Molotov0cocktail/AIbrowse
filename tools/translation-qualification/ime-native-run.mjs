import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID, createHash } from 'node:crypto';
import { runProbeProcess } from './probe-process.mjs';
const root = path.resolve('log/translation-integration-20261107/ime-native-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const files = [
  'tools/translation-qualification/ime-native-probe.cjs',
  'tools/translation-qualification/ime-native-run.mjs',
  'tools/translation-qualification/probe-process.mjs',
  'node_modules/electron/dist/electron.exe',
];
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const binding = Object.fromEntries(files.map((file) => [file, hash(file)]));
fs.writeFileSync(
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      binding,
      purpose:
        '隔离原UI干扰，比较有无Enter时Chromium原生composition commit及focus-out事件；不作产品通过证据',
      budget: { seconds: 30, scenarios: 2, externalRequests: 0, providerCalls: 0 },
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, path.resolve(files[0]), 'AIBROWSE_IME_PROBE_ROOT');
const stable = files.every((file) => hash(file) === binding[file]);
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const summary = {
  root,
  execution,
  stable,
  completed: report.completed,
  network: report.network,
  scenarios: report.scenarios.map((s) => ({
    withEnter: s.withEnter,
    compositionEnd: s.events.filter((e) => e.type === 'compositionend').length,
    compositionEndTrusted: s.events.filter((e) => e.type === 'compositionend' && e.trusted === true)
      .length,
    compositionEndUntrusted: s.events.filter(
      (e) => e.type === 'compositionend' && e.trusted === false,
    ).length,
    committedEnter: s.committedEnter,
    states: s.states,
  })),
};
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
process.exitCode =
  execution.exitCode === 0 &&
  !execution.forced &&
  stable &&
  report.completed &&
  report.willQuit &&
  !report.error &&
  report.network === 0
    ? 0
    : 1;

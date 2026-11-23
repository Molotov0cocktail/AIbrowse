import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { runProbeProcess } from './probe-process.mjs';

const root = path.resolve('log/translation-integration-20261107/ime-native-finish-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const files = [
  'tools/translation-qualification/ime-native-finish-probe.cjs',
  'tools/translation-qualification/ime-native-finish-run.mjs',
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
        '已知CDP insertText的结束不可信，单轮比较原生Tab/原生button焦点变化在composition尚活跃时是否产生可信结束；不改产品可信门、不冒充物理OS IME，未产生可信结束则停止该路线',
      budget: { seconds: 30, scenarios: 2, externalRequests: 0, providerCalls: 0 },
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, path.resolve(files[0]), 'AIBROWSE_IME_FINISH_ROOT');
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const stable = files.every((file) => hash(file) === binding[file]);
const completed =
  execution.exitCode === 0 &&
  execution.forced === false &&
  stable &&
  report.completed === true &&
  report.willQuit === true &&
  !report.error &&
  report.network === 0 &&
  report.scenarios.length === 2 &&
  report.scenarios.every((scene) => scene.events.length <= 64);
const summary = {
  root,
  execution,
  stable,
  completed,
  status: 'DIAGNOSTIC_ONLY',
  network: report.network,
  realProviderCalls: 0,
  physicalOsIme: false,
  scenarios: report.scenarios.map((scene) => ({
    method: scene.method,
    endTrusted: scene.endTrusted,
    endUntrusted: scene.endUntrusted,
    postEnter: scene.postEnter,
    states: scene.states,
  })),
};
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
process.exitCode = completed ? 0 : 1;

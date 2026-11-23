import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { extractEditableOriginal } from './input-editable-feasibility-original.mjs';
import { runProbeProcess } from './probe-process.mjs';

const directory =
  process.argv[2] ??
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
  );
const original = extractEditableOriginal(directory);
const root = path.resolve(
  'log/translation-integration-20261107/input-editable-feasibility-' + randomUUID(),
);
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/input-editable-feasibility-probe.ts';
const files = [
  source,
  'tools/translation-qualification/input-editable-feasibility-run.mjs',
  'tools/translation-qualification/input-editable-feasibility-original.mjs',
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
fs.writeFileSync(path.join(root, 'original.json'), JSON.stringify(original));
fs.writeFileSync(
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      before,
      compiled: hash(outfile),
      originalSource: original.sourceSha256,
      originalFunctionIdentities: original.identities,
      purpose:
        '实际原Aw/D2/L2在真实Chromium DOM/Range/Selection/execCommand上的可行性与结构反例；不改原函数正文，不作产品资格PASS',
      budget: { seconds: 60, requests: 0, realProviders: 0 },
      real: ['DOM', 'Range/Selection', 'MutationObserver', 'focus', 'execCommand', '原30函数字节'],
      substitutes: [
        'Bme返回固定Translated',
        'tB固定目标en',
        'E2允许',
        'UI/loading/target-bar控件回调端口',
        'Na使用实际同毫秒定时器',
        'page-paste案例的beforeinput由页面夹具显式合成，isTrusted保持false',
      ],
      notProven: ['真实用户输入/原UI', 'IME', '产品guard与来源隔离', '框架编辑器', '完整CE验收'],
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_INPUT_EDITABLE_FEASIBILITY_ROOT');
const result = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const stable = files.every((file) => hash(file) === before[file]);
const collected =
  stable &&
  result.completed === true &&
  result.willQuit === true &&
  result.network === 0 &&
  execution.exitCode === 0 &&
  !execution.forced &&
  result.cases.length === 8 &&
  result.cases.every((item) => item.collected);
const summary = {
  root,
  collected,
  stable,
  execution,
  network: result.network,
  cases: result.cases.map((item) => ({
    name: item.name,
    collected: item.collected,
    observation: item.observation,
    outsideUnchanged: item.outsideUnchanged,
    outsideListenersPresent: item.outsideListenersPresent,
    error: item.error,
  })),
  error: result.error,
  meaning: 'collected仅表示有界采集完整；false安全oracle与原缺陷是保留证据，不改称产品通过',
};
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!collected) process.exitCode = 1;

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { runProbeProcess, evaluateNamedChecks } from './probe-process.mjs';
const root = path.resolve('log/translation-integration-20261107/hover-independent-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/hover-independent-probe.ts';
const files = [
  source,
  'tools/translation-qualification/hover-independent-run.mjs',
  'tools/translation-qualification/probe-process.mjs',
  'src/main/translation/source-projection.ts',
  'src/main/translation/source-projection-structure.ts',
  'src/main/translation/client-hover-guard.ts',
  'src/main/translation/client-hover-patch.ts',
  'src/main/translation/client-input-patch.ts',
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
        '生产guard+两ledger与原Qw/T1/MO/bO串联；真实Chromium DOM，trust/segmentation/throttle/provider/render helper为明确替身，不作native用户交互证据',
      budget: { seconds: 60, externalRequests: 0, providerCalls: 0 },
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_HOVER_INDEPENDENT_ROOT');
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const names = [
  '精确loading插入后授权保持',
  '退役只清确切loading',
  'loading退役幂等',
  'loading拒绝connected',
  'loading拒绝text',
  'loading拒绝foreign',
  ...['inplace', 'only'].flatMap((mode) =>
    [
      '原bO携validator',
      '原MO继承授权',
      '第1段后保持',
      '第2段后保持',
      '双段原链完成',
      '最终授权有效',
      '原文投影保持',
    ].map((name) => mode + name),
  ),
  '目标替换初始保持',
  ...[
    'own-text',
    'same-text',
    'text-aba',
    'target-aba',
    'ancestor-aba',
    'new-content',
    'own-loading',
    'spoof-loading',
    'retire',
  ].map((kind) => kind + '判定'),
];
const stable = files.every((file) => hash(file) === before[file]);
const pass = stable && report.network === 0 && evaluateNamedChecks(report, execution, names);
const summary = { root, execution, stable, pass, checks: report.checks, error: report.error };
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!pass) process.exitCode = 1;

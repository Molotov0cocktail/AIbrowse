import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { runProbeProcess, evaluateNamedChecks } from './probe-process.mjs';
const root = path.resolve('log/translation-integration-20261107/hover-ledger-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/hover-ledger-probe.ts';
const files = [
  source,
  'src/main/translation/source-projection.ts',
  'src/main/translation/source-projection-structure.ts',
  'tools/translation-qualification/hover-ledger-run.mjs',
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
fs.writeFileSync(
  path.join(root, 'input.json'),
  JSON.stringify(
    {
      before,
      compiled: hash(outfile),
      purpose: '悬停guard原位/离树原文所有权实际Chromium DOM；不作原模块/UI/native输入证据',
      budget: { seconds: 60, externalRequests: 0, providerCalls: 0 },
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_HOVER_LEDGER_ROOT');
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const names = [
  '未写原文不伪造所有权',
  '受控写可继续其它段',
  '网页同字节写撤销所有权',
  '受控同字节写仍有确切所有权',
  ...[
    'positive',
    'text',
    'text-aba',
    'target-aba',
    'ancestor-aba',
    'target-child',
    'unknown',
    'dispose',
  ].flatMap((kind) => [kind + '初始映射', kind + '映射判定']),
  '错误原文不得借映射',
  '既有投影保持原文',
  '已还原原节点不再作为离树记录',
];
const stable = files.every((file) => hash(file) === before[file]);
const pass = stable && report.network === 0 && evaluateNamedChecks(report, execution, names);
const summary = { root, execution, stable, pass, checks: report.checks, error: report.error };
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!pass) process.exitCode = 1;

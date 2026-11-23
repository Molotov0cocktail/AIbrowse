import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { runProbeProcess, evaluateNamedChecks } from './probe-process.mjs';
const root = path.resolve(
  'log/translation-integration-20261107/editable-source-independent-' + randomUUID(),
);
fs.mkdirSync(root, { recursive: true });
const files = [
  'tools/translation-qualification/editable-source-independent-probe.ts',
  'tools/translation-qualification/editable-source-independent-run.mjs',
  'tools/translation-qualification/probe-process.mjs',
  'src/main/translation/editable-projection.ts',
  'src/main/translation/source-projection.ts',
  'node_modules/electron/dist/electron.exe',
];
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = Object.fromEntries(files.map((file) => [file, hash(file)]));
const outfile = path.join(root, 'probe.cjs');
await build({
  entryPoints: [files[0]],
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
      purpose: '独立审核：开放影子观察空窗及节点移出，0网络/Provider，不作用户入口证据',
      budget: { seconds: 60, network: 0 },
    },
    null,
    2,
  ),
);
const required = [
  '轻DOM同期新增移出隔离',
  '后来影子同期移出不得洗为原文',
  '离树旧节点新增影子移出不得洗白',
  '新子节点影子同期移出不得洗白',
  '初始开放影子移动仍隔离',
  '隐藏后继文本不进当前UI',
  '隐藏后继文本仍隔离原文',
  '已登记节点经closed树移出仍隔离',
  '正向跨shadow混合选区整体为UI',
  '反向跨shadow混合选区整体为UI',
  '跨world反向composed选区变化拒绝',
  '跨world影子内部composed端点变化拒绝',
];
const execution = await runProbeProcess(
  root,
  outfile,
  'AIBROWSE_EDITABLE_SOURCE_INDEPENDENT_ROOT',
  55000,
);
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const stable = files.every((file) => hash(file) === before[file]);
const pass = stable && report.network === 0 && evaluateNamedChecks(report, execution, required);
const summary = { root, execution, stable, pass, ...report };
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!pass) process.exitCode = 1;

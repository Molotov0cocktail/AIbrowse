import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { runProbeProcess, evaluateNamedChecks } from './probe-process.mjs';
const root = path.resolve(
  'log/translation-integration-20261107/editable-projection-' + randomUUID(),
);
fs.mkdirSync(root, { recursive: true });
const files = [
  'tools/translation-qualification/editable-projection-probe.ts',
  'tools/translation-qualification/editable-projection-run.mjs',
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
      purpose: '私有编辑态账本真实DOM/MutationObserver/Selection；不作用户入口证明',
      budget: { seconds: 60, network: 0 },
    },
    null,
    2,
  ),
);
const required = [
  '未操作节点不改为编辑态',
  '只输出当前文本及换行',
  '节点与译文不再作为原文',
  '移除编辑属性不洗白',
  '移出编辑根仍隔离',
  '同任务新增移出仍隔离',
  '脱离旧节点迟到追加仍隔离',
  '隐藏状态不读取',
  '不读取表单值或脚本文本',
  '编辑选区有独立来源',
  '混合选区整体为当前UI',
  '纯原文选区不改变类别',
  '开放影子文本及选区单独输出',
  '影子节点移回正文不洗白',
  '编辑根后来附加影子撤销投影',
  '撤销恢复节点仍为编辑态',
  '登记失败撤销且不输出伪原文',
  '稳定编辑态epoch可接收',
  '跨world期间影子变化拒绝',
  '跨world期间选区变化拒绝',
  '跨world期间新影子拒绝',
];
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_EDITABLE_PROJECTION_ROOT', 55000);
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const stable = files.every((file) => hash(file) === before[file]);
const pass = stable && report.network === 0 && evaluateNamedChecks(report, execution, required);
const summary = { root, execution, stable, pass, ...report };
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
if (!pass) process.exitCode = 1;

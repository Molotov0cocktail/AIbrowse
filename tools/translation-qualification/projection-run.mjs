import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { runProbeProcess, evaluateNamedChecks } from './probe-process.mjs';
const root = path.resolve('log/translation-integration-20261107/projection-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/projection-probe.ts';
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
  path.join(root, 'identity.json'),
  JSON.stringify(
    {
      baseline: spawnSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
        windowsHide: true,
      }).stdout.trim(),
      source,
      sha256: createHash('sha256').update(fs.readFileSync(source)).digest('hex'),
      sources: [
        source,
        'src/main/translation/source-projection.ts',
        'tools/translation-qualification/projection-run.mjs',
        'tools/translation-qualification/probe-process.mjs',
      ].map((file) => ({
        file,
        sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      })),
      compiledSha256: createHash('sha256').update(fs.readFileSync(outfile)).digest('hex'),
      budget: { seconds: 180, requests: 0 },
      purpose: '跨world epoch与当前DOM原文节点账本；本机合成输入，无原模块，无真实Provider',
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_PROJECTION_ROOT');
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const pass = evaluateNamedChecks(report, execution, [
  '原位替换原文',
  '显示仍为译文',
  '双语目标排除',
  '标记伪造删除无效',
  '网站修改保持实时',
  '动态原文进入新账本',
  '网站同值写入撤销旧归属',
  '还原写入',
  '经典替换原节点映射',
  '网站修改替换子树撤销旧映射',
  '原节点恢复不留虚假映射',
  '双语再经典替换排除内层译文',
  '混合替换显式还原',
  '嵌套替换递归原文',
  '循环替换写入前拒绝',
  '嵌套逐层还原',
  '外部拓扑制造循环安全拒绝',
  '稳定DOM跨world接收',
  '转移中DOM变化拒绝',
  '隔离私有账本',
  '预捕获native抗原型替换',
  '撤销拒绝投影',
  '读取门撤销拒绝旧epoch',
  '导航销毁账本',
]);
if (!pass) process.exitCode = 1;
process.stdout.write(JSON.stringify({ root, ...execution, pass, result: report }, null, 2) + '\n');

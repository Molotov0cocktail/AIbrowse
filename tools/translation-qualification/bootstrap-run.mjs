import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { runProbeProcess, evaluateNamedChecks } from './probe-process.mjs';
const root = path.resolve('log/translation-integration-20261107/bootstrap-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const source = 'tools/translation-qualification/bootstrap-probe.ts';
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
        'src/main/translation/document-bootstrap.ts',
        'src/main/translation/document-leases.ts',
        'tools/translation-qualification/bootstrap-run.mjs',
        'tools/translation-qualification/probe-process.mjs',
      ].map((file) => ({
        file,
        sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      })),
      compiledSha256: createHash('sha256').update(fs.readFileSync(outfile)).digest('hex'),
      budget: { seconds: 180, requests: 0 },
      purpose: '固定文档bootstrap与中性nonce跨导航；本机合成输入，无原模块，无真实Provider',
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_BOOTSTRAP_ROOT');
const report = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const pass = evaluateNamedChecks(report, execution, [
  '只读校验不初始化guard',
  '真实文档完成租约',
  '只读校验匹配实际docnonce',
  '同文档nonce稳定租约独立',
  '网页不可见guard',
  'guard入口不可改写',
  '导航撤销旧租约',
  '晚中性脚本只建立新docnonce',
  '新文档经新challenge取得租约',
  'dispose不关闭用户页面',
]);
if (!pass) process.exitCode = 1;
process.stdout.write(JSON.stringify({ root, ...execution, pass, result: report }, null, 2) + '\n');

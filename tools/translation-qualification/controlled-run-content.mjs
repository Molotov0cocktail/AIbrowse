import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { runProbeProcess } from './probe-process.mjs';
import { facadeSource } from './controlled-facade.mjs';
import { evaluateControlledContent } from './controlled-result.mjs';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const source = process.argv[2];
if (!source || !path.isAbsolute(source)) throw new Error('需要原安装程序目录');
const root = path.resolve(
  'log/translation-integration-20261107/controlled-content-' + randomUUID(),
);
fs.mkdirSync(root, { recursive: true });
const config = {
  translationService: 'custom1',
  targetLanguage: 'zh-CN',
  sourceLanguage: 'en',
  translationMode: 'dual',
  translationServices: {
    custom1: {
      type: 'custom',
      group: 'custom',
      name: '合成真值',
      url: 'https://controlled.invalid/translate',
      langs: 'en,zh-CN',
      maxTextGroupLengthPerRequest: 1,
    },
  },
  sensitiveConfig: { telemetry: false },
  isEnableGuideTips: false,
};
const original = fs.readFileSync(path.join(source, 'content_main.js'), 'utf8');
const fixedAssets = {
  'content_main.js': '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  'default_config.content.json': '2e0cdb10b06198b28f76815647ca71434ce0499524f30414cc166d5b8cb93320',
  'manifest.json': '8aba8ae1f8c121860c046e7a6f2910c7ec2b0178656f37a0d73b574d3dcb1165',
};
for (const [asset, expected] of Object.entries(fixedAssets)) {
  if (hash(fs.readFileSync(path.join(source, asset))) !== expected)
    throw new Error('原资产摘要不符：' + asset);
}
const builtIn = JSON.parse(
  fs.readFileSync(path.join(source, 'default_config.content.json'), 'utf8'),
);
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
if (manifest.version !== '1.34.4') throw new Error('版本不符');
const before =
  'let e=tt.runtime.getURL("default_config.content.json");V7=await(await fetch(e)).json()';
if (original.split(before).length !== 2) throw new Error('固定配置接点不唯一');
const patched =
  original.replace(before, 'V7=' + JSON.stringify(builtIn)) +
  '\nexport {t0 as getControlledConfig};';
fs.writeFileSync(path.join(root, 'facade.js'), facadeSource(config, manifest));
await build({
  stdin: { contents: patched, loader: 'js' },
  outfile: path.join(root, 'original.iife.js'),
  bundle: true,
  format: 'iife',
  globalName: '__controlledModule',
});
const outfile = path.join(root, 'probe.cjs');
await build({
  entryPoints: ['tools/translation-qualification/controlled-content-probe.ts'],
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
      source,
      fixedAssets,
      toolSources: Object.fromEntries(
        [
          'controlled-run-content.mjs',
          'controlled-content-probe.ts',
          'controlled-facade.mjs',
          'controlled-result.mjs',
          'probe-process.mjs',
        ].map((file) => [
          file,
          hash(fs.readFileSync(path.join('tools/translation-qualification', file))),
        ]),
      ),
      facadeSha256: hash(fs.readFileSync(path.join(root, 'facade.js'))),
      originalIifeSha256: hash(fs.readFileSync(path.join(root, 'original.iife.js'))),
      baseline: spawnSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
        windowsHide: true,
      }).stdout.trim(),
      originalSha256: hash(original),
      defaultConfigSha256: hash(JSON.stringify(builtIn)),
      patchedSha256: hash(patched),
      patches: [
        { before, after: 'V7=<固定原default_config.content.json>' },
        { before: 'EOF', after: 'export {t0 as getControlledConfig};' },
      ],
      compiledSha256: hash(fs.readFileSync(outfile)),
      budget: { seconds: 180, requests: 100 },
      scope: '原runContentMain；闭合真值替身；无原生扩展；不证明生产外发隔离',
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_CONTROLLED_ROOT');
const result = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
const checks = evaluateControlledContent(result, execution.exitCode);
const pass =
  !execution.forced &&
  result.willQuit === true &&
  Object.entries(checks).every(([key, value]) => key === 'productionSecurity' || value === true);
const summary = { root, ...execution, pass, ...checks };
if (!pass) process.exitCode = 1;
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary, null, 2) + '\n');

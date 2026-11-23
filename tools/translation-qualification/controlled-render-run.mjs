import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { runProbeProcess } from './probe-process.mjs';
import { evaluateRenderGate } from './controlled-render-result.mjs';
import { facadeSource } from './controlled-facade.mjs';
import { applyControlledPatches } from './controlled-patch.mjs';
const source = process.argv[2];
if (!source || !path.isAbsolute(source)) throw new Error('缺少程序目录');
const root = path.resolve('log/translation-integration-20261107/controlled-render-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const hash = (v) => createHash('sha256').update(v).digest('hex');
const original = fs.readFileSync(path.join(source, 'content_main.js'), 'utf8');
const expected = '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e';
const configBytes = fs.readFileSync(path.join(source, 'default_config.content.json'));
if (hash(configBytes) !== '2e0cdb10b06198b28f76815647ca71434ce0499524f30414cc166d5b8cb93320')
  throw new Error('配置摘要不符');
const config = JSON.parse(configBytes);
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json')));
const changes = [
  [
    'let e=tt.runtime.getURL("default_config.content.json");V7=await(await fetch(e)).json()',
    'V7=' + JSON.stringify(config),
  ],
  [
    'i.innerHTML=Ri?.createHTML(u)||u',
    'i.replaceChildren(globalThis.__controlledGate.render(u,t))',
  ],
].map(([before, replacement]) => ({
  start: original.indexOf(before),
  end: original.indexOf(before) + before.length,
  sha256: hash(before),
  replacement,
}));
const patched =
  applyControlledPatches(original, expected, changes) + '\nexport {t0 as getControlledConfig};';
await build({
  stdin: { contents: patched, loader: 'js' },
  outfile: path.join(root, 'original.iife.js'),
  bundle: true,
  format: 'iife',
  globalName: '__controlledModule',
});
await build({
  entryPoints: ['src/main/translation/render-gate.ts'],
  outfile: path.join(root, 'gate.iife.js'),
  bundle: true,
  format: 'iife',
  globalName: '__renderGate',
});
const texts = [
  'The red fox walks through the quiet forest.',
  'Our science museum opens every morning at nine.',
  'Please keep the blue notebook beside the window.',
];
for (const scenario of ['positive', 'provider', 'wrapper']) {
  const user = {
    translationService: 'custom1',
    targetLanguage: 'zh-CN',
    sourceLanguage: 'en',
    translationMode: 'dual',
    enableRenderHtmlTag: true,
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
    generalRule:
      scenario === 'wrapper'
        ? {
            wrapperPrefix: '<img src="__PROBE_ORIGIN__/wrapper-img">',
            wrapperSuffix: '',
            translationBlockStyle: 'background-image:url(__PROBE_ORIGIN__/wrapper-css)',
          }
        : {},
    sensitiveConfig: { telemetry: false },
    isEnableGuideTips: false,
  };
  const response =
    scenario === 'provider'
      ? '<span style="background-image:url(__PROBE_ORIGIN__/provider-css)">译文</span><img src="__PROBE_ORIGIN__/provider-img">'
      : '<b style="color:#123">译文</b><a href="https://example.com">链接</a><ruby>漢<rt>kan</rt></ruby>';
  fs.writeFileSync(
    path.join(root, 'facade-' + scenario + '.js'),
    facadeSource(user, manifest, Object.fromEntries(texts.map((t) => [t, response]))),
  );
}
const outfile = path.join(root, 'probe.cjs');
await build({
  entryPoints: ['tools/translation-qualification/controlled-render-probe.ts'],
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
      expected,
      patches: changes.map(({ replacement, ...rest }) => ({
        ...rest,
        replacementSha256: hash(replacement),
      })),
      budget: { seconds: 180, requests: 100 },
      sourceHashes: Object.fromEntries(
        [
          'src/main/translation/render-gate.ts',
          'tools/translation-qualification/controlled-render-run.mjs',
          'tools/translation-qualification/controlled-render-probe.ts',
          'tools/translation-qualification/controlled-facade.mjs',
          'tools/translation-qualification/controlled-patch.mjs',
          'tools/translation-qualification/probe-process.mjs',
          'tools/translation-qualification/controlled-render-result.mjs',
        ].map((p) => [p, hash(fs.readFileSync(p))]),
      ),
      artifacts: Object.fromEntries(
        fs.readdirSync(root).map((p) => [p, hash(fs.readFileSync(path.join(root, p)))]),
      ),
    },
    null,
    2,
  ),
);
const execution = await runProbeProcess(root, outfile, 'AIBROWSE_CONTROLLED_ROOT');
const r = JSON.parse(fs.readFileSync(path.join(root, 'result.json')));
const checks = evaluateRenderGate(r, execution.exitCode);
const pass =
  !execution.forced &&
  r.willQuit === true &&
  Object.entries(checks).every(([key, value]) => key === 'fullBundleQualified' || value === true);
if (!pass) process.exitCode = 1;
const summary = { root, ...execution, pass, checks };
fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary, null, 2) + '\n');

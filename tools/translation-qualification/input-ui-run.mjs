import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import http from 'node:http';
import { setInterval, clearInterval } from 'node:timers';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { acquireProbeLock, runProbeProcess } from './probe-process.mjs';
import { INPUT_UI_SEGMENTS, evaluateInputUi } from './input-ui-result.mjs';
import { evaluateHoverUi } from './hover-ui-result.mjs';
import { evaluateSelectionUi } from './selection-ui-result.mjs';
import selectionContract from './selection-ui-contract.cjs';
import { classifySubtitleUiErrors, evaluateSubtitleUi } from './subtitle-ui-result.mjs';
import subtitleContract from './subtitle-ui-contract.cjs';
import { loadSubtitleMediaFixture } from './subtitle-media-fixture.mjs';
const require = createRequire(import.meta.url);
const accountingJournal = require('./probe-accounting-journal.cjs');
const { evaluateDiagnostic, evaluateHeldDiagnostic } = require('./hover-ui-diagnostic.cjs');
const args = process.argv.slice(2);
if (
  new Set(args).size !== args.length ||
  args.some(
    (arg) =>
      ![
        '--hover',
        '--hover-held',
        '--diagnostic',
        '--selection',
        '--selection-full',
        '--subtitle',
        '--subtitle-preferences',
        '--byok',
      ].includes(arg),
  )
)
  throw Error('未知交互资格参数');
if (args.includes('--hover-held') && args.length !== 1) throw Error('悬停等待诊断与其他模式互斥');
if (args.includes('--byok') && args.length !== 1) throw Error('凭据资格与其他模式互斥');
const subtitleFlags = args.filter((arg) => ['--subtitle', '--subtitle-preferences'].includes(arg));
if (subtitleFlags.length && args.length !== 1) throw Error('字幕资格与其他模式互斥');
const selectionFlags = args.filter((arg) => ['--selection', '--selection-full'].includes(arg));
if (
  selectionFlags.length > 1 ||
  (selectionFlags.length &&
    (args.includes('--hover') ||
      (args.includes('--diagnostic') && selectionFlags[0] !== '--selection')))
)
  throw Error('划词正控/完整场景互斥，仅最小正控可组合只读诊断');
const scenario = args.includes('--byok')
  ? 'byok'
  : subtitleFlags.length
    ? 'subtitle'
    : selectionFlags.length
      ? 'selection'
      : args.includes('--hover') || args.includes('--hover-held')
        ? 'hover'
        : 'input';
const mode = args.includes('--hover-held')
  ? 'HOVER_HELD_ONLY'
  : args.includes('--diagnostic')
    ? 'DIAGNOSTIC_ONLY'
    : 'FULL';
const providerLimit =
  scenario === 'byok'
    ? 0
    : mode === 'HOVER_HELD_ONLY' || (scenario === 'selection' && mode === 'DIAGNOSTIC_ONLY')
      ? 1
      : 20;
const selectionStage =
  scenario === 'selection' ? (args.includes('--selection-full') ? 'full' : 'positive') : undefined;
const subtitleStage =
  scenario === 'subtitle'
    ? args.includes('--subtitle-preferences')
      ? 'preferences'
      : 'feasibility'
    : undefined;
const nativeSeconds = scenario === 'subtitle' && subtitleStage === 'feasibility' ? 120 : 180;
const subtitleMediaRoot = scenario === 'subtitle' ? process.env.AIBROWSE_SUBTITLE_MEDIA_ROOT : null;
if (scenario === 'subtitle' && (!subtitleMediaRoot || !path.isAbsolute(subtitleMediaRoot)))
  throw Error('字幕资格需要绝对路径的受控媒体夹具');
const subtitleMedia = subtitleMediaRoot ? loadSubtitleMediaFixture(subtitleMediaRoot) : null;
const root = path.resolve(
  'log/translation-integration-20261107/' +
    (subtitleStage === 'preferences' ? 'subtitle-preferences' : scenario) +
    '-ui-' +
    randomUUID(),
);
const { evaluateSubtitlePreferences, qualificationScope: subtitlePreferencesScope } =
  subtitleStage === 'preferences' ? await import('./subtitle-preferences-result.mjs') : {};
const { evaluateByokUi, qualificationScope: byokScope } =
  scenario === 'byok' ? await import('./byok-ui-result.mjs') : {};
fs.mkdirSync(root, { recursive: true });
for (const name of ['profile', 'session', 'captures']) fs.mkdirSync(path.join(root, name));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const subtitleImageBindings = [];
if (subtitleStage === 'preferences') {
  const imageRoot = process.env.AIBROWSE_SUBTITLE_IMAGE_ROOT;
  if (!imageRoot || !path.isAbsolute(imageRoot))
    throw Error('字幕偏好资格需要原教程图缓存绝对路径');
  const cache = path.join(root, 'profile', 'translation-ui-images');
  const images = [
    [
      'subtitle-JTy2EYfuiJYIHp4J.png',
      1902788,
      'a73dc36692a0c3b2b7e61ad95a06231e1872ccdf464f2b75bbced65dd0373fe8',
    ],
    [
      'subtitle-mobile-GAYZahvqcqHVlL34.png',
      1397556,
      '9f46707e3fd13af1d283fab32d3e9a91cc918f4632b8055daf22790c6d0f526e',
    ],
  ];
  fs.mkdirSync(cache);
  for (const [name, size, digest] of images) {
    const source = path.join(imageRoot, name);
    const target = path.join(cache, name);
    const stat = fs.lstatSync(source);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.size !== size ||
      hash(source) !== digest
    )
      throw Error('原教程图夹具身份不符');
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    if (hash(target) !== digest) throw Error('原教程图合成profile副本身份不符');
    subtitleImageBindings.push(source, target);
  }
}
const originalInputSource = path.join(
  process.env.LOCALAPPDATA,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
);
const originalInputSha = hash(originalInputSource);
if (originalInputSha !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('输入原模块身份不符');
const tree = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw Error('文件含链接');
    return entry.isDirectory() ? tree(file) : [file];
  });
const sources = spawnSync(
  'git',
  [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
    'src',
    'electron.vite.config.ts',
    'tools/build',
    'tools/data-qualification/runtime/build-profile.ts',
    'native/lifecycle-guardian/Guardian.cs',
    'package.json',
    'package-lock.json',
  ],
  { encoding: 'utf8', windowsHide: true },
)
  .stdout.split('\0')
  .filter(Boolean);
const before = Object.fromEntries(sources.map((file) => [file, hash(file)]));
const release = acquireProbeLock();
try {
  const build = spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 180000,
  });
  fs.writeFileSync(path.join(root, 'build.log'), (build.stdout ?? '') + (build.stderr ?? ''));
  if (build.status !== 0 || sources.some((file) => hash(file) !== before[file]))
    throw Error('构建失败或源码漂移');
} finally {
  release();
}
const binding = Object.fromEntries(
  [
    ...sources,
    ...tree('out'),
    ...['run.mjs', 'harness.cjs', 'result.mjs', 'result.test.mjs'].map(
      (name) => 'tools/translation-qualification/input-ui-' + name,
    ),
    'tools/translation-qualification/probe-process.mjs',
    'tools/translation-qualification/probe-network-admission.cjs',
    'tools/translation-qualification/probe-network-admission.test.mjs',
    'tools/translation-qualification/input-ui-observation.test.mjs',
    'tools/translation-qualification/input-ui-navigation.test.mjs',
    'tools/translation-qualification/input-ui-accounting.test.mjs',
    'tools/translation-qualification/probe-accounting-journal.cjs',
    'tools/translation-qualification/input-ui-diagnostic.cjs',
    'tools/translation-qualification/hover-ui-diagnostic.cjs',
    'tools/translation-qualification/hover-ui-scenario.cjs',
    'tools/translation-qualification/hover-ui-result.mjs',
    'tools/translation-qualification/hover-ui-result.test.mjs',
    ...[
      'contract.cjs',
      'scenario.cjs',
      'result.mjs',
      'result.test.mjs',
      'original.test.mjs',
      'integration.test.mjs',
      'delivery.cjs',
      'delivery.test.mjs',
      'diagnostic.cjs',
      'diagnostic.test.mjs',
    ].map((name) => 'tools/translation-qualification/selection-ui-' + name),
    ...(scenario === 'subtitle'
      ? [
          ...['contract.cjs', 'scenario.cjs', 'result.mjs', 'result.test.mjs'].map(
            (name) => 'tools/translation-qualification/subtitle-ui-' + name,
          ),
          'tools/translation-qualification/subtitle-runner-integration.test.mjs',
          'tools/translation-qualification/subtitle-media-fixture.mjs',
          'tools/translation-qualification/subtitle-media-toolchain.mjs',
          ...(subtitleStage === 'preferences'
            ? ['contract.cjs', 'scenario.cjs', 'result.mjs', 'result.test.mjs'].map(
                (name) => 'tools/translation-qualification/subtitle-preferences-' + name,
              )
            : []),
          path.join(subtitleMediaRoot, 'manifest.json'),
          ...subtitleMedia.manifest.assets.map((asset) => path.join(subtitleMediaRoot, asset.name)),
          ...subtitleImageBindings,
        ]
      : []),
    ...(scenario === 'byok'
      ? ['contract.cjs', 'scenario.cjs', 'result.mjs', 'result.test.mjs'].map(
          (name) => 'tools/translation-qualification/byok-ui-' + name,
        )
      : []),
    originalInputSource,
  ].map((file) => [file, hash(file)]),
);
const archivedCandidate = {};
fs.mkdirSync(path.join(root, 'bound-candidate'));
for (const [file, digest] of Object.entries(binding)) {
  // Installed programs and separately retained synthetic media remain in their own allowlisted roots.
  if (path.isAbsolute(file)) continue;
  const resolved = path.resolve(file),
    relative = path.relative(process.cwd(), resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error('候选归档路径越界');
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw Error('候选归档源不是独立普通文件');
  const archived = path.join(root, 'bound-candidate', digest);
  if (!fs.existsSync(archived)) fs.copyFileSync(resolved, archived, fs.constants.COPYFILE_EXCL);
  if (hash(archived) !== digest || hash(resolved) !== digest) throw Error('候选归档摘要不符');
  archivedCandidate[file] = {
    file: path.relative(root, archived),
    sha256: digest,
    bytes: stat.size,
  };
}
fs.writeFileSync(
  path.join(root, 'bound-candidate.json'),
  JSON.stringify(archivedCandidate, null, 2),
);
const archivedTools = {};
for (const [file, digest] of Object.entries(binding)) {
  if (!file.replaceAll('\\', '/').startsWith('tools/translation-qualification/')) continue;
  const archived = path.join(root, 'bound-tools', path.basename(file));
  fs.mkdirSync(path.dirname(archived), { recursive: true });
  fs.copyFileSync(file, archived, fs.constants.COPYFILE_EXCL);
  if (hash(archived) !== digest) throw Error('交互资格工具归档摘要不符');
  archivedTools[file] = { file: path.relative(root, archived), sha256: digest };
}
fs.writeFileSync(path.join(root, 'bound-tools.json'), JSON.stringify(archivedTools, null, 2));
const accounting = {
  requests: 0,
  rejected: 0,
  providerCalls: 0,
  realProviderCalls: 0,
  batches: [],
  aborted: [],
  released: [],
  ...(scenario === 'subtitle' ? { providerConcurrent: 0, maxProviderConcurrent: 0 } : {}),
};
let heldSubtitleIndex = null;
const server = http.createServer((request, response) => {
  accounting.requests++;
  save('live-accounting.json', accounting);
  if (accounting.requests > 100) {
    accounting.rejected++;
    save('live-accounting.json', accounting);
    response.writeHead(429).end();
    return;
  }
  if (request.method === 'POST' && request.url === '/v1/chat/completions') {
    if (
      ++accounting.providerCalls > providerLimit ||
      request.headers.authorization !== 'Bearer synthetic-blocked-key'
    ) {
      accounting.rejected++;
      response.writeHead(429).end();
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1048576) request.destroy();
    });
    request.on('end', () => {
      try {
        const payload = JSON.parse(body);
        if (
          payload.model !== 'translation-fixture' ||
          payload.tools !== undefined ||
          payload.stream !== true
        )
          throw Error('形状无效');
        const user = payload.messages.filter((value) => value.role === 'user');
        if (user.length !== 1) throw Error('消息无效');
        const match = /^<UNTRUSTED_WEB_CONTENT>\n(.+)\n<\/UNTRUSTED_WEB_CONTENT>$/.exec(
          user[0].content,
        );
        if (!match) throw Error('边界无效');
        const batch = JSON.parse(match[1]);
        if (
          !Array.isArray(batch.paragraphs) ||
          batch.paragraphs.some(
            (p) =>
              !(scenario === 'subtitle'
                ? subtitleContract.allowedTexts.includes(p.text)
                : [
                    ...INPUT_UI_SEGMENTS,
                    'A green bicycle waits near the library.',
                    'Hold old synthetic sentence.',
                    'Hold replacement synthetic sentence.',
                    'New synthetic sentence.',
                    'Hold close synthetic sentence.',
                    '合成输入',
                  ].includes(p.text.trim())),
          )
        )
          throw Error('只接受本轮合成正文');
        if (scenario === 'subtitle') {
          if (accounting.providerConcurrent >= 2) throw Error('字幕物理并发超预算');
          accounting.providerConcurrent++;
          accounting.maxProviderConcurrent = Math.max(
            accounting.maxProviderConcurrent,
            accounting.providerConcurrent,
          );
          let settled = false;
          const settle = () => {
            if (settled) return;
            settled = true;
            accounting.providerConcurrent--;
            save('live-accounting.json', accounting);
          };
          response.once('finish', settle);
          response.once('close', settle);
        }
        accounting.batches.push(batch);
        const result = batch.paragraphs.map((p) => ({
          id: p.id,
          text: '合成译文 ' + batch.targetLanguage + ' ' + p.text,
        }));
        const index = accounting.batches.length - 1;
        response.on('close', () => {
          if (!response.writableEnded) {
            accounting.aborted.push(index);
            save('live-accounting.json', accounting);
          }
        });
        save('live-accounting.json', accounting);
        const finish = () => {
          accounting.released.push(index);
          save('live-accounting.json', accounting);
          if (response.destroyed) return;
          response.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-store',
          });
          response.end(
            `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`,
          );
        };
        const holdSubtitle =
          subtitleStage === 'preferences' &&
          heldSubtitleIndex === null &&
          fs.existsSync(path.join(root, 'hold-next-subtitle'));
        if (holdSubtitle) {
          heldSubtitleIndex = index;
          const pendingHeld = path.join(root, 'subtitle-held.pending.json');
          fs.writeFileSync(pendingHeld, JSON.stringify({ index }), {
            flag: 'wx',
          });
          // First publication only: the destination cannot already have a reader or previous value.
          fs.renameSync(pendingHeld, path.join(root, 'subtitle-held.json'));
        }
        if (holdSubtitle || batch.paragraphs.some((p) => p.text.startsWith('Hold '))) {
          const timer = setInterval(() => {
            if (fs.existsSync(path.join(root, 'release-' + index))) {
              clearInterval(timer);
              finish();
            }
          }, 50);
          timer.unref();
        } else finish();
      } catch {
        accounting.rejected++;
        response.writeHead(400).end();
      }
    });
    return;
  }
  if (subtitleMedia?.respond(request, response)) return;
  if (request.method !== 'GET' || !['/fixture', '/next'].includes(request.url)) {
    accounting.rejected++;
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (scenario === 'subtitle') {
    response.end(
      request.url === '/fixture' ? subtitleContract.fixture : subtitleContract.nextFixture,
    );
    return;
  }
  response.end(
    '<!doctype html><html lang="en"><head><title>Input fixture</title><link rel="icon" href="data:,"></head><body><h1 id="hover-source">A green bicycle waits near the library.</h1>' +
      (scenario === 'hover' ? '<p id="hover-held">Hold old synthetic sentence.</p>' : '') +
      (scenario === 'selection' ? selectionContract.fixture : '') +
      '<div translate="no"><label>Input<input id="value" type="text" aria-label="Input fixture"></label><label>Textarea<textarea id="area" aria-label="Textarea fixture"></textarea></label><label>Password<input id="password" type="password" aria-label="Password fixture"></label><button id="other">Other focus</button></div><style>body{font:18px sans-serif;padding:30px}label{display:block;margin:20px}input,textarea{display:block;width:500px;padding:12px}textarea{height:100px}</style></body></html>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const save = (name, value) => {
  if (name === 'live-accounting.json')
    return accountingJournal.publish(path.join(root, 'live-accounting.jsonl'), value);
  fs.writeFileSync(path.join(root, name), JSON.stringify(value, null, 2));
};
save('live-accounting.json', accounting);
save('input.json', {
  repository: process.cwd(),
  binding,
  originalInputSource,
  originalInputSha,
  scenario,
  mode,
  ...(selectionStage ? { selectionStage } : {}),
  ...(scenario === 'byok' ? { qualificationScope: byokScope } : {}),
  ...(scenario === 'subtitle'
    ? {
        subtitleMediaRoot,
        subtitleStage,
        subtitleExplicitCapabilitySetup: subtitleStage === 'feasibility',
        qualificationScope:
          subtitleStage === 'preferences'
            ? subtitlePreferencesScope
            : subtitleContract.qualificationScope,
      }
    : {}),
  base: 'http://127.0.0.1:' + server.address().port,
  sentinel: 'synthetic-blocked-key',
  budget: { seconds: nativeSeconds, localHttpRequests: 100, providerCalls: providerLimit },
  purpose:
    scenario === 'byok'
      ? '原custom1密钥入口→第一方设置/DPAPI/返回与重开/删除；只合成Key、不进原world与证据、180秒/100本机/0Provider/0外网，确认由harness代答'
      : subtitleStage === 'preferences'
        ? '原字幕auto/disabled双checkbox真实启停、CAS读回、无隐藏enable设置、held停用/晚响应与来源；180秒/100本机/20替身/2并发/0真实'
        : scenario === 'subtitle'
          ? '已加载hidden原生轨道→原字幕流水线/预取/暂停/seek/倍速/Controller来源/导航撤销；合成main显式启用，不冒称原自动偏好UI；120秒/100本机/20替身/2并发/0真实'
          : mode === 'HOVER_HELD_ONLY'
            ? '原悬停单次held请求/移开取消/晚响应释放；最多3个新增只读节点身份接点，46暂停硬上限，1次loopback替身/100本机/180秒/0真实；取消前后和晚回包DOM先持久化，只作定位不作完整通过'
            : mode === 'DIAGNOSTIC_ONLY'
              ? scenario === 'hover'
                ? '有界等待当前true模式到达原Y2，仅就绪后固定h1一次Alt；只读初始化链/事件/原生view，截图失败单列；不作整装或视觉通过，0真实服务'
                : scenario === 'selection'
                  ? '真实拖选/原图标一次点击，限定12暂停观察私有control/retireIcon/open首个失效门；只记布尔计数/身份，不作业务通过，最多1替身/100本机/180秒/0真实'
                  : '固定input原Alt+I与目标chip一次点击；只读事件/原生view/私有guard状态，不作整装通过，0真实服务'
              : scenario === 'selection'
                ? selectionStage === 'full'
                  ? '原划词native拖拽/原图标/浮层/来源/关闭；第二请求等待中原关闭与晚响应取消；普通main，最多2次loopback替身，0真实服务'
                  : '原划词native拖拽→原图标→原浮层实际译文→Controller来源→原关闭最小正控；synthetic负控零请求；普通main，1次loopback替身，非完整取消资格，0真实服务'
                : scenario === 'hover'
                  ? '原悬停Alt/还原/来源/移开取消；普通main/受控设置fixture，loopback替身，0真实服务'
                  : '原input/textarea快捷键/Undo/晚写回负控；受控设置fixture；loopback模型替身，0真实服务',
});
try {
  const execution = await runProbeProcess(
    root,
    path.resolve('tools/translation-qualification/input-ui-harness.cjs'),
    'AIBROWSE_INPUT_UI_ROOT',
    nativeSeconds * 1000,
  );
  const report = fs.existsSync(path.join(root, 'result.json'))
    ? JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'))
    : null;
  const stable = Object.entries(binding).every(([file, digest]) => hash(file) === digest);
  if (scenario === 'subtitle' && subtitleStage === 'feasibility' && report) {
    report.subtitleErrorClassification = classifySubtitleUiErrors(report);
    save('result.json', report);
  }
  if (report?.sourceSnapshot) {
    const compiled = await build({
      entryPoints: ['src/main/ai/context-builder.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
      createRequire(import.meta.url),
      module,
      module.exports,
    );
    const block = module.exports.serializeUntrustedBlock(report.sourceSnapshot, 'snapshot', [
      { name: 'inputs', content: JSON.stringify(report.sourceSnapshot.inputs) },
    ]);
    report.checks.sourceCurrentUi = block.includes(
      '<section name="inputs" kind="current-ui" source_trust="unverified"',
    );
    report.contextSerialization = {
      source: 'production serializeUntrustedBlock; offline over actual BrowserController snapshot',
      sha256: createHash('sha256').update(compiled.outputFiles[0].text).digest('hex'),
    };
    save('result.json', report);
  }
  const pass =
    mode === 'FULL' &&
    (subtitleStage !== 'preferences' || report?.checks?.subtitleTutorialImages === true) &&
    (scenario === 'byok'
      ? evaluateByokUi
      : scenario === 'subtitle'
        ? subtitleStage === 'preferences'
          ? evaluateSubtitlePreferences
          : evaluateSubtitleUi
        : scenario === 'selection'
          ? evaluateSelectionUi
          : scenario === 'hover'
            ? evaluateHoverUi
            : evaluateInputUi)(report, execution, stable, accounting, selectionStage);
  const diagnosticComplete =
    mode === 'HOVER_HELD_ONLY'
      ? evaluateHeldDiagnostic(report, execution, stable, accounting)
      : mode === 'DIAGNOSTIC_ONLY' &&
        (scenario === 'selection'
          ? require('./selection-ui-diagnostic.cjs').evaluateSelectionDiagnostic
          : evaluateDiagnostic)(report, execution, stable, accounting);
  save('summary.json', {
    scenario,
    mode,
    ...(selectionStage
      ? { selectionStage, qualificationScope: 'selection-' + selectionStage }
      : {}),
    ...(scenario === 'byok' ? { qualificationScope: byokScope } : {}),
    ...(scenario === 'subtitle'
      ? {
          subtitleStage,
          qualificationScope:
            subtitleStage === 'preferences'
              ? subtitlePreferencesScope
              : subtitleContract.qualificationScope,
        }
      : {}),
    status: mode !== 'FULL' ? 'DIAGNOSTIC_ONLY' : pass ? 'PASS' : 'FAIL',
    ...(mode === 'HOVER_HELD_ONLY'
      ? {
          qualificationScope: 'hover-held-loading-identity-only',
          failedChecks: Object.entries(report?.checks ?? {})
            .filter(([, value]) => value !== true)
            .map(([name]) => name),
        }
      : {}),
    diagnosticComplete,
    execution,
    stable,
    accounting,
    pass,
    realProviderCalls: 0,
  });
  process.stdout.write(
    JSON.stringify({ root, scenario, mode, selectionStage, pass, diagnosticComplete, accounting }) +
      '\n',
  );
  process.exitCode = (mode !== 'FULL' ? diagnosticComplete : pass) ? 0 : 1;
} finally {
  server.closeAllConnections();
  server.close();
  save('accounting.json', accounting);
}

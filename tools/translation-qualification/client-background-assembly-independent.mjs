// Independent four-package checks over pinned programs and the production transformations.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';
import { prototype, identities, hash } from './client-background-prototype.mjs';
import { defaultProgramPath } from './subtitle-original.mjs';
const out = await build({
  stdin: {
    contents: `export {clientBackgroundPatches,patchBackgroundUi} from './src/main/translation/client-background-patch';export {createClientBackgroundPolicy} from './src/main/translation/client-background-policy';export {buildClientScript,createDisabledClientSubtitleGuard} from './src/main/translation/client-script';export {readClientAssets} from './src/main/translation/client-assets';export {patchGlossaryFileUi} from './src/main/translation/ui-glossary-file-patch';export {patchLocalBackupUi} from './src/main/translation/ui-local-backup-patch';export {patchSideClient} from './src/main/translation/side-client-patch';`,
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'cjs',
  bundle: true,
  write: false,
});
const mod = { exports: {} };
new Function('require', 'module', 'exports', out.outputFiles[0].text)(
  createRequire(import.meta.url),
  mod,
  mod.exports,
);
const api = mod.exports,
  directory = path.dirname(defaultProgramPath()),
  rows = [],
  packages = [];
function check(name, fn) {
  fn();
  rows.push({ name, pass: true });
}
function declarations(source) {
  const ast = ts.createSourceFile('bundle.js', source, 99, true),
    map = new Map();
  function walk(node) {
    if (ts.isFunctionDeclaration(node) && node.name) map.set(node.name.text, node.getText(ast));
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return map;
}
let content;
for (const file of Object.keys(identities)) {
  const p = prototype(directory, file),
    patches = api.clientBackgroundPatches(p.source, file);
  let source = p.source;
  for (const patch of patches) {
    assert.equal(source.split(patch.before).length, 2);
    source = source.replace(patch.before, patch.after);
  }
  const funcs = declarations(source);
  const freeModelFunctions = [...p.functions.values()].filter((node) => {
    const text = node.getText(p.ast);
    return text.includes('forceApplyFreeModel') && text.includes('freeModelModeLock');
  });
  assert.equal(freeModelFunctions.length, 1);
  const freeModelName = freeModelFunctions[0].name.text;
  const freeModelCalls = [];
  function findFreeModelCall(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === freeModelName
    )
      freeModelCalls.push(node);
    ts.forEachChild(node, findFreeModelCall);
  }
  findFreeModelCall(p.ast);
  check(file + ' official free-model mode is disabled at its sole call, algorithm retained', () => {
    assert.equal(freeModelCalls.length, 1);
    assert.equal(funcs.get(freeModelName), p.declaration(freeModelName));
    const entry = patches.find((patch) => patch.name.includes('_disable-free-model_'));
    assert.ok(entry);
    assert.equal(entry.before, 'await ' + freeModelCalls[0].getText(p.ast));
    assert.equal(
      entry.after,
      freeModelCalls[0].arguments[0].getText(p.ast) + '.isFreeModelMode=!1',
    );
  });
  check(file + ' rejects changed installed identity', () =>
    assert.throws(() => api.clientBackgroundPatches(p.source + ' ', file)),
  );
  const facts = await vm.runInNewContext(
    funcs.get(p.identity[1]) +
      `;${p.identity[1]}({targetLanguage:'ja',interfaceLanguage:'zh-CN',isPro:true,isLogin:true,fakeUserId:'untrusted'})`,
    { __aibrowseBackground: api.createClientBackgroundPolicy() },
  );
  check(file + ' actual conditions require no identity dependencies', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(facts)), {
      isPro: false,
      isMax: false,
      isLogin: false,
      isTeam: false,
      version: '1.34.4',
      versionNumber: 13404,
      platform: 'other',
      isMobile: false,
      isMacOS: false,
      isMacSafari: false,
      targetLanguage: 'ja',
      interfaceLanguage: 'zh-CN',
    });
  });
  const region = await vm.runInNewContext(
    [funcs.get(p.identity[3]), funcs.get(p.identity[4]), funcs.get(p.regionMapper)].join('\n') +
      `;${p.identity[4]}()`,
    { ...p.regionConstants, __aibrowseBackground: api.createClientBackgroundPolicy() },
  );
  check(file + ' original unknown-region fallback is honest', () => {
    assert.equal(region.networkRegion, null);
    assert.equal(region.reason, 'missing_network_region');
    assert.equal(region.cacheReason, 'official_service_not_used');
  });
  if (file === 'content_main.js') content = { p, source, funcs };
  else {
    const prior =
      file === 'options.js'
        ? api.patchLocalBackupUi(api.patchGlossaryFileUi(p.source), p.source)
        : file === 'side-panel.js'
          ? api.patchSideClient(p.source)
          : p.source;
    const built = api.patchBackgroundUi(prior, p.source, file);
    check(file + ' real UI transform composition parses and has ledger', () => {
      new vm.Script(built.script);
      assert.equal(built.patches.length, patches.length + 1);
    });
    for (const patch of patches) {
      check(file + ' missing anchor ' + patch.name, () =>
        assert.throws(() => api.patchBackgroundUi(prior.replace(patch.before, ''), p.source, file)),
      );
      check(file + ' duplicate anchor ' + patch.name, () =>
        assert.throws(() => api.patchBackgroundUi(prior + '\n' + patch.before, p.source, file)),
      );
    }
    packages.push({
      file,
      original: identities[file][0],
      final: built.sha256,
      patches: built.patches,
    });
  }
}
const assets = api.readClientAssets(directory),
  assembled = api.buildClientScript(assets);
check('ordinary content assembly parses with disabled prepareRoot compatibility', () => {
  new vm.Script(assembled.script);
  let count = 0;
  assert.equal(
    api.createDisabledClientSubtitleGuard().prepareRoot({}, () => {
      count++;
      return 7;
    }),
    7,
  );
  assert.equal(count, 1);
});
packages.push({
  file: 'content_main.js',
  original: identities['content_main.js'][0],
  final: assembled.sha256,
  patches: assembled.patches.filter((p) => p.name.startsWith('本地后台_')),
});
check('locale initialization and local dictionaries remain byte-identical functions', () => {
  for (const name of ['D$', 'dNe', 'gNe', 'mNe', 'pNe'])
    assert.equal(content.funcs.get(name), content.p.declaration(name));
});
const trace = [],
  stop = Error('controlled-stop'),
  context = {
    uE: { clearStrictTicks: () => trace.push('ticks') },
    ote: () => trace.push('ote'),
    Kt: async () => ({ config: {}, rule: { id: 'fixture' } }),
    Un: () => '',
    hpt: async () => {
      throw stop;
    },
    I: { debug() {} },
    location: { href: 'https://fixture.invalid/' },
  };
for (const name of ['Che', 'VZ', 'ept', 'tpt', 'EX', 'wC', 'Lae', 'XZ', 'Jle'])
  context[name] = () => trace.push(name);
await assert.rejects(
  vm.runInNewContext(content.funcs.get('fE') + ';fE()', context),
  (error) => error === stop,
);
check('actual bootstrap suppresses only selected remote or official-host tasks', () => {
  // The unused uE storage reset has no consumers; real Gm/facade limiting is separately verified.
  for (const name of ['ticks', 'ept', 'tpt', 'EX', 'wC', 'Lae'])
    assert.equal(trace.includes(name), false, name);
  for (const name of ['ote', 'Che', 'VZ', 'XZ', 'Jle'])
    assert.equal(trace.includes(name), true, name);
});
const cronTrace = [],
  policy = api.createClientBackgroundPolicy(),
  cfg = policy.finalize({ interval: 60000, disableRuleUpdate: false }, {});
await vm.runInNewContext(['Kbe', 'xM'].map((n) => content.funcs.get(n)).join('\n') + ';Kbe()', {
  bt: async () => cfg,
  Ke: () => null,
  I: { debug() {}, error() {} },
  He: { local: { get: async () => undefined, set: async () => cronTrace.push('write') } },
  Ev: 'lastRunTime',
  te() {},
  Wbe: () => cronTrace.push('remote'),
  Lm: () => cronTrace.push('remote'),
  MT: () => cronTrace.push('remote'),
});
check('finalized actual cron neither writes nor schedules remote rules', () =>
  assert.deepEqual(cronTrace, []),
);
const evaluator = vm.runInNewContext(
  ['vm', 'VG', 'Z7'].map((n) => content.p.declaration(n)).join('\n') + ';vm',
);
let platformRows = 0;
for (const [file, expected] of [
  [
    'default_config.content.json',
    '2e0cdb10b06198b28f76815647ca71434ce0499524f30414cc166d5b8cb93320',
  ],
  ['default_config.json', 'f8f1452d56ab2d035072e2158f14faa88ab83eafa4f21e052ac5c950d86a2cc8'],
]) {
  const bytes = fs.readFileSync(path.join(directory, file));
  assert.equal(hash(bytes), expected);
  const all = [];
  function walk(value, at) {
    if (!value || typeof value !== 'object') return;
    for (const [key, n] of Object.entries(value)) {
      if (key === 'condition' && typeof n === 'string' && n.includes('platform'))
        all.push({ at: at + '.' + key, text: n });
      else if (n && typeof n === 'object') walk(n, at + '.' + key);
    }
  }
  walk(JSON.parse(bytes), file);
  for (const row of all) {
    platformRows++;
    check(row.at + ' Windows Chrome/other platform equivalence', () => {
      const facts = policy.conditions({ targetLanguage: 'zh-CN', interfaceLanguage: 'en' });
      assert.equal(
        evaluator(row.text, { ...facts, platform: 'chrome' }),
        evaluator(row.text, facts),
      );
    });
  }
}
process.stdout.write(
  JSON.stringify(
    {
      status: 'PASS限定四包安全整装与原调度',
      checks: rows,
      packages,
      platformRows,
      trace,
      cronTrace,
      native: 0,
      network: 0,
      provider: 0,
      limits: [
        '本工具未执行完整t0与真实DOM挂载；完整配置矩阵和native分别验收',
        '仅固定允许program/config文件，未读取用户profile',
      ],
    },
    null,
    2,
  ) + '\n',
);

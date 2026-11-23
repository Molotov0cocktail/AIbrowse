import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {
  identities,
  prototype,
  localConditions,
  pinLocalConfig,
  hash,
} from './client-background-prototype.mjs';

const directory =
  process.argv[2] ||
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
  );
const evidence = {
  kind: 'tool-only-background-prototype',
  networkRequests: 0,
  providerRequests: 0,
  packages: [],
  checks: [],
};
const checked = (name, callback) => {
  callback();
  evidence.checks.push({ name, pass: true });
};
let content;
for (const file of Object.keys(identities)) {
  const p = prototype(directory, file);
  if (file === 'content_main.js') content = p;
  assert.equal(
    ts.createSourceFile(file, p.patched, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
      .parseDiagnostics.length,
    0,
  );
  const context = { __localConditions: localConditions };
  const input = {
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'en',
    isPro: true,
    isLogin: true,
    abTagNumber: 0,
    installedAtTimestamp: 0,
  };
  const facts = await vm.runInNewContext(
    p.declaration(p.identity[1], true) + `;${p.identity[1]}(${JSON.stringify(input)})`,
    context,
  );
  checked(
    file + ': exact original condition replacement avoids identity/credential dependencies',
    () => {
      for (const key of ['isPro', 'isMax', 'isLogin', 'isTeam']) assert.equal(facts[key], false);
      for (const key of [
        'abTag',
        'abTagNumber',
        'installedDays',
        'installedAtTimestamp',
        'fakeUserId',
      ])
        assert.equal(Object.hasOwn(facts, key), false);
      assert.equal(facts.targetLanguage, 'zh-CN');
      assert.equal(facts.interfaceLanguage, 'en');
    },
  );
  const names = [p.identity[3], p.identity[4], p.regionMapper];
  const fallback = await vm.runInNewContext(
    names.map((name) => p.declaration(name, true)).join('\n') + `;${p.identity[4]}()`,
    p.regionConstants,
  );
  checked(file + ': original consumer selects unknown-region fallback', () => {
    assert.equal(fallback.networkRegion, null);
    assert.equal(fallback.isMainlandNetwork, false);
    assert.equal(fallback.reason, 'missing_network_region');
    assert.equal(fallback.cacheReason, 'official_service_not_used');
  });
  evidence.packages.push({ file, sha256: p.identity[0], patches: p.summary, facts, fallback });
}
const configFile = fs.readFileSync(path.join(directory, 'default_config.content.json'), 'utf8');
assert.equal(hash(configFile), '2e0cdb10b06198b28f76815647ca71434ce0499524f30414cc166d5b8cb93320');
const fixedConfig = JSON.parse(configFile),
  experiments = fixedConfig.advanceMergeConfig.filter((rule) =>
    /abTag|installedAt/.test(rule.condition),
  );
const evaluator = vm.runInNewContext(
  ['vm', 'VG', 'Z7'].map((name) => content.declaration(name)).join('\n') + ';vm',
);
for (const service of ['google', 'bing', 'custom1'])
  for (const selected of [false, true]) {
    const config = {
      ...fixedConfig,
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'en',
      translationService: service,
      generalRule: { ...fixedConfig.generalRule, 'selectionTranslation.add': { enable: selected } },
    };
    const before = JSON.stringify(config);
    const pinned = pinLocalConfig(config),
      facts = localConditions(pinned);
    checked('no experiment enrollment; preserve explicit ' + service + '/' + selected, () => {
      for (const row of experiments)
        assert.equal(evaluator(row.condition, facts), false, row.condition);
      assert.equal(pinned.translationService, service);
      assert.equal(pinned.generalRule['selectionTranslation.add'].enable, selected);
      assert.equal(pinned.rules, config.rules);
      assert.equal(pinned.generalRule, config.generalRule);
      assert.equal(JSON.stringify(config), before);
    });
  }
for (const disabled of [false, true]) {
  const trace = [];
  const cfg = { ...fixedConfig, interval: 60000, disableRuleUpdate: disabled };
  const context = {
    bt: async () => cfg,
    Ke: () => null,
    I: { debug() {}, error() {} },
    He: { local: { get: async () => undefined, set: async () => trace.push('storage-write') } },
    Ev: 'lastRunTime',
    te: () => {},
    Wbe: () => trace.push('remote-rule'),
    Lm: () => trace.push('remote-rule'),
    MT: () => trace.push('remote-rule'),
  };
  await vm.runInNewContext(
    ['Kbe', 'xM'].map((n) => content.declaration(n)).join('\n') + ';Kbe()',
    context,
  );
  checked('original cron disabled=' + disabled, () => assert.equal(trace.length === 0, disabled));
}
for (const patched of [false, true]) {
  const trace = [];
  const stop = Error('controlled-stop-after-initialization');
  const context = {
    uE: { clearStrictTicks: () => trace.push('ticks') },
    ote: () => trace.push('ote'),
    Kt: async () => ({ config: fixedConfig, rule: { id: 'fixture' } }),
    Un: () => '',
    hpt: async () => {
      throw stop;
    },
    I: { debug() {} },
    location: { href: 'https://synthetic.invalid/' },
  };
  for (const name of ['Che', 'VZ', 'ept', 'tpt', 'EX', 'wC', 'Lae', 'XZ', 'Jle'])
    context[name] = () => trace.push(name);
  await assert.rejects(
    vm.runInNewContext(content.declaration('fE', patched) + ';fE()', context),
    (error) => error === stop,
  );
  checked('original bootstrap remote scheduling patched=' + patched, () => {
    for (const name of ['EX', 'wC', 'Lae']) assert.equal(trace.includes(name), !patched);
    for (const name of ['ticks', 'ote', 'Che', 'VZ', 'ept', 'tpt', 'XZ', 'Jle'])
      assert.equal(trace.includes(name), true);
  });
}
checked('local locale initialization declarations remain exact original bytes', () => {
  for (const name of ['D$', 'dNe', 'gNe', 'mNe', 'pNe'])
    assert.equal(content.declaration(name, true), content.declaration(name));
});
evidence.limits = [
  '工具原型；未装载产品或运行Electron',
  '网络区域false是原未知区域fallback，不是境外判定',
  '未处理rejection等待method/storage-key形状诊断',
  'ept托管域加速与tpt活动营销标签仍保留原调用，未纳入本次三任务删除，产品需另证未登录下无外发',
  '未验证完整原t0合并流水线或高级官方服务',
];
fs.writeFileSync(
  'log/translation-integration-20261107/client-background-prototype.json',
  JSON.stringify(evidence, null, 2) + '\n',
);
process.stdout.write(
  JSON.stringify({
    pass: true,
    checks: evidence.checks.length,
    packages: evidence.packages.length,
  }) + '\n',
);

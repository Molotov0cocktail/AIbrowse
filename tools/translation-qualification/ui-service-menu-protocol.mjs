// Replay fixed popup catalog and selection functions; no browser or network.
import fs from 'node:fs';
import crypto from 'node:crypto';
import process from 'node:process';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const source = fs.readFileSync(process.argv[2], 'utf8');
if (sha(source) !== 'e7d197c2cf52d92a9a68021ae6cc04ae57eafef1514a65abcf7afdf18508d9b3')
  throw Error('固定原popup摘要不符');
const defaultsSource = fs.readFileSync(
  path.join(path.dirname(process.argv[2]), 'default_config.json'),
  'utf8',
);
if (sha(defaultsSource) !== 'f8f1452d56ab2d035072e2158f14faa88ab83eafa4f21e052ac5c950d86a2cc8')
  throw Error('固定原默认配置摘要不符');
const defaults = JSON.parse(defaultsSource);
const ast = ts.createSourceFile('popup.js', source, 99, true, 1);
const pieces = {};
const functionNames = ['GK', 'Ic', 'Xre', 'I0', 'JY', 'ck', 'XY', 'Od', 'U8', '$Y', 'GS'];
const customBetas = [];
function visit(node) {
  if (ts.isFunctionDeclaration(node) && functionNames.includes(node.name?.text)) {
    if (pieces[node.name.text]) throw Error('原函数不唯一');
    pieces[node.name.text] = node.getText(ast);
  }
  if (
    ts.isPropertyAssignment(node) &&
    node.name.getText(ast) === 'custom' &&
    ts.isObjectLiteralExpression(node.initializer)
  ) {
    const beta = node.initializer.properties.find(
      (p) => ts.isPropertyAssignment(p) && p.name.getText(ast) === 'beta',
    );
    if (beta) customBetas.push(beta.initializer.getText(ast));
  }
  ts.forEachChild(node, visit);
}
visit(ast);
if (Object.keys(pieces).length !== functionNames.length || customBetas.length !== 1)
  throw Error('原协议接点缺失');
const bundled = await build({
  entryPoints: ['src/main/translation/ui-facade.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const results = [];
for (const [id, service] of [
  ['google-free', 'google'],
  ['bing-free', 'bing'],
  ['custom1', 'aibrowse-model'],
]) {
  let saved = {
    version: 2,
    revision: 1,
    values: {
      service: 'google',
      sourceLanguage: 'auto',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'zh-CN',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'none',
      pcFloatBall: { enable: true },
    },
  };
  const commands = [];
  let finish;
  const gate = new Promise((resolve) => {
    finish = resolve;
  });
  const facade = module.exports.createTranslationUiFacade({
    read: async () => ({
      settings: saved,
      target: { id: 3, title: 'fixture', url: 'https://fixture.test' },
    }),
    save: async (revision, values) => {
      await gate;
      saved = { version: 2, revision: revision + 1, values };
      return saved;
    },
    command: async (method) => {
      commands.push({ method, service: saved.values.service, revision: saved.revision });
      return true;
    },
    hasGesture: () => true,
    report() {},
  });
  const get = async () =>
    (await facade.browser.runtime.sendMessage({ payload: { method: 'getUserConfig' } })).data;
  const overlay = await get();
  const config = {
    ...defaults,
    ...overlay,
    translationServices: { ...defaults.translationServices, ...overlay.translationServices },
  };
  const original = vm.runInNewContext(Object.values(pieces).join('\n') + ';({GK,Ic,Xre,I0,JY})', {
    Qi: () => true,
    Ot: () => false,
    Nt: () => false,
    Cc: () => false,
    En: { google: {}, bing: {}, custom: { beta: vm.runInNewContext(customBetas[0]) } },
    kn: () => defaults,
    rk: () => {},
    vg: () => {},
    Le: (_target, payload) => facade.browser.tabs.sendMessage(3, { payload }),
  });
  const visible = original.GK({ serviceKey: id, ctx: { config, user: null }, scene: 'webPage' });
  const patch = original.Ic({
    state: overlay,
    config,
    serviceType: 'translationService',
    serviceId: id,
  });
  const failures = [];
  const work = original.Xre(
    () =>
      original
        .JY(
          overlay,
          () => patch,
          undefined,
          async (value) => {
            await facade.browser.storage.local.set({ fullLocalUserConfig: value });
            return true;
          },
        )
        .catch((error) => failures.push(error.message)),
    () =>
      original.I0('updateTranslationService', false, { translationService: id }).catch((error) => {
        failures.push(error.message);
        throw error;
      }),
  );
  for (let i = 0; i < 30; i++) await Promise.resolve();
  const beforeSave = commands.length;
  finish();
  await Promise.all([work.persistence, work.contentUpdate]);
  try {
    await original.I0('translatePage', false);
  } catch (error) {
    failures.push(error.message);
  }
  const reopen = await get();
  results.push({
    id,
    visible,
    patch,
    failures,
    beforeSave,
    commands,
    reopenService: reopen.userTranslationServices?.translationService,
    pass:
      visible &&
      failures.length === 0 &&
      beforeSave === 0 &&
      commands.length === 1 &&
      commands[0].service === service &&
      commands[0].revision === 2 &&
      reopen.userTranslationServices?.translationService === id,
  });
}
const report = {
  recordedAt: new Date().toISOString(),
  originalPopupSha256: sha(source),
  defaultConfigSha256: sha(defaultsSource),
  pieces: Object.fromEntries(Object.entries(pieces).map(([key, value]) => [key, sha(value)])),
  customBetaSha256: sha(customBetas[0]),
  candidateSha256: sha(fs.readFileSync('src/main/translation/ui-facade.ts')),
  results,
  pass: results.every((r) => r.pass),
  scope:
    '固定原GK/Ic/Xre/I0及JY/ck/XY/Od/U8/$Y/GS完整原配置保存回放；注册表使用google/bing空属性与原custom beta，远程同步/刷新回调无副作用；不是原完整菜单渲染或真实点击',
  externalRequests: 0,
  providerCalls: 0,
};
fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + '\n');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (!report.pass) process.exitCode = 1;

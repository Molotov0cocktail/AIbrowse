// Replay the fixed original parallel persistence/content-update protocol without Electron.
import fs from 'node:fs';
import crypto from 'node:crypto';
import process from 'node:process';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const source = fs.readFileSync(process.argv[2], 'utf8');
if (sha(source) !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('固定原模块摘要不符');
const ast = ts.createSourceFile('client.js', source, 99, true, 1);
let original;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'wrt') original = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
if (!original) throw Error('原并行协议函数缺失');
const popupSource = fs.readFileSync(path.join(path.dirname(process.argv[2]), 'popup.js'), 'utf8');
if (sha(popupSource) !== 'e7d197c2cf52d92a9a68021ae6cc04ae57eafef1514a65abcf7afdf18508d9b3')
  throw Error('固定原popup摘要不符');
const popupAst = ts.createSourceFile('popup.js', popupSource, 99, true, 1);
const popupFunctions = [];
function visitPopup(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'I0')
    popupFunctions.push(node.getText(popupAst));
  ts.forEachChild(node, visitPopup);
}
visitPopup(popupAst);
if (popupFunctions.length !== 1) throw Error('原popup消息函数不唯一');
const bundle = await build({
  entryPoints: ['src/main/translation/ui-facade.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  require,
  module,
  module.exports,
);
let saved = {
  version: 2,
  revision: 1,
  values: {
    service: 'google',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: true },
  },
};
let finishSave,
  saveEntered = false,
  updateError = null;
const gate = new Promise((resolve) => {
  finishSave = resolve;
});
const commands = [];
const facade = module.exports.createTranslationUiFacade({
  read: async () => ({
    settings: saved,
    target: { id: 3, title: 'fixture', url: 'https://fixture.test/' },
  }),
  save: async (revision, values) => {
    saveEntered = true;
    await gate;
    saved = { version: 2, revision: revision + 1, values };
    return saved;
  },
  command: async (method) => {
    commands.push({ method, revision: saved.revision, service: saved.values.service });
    return true;
  },
  hasGesture: () => true,
  report() {},
});
const persist = () =>
  facade.browser.runtime.sendMessage({
    payload: { method: 'setUserConfig', data: { translationService: 'bing' } },
  });
const originalSend = vm.runInNewContext(popupFunctions[0] + ';I0', {
  Le: (_target, payload) => facade.browser.tabs.sendMessage(3, { payload }),
});
const update = async () => {
  try {
    return await originalSend('updateTranslationService', false, { translationService: 'bing' });
  } catch (error) {
    updateError = error.message;
    throw error;
  }
};
const work = vm.runInNewContext(original + ';wrt(persist,update)', { persist, update });
const nextCommand = work.contentUpdate.then(() => originalSend('translatePage', false));
for (let i = 0; i < 30; i++) await Promise.resolve();
if (!saveEntered) throw Error('未到达实际CAS保存点');
const commandsBeforeSave = commands.length;
finishSave();
await Promise.all([work.persistence, nextCommand]);
const report = {
  recordedAt: new Date().toISOString(),
  node: process.version,
  sourceSha256: sha(source),
  originalWrtSha256: sha(original),
  originalPopupSha256: sha(popupSource),
  originalI0Sha256: sha(popupFunctions[0]),
  candidateUiFacadeSha256: sha(fs.readFileSync('src/main/translation/ui-facade.ts')),
  commandsBeforeSave,
  commands,
  updateError,
  finalRevision: saved.revision,
  finalService: saved.values.service,
  pass:
    updateError === null &&
    commandsBeforeSave === 0 &&
    commands.length === 1 &&
    commands[0].service === 'bing' &&
    commands[0].revision === 2,
  oracle: '原wrt并行保存/服务通知后续翻译必须等待匹配服务CAS完成；通知本身不翻译且不切服务',
  scope:
    '固定原wrt与popup I0消息封装函数及当前生产UI facade；原Lrt的并行调用参数构造，非真实下拉点击',
  externalRequests: 0,
  providerCalls: 0,
};
fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + '\n');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (!report.pass) throw Error('原服务选择并行协议未通过');
